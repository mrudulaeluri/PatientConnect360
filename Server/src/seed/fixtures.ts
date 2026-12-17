// Small, fully known dataset: one account per role plus "other" accounts used to
// prove that cross-patient access is refused. Used by the test suite and by the
// Docker demo (`npm run seed:fixtures`). Idempotent: re-running updates in place.
import bcrypt from "bcrypt";
import type { PrismaClient } from "@prisma/client";
import {
  addDaysToDayKey,
  dayKeyInTimeZone,
  dayKeyToStoredAvailabilityDate,
  getAvailabilityTimeZone,
} from "../availabilityTime";

export const FIXTURE_PASSWORD = "Fixture!Pass2026";

export type FixtureIds = {
  password: string;
  admin: { id: string; username: string };
  clinician: { id: string; username: string };
  otherClinician: { id: string; username: string };
  patient: { id: string; username: string };
  otherPatient: { id: string; username: string };
  caregiver: { id: string; username: string };
  unlinkedCaregiver: { id: string; username: string };
  patientData: PatientData;
  otherPatientData: PatientData;
  /** One conversation each signed-in role participates in (patient and clinician share one). */
  conversations: { patient: string; caregiver: string; clinician: string; admin: string };
};

export type PatientData = {
  visitId: string;
  vitalId: string;
  medicationId: string;
  carePlanId: string;
  carePlanItemId: string;
  documentId: string;
  hiddenDocumentId: string;
  conversationId: string;
  messageId: string;
  hepAssignmentId: string;
  prepTaskId: string;
  notificationId: string;
  caregiverLinkId: string | null;
  availabilityId: string;
};

type Role = "ADMIN" | "PATIENT" | "CAREGIVER" | "CLINICIAN";

async function upsertUser(prisma: PrismaClient, username: string, role: Role, passwordHash: string) {
  const email = `${username}@fixtures.pc360.test`;
  return prisma.user.upsert({
    where: { email },
    update: { passwordHash, role, failedLoginAttempts: 0, lastFailedAt: null, passwordResetAttempts: 0 },
    create: { email, username, passwordHash, role },
    select: { id: true, username: true },
  });
}

/**
 * Approved 00:00-23:59 availability for a clinician on each day in
 * [fromDay, toDay] relative to today, in the agency timezone, so visits can be
 * booked for any test date. Returns the ids in day order.
 */
export async function seedAllDayAvailability(
  prisma: PrismaClient,
  clinicianId: string,
  fromDay: number,
  toDay: number
): Promise<string[]> {
  const tz = getAvailabilityTimeZone();
  const today = dayKeyInTimeZone(new Date(), tz);
  const ids: string[] = [];
  for (let d = fromDay; d <= toDay; d++) {
    const date = dayKeyToStoredAvailabilityDate(addDaysToDayKey(today, d), tz);
    const row = await prisma.clinicianAvailability.upsert({
      where: { clinicianId_date: { clinicianId, date } },
      update: { status: "APPROVED", startTime: "00:00", endTime: "23:59" },
      create: { clinicianId, date, startTime: "00:00", endTime: "23:59", status: "APPROVED" },
      select: { id: true },
    });
    ids.push(row.id);
  }
  return ids;
}

async function seedPatientData(
  prisma: PrismaClient,
  patientId: string,
  clinicianId: string,
  caregiverId: string | null,
  label: string,
  dayOffset: number
): Promise<PatientData> {
  await prisma.patientProfile.upsert({
    where: { userId: patientId },
    update: {},
    create: {
      userId: patientId,
      username: label,
      legalName: `${label} Fixture`,
      dateOfBirth: new Date("1950-01-01"),
      phoneNumber: "555-0100",
      homeAddress: "1 Fixture Way, Phoenix, AZ",
      insuranceProvider: "Fixture Health",
      insurancePolicyNumber: `POL-${label}`,
      preferredPharmacyName: "Fixture Pharmacy",
      pharmacyAddress: "2 Fixture Way",
      pharmacyPhoneNumber: "555-0101",
    },
  });

  await prisma.patientAssignment.upsert({
    where: { patientId_clinicianId: { patientId, clinicianId } },
    update: { isActive: true },
    create: { patientId, clinicianId, isActive: true },
  });

  let caregiverLinkId: string | null = null;
  if (caregiverId) {
    const link = await prisma.caregiverPatientLink.upsert({
      where: { caregiverId_patientId: { caregiverId, patientId } },
      update: { isActive: true },
      create: { caregiverId, patientId, relationship: "Daughter", isPrimary: true, isActive: true },
    });
    caregiverLinkId = link.id;
  }

  // Privacy: everything shared by default (tests toggle and restore it).
  await prisma.patientPrivacySettings.upsert({
    where: { patientId },
    update: { shareDocumentsWithCaregivers: true, carePlanVisibleToCaregivers: true },
    create: { patientId, shareDocumentsWithCaregivers: true, carePlanVisibleToCaregivers: true },
  });

  // Child rows are recreated on every run so ids stay stable within one run.
  await prisma.visitPrepTask.deleteMany({ where: { visit: { patientId } } });
  await prisma.visit.deleteMany({ where: { patientId } });
  await prisma.vitalSign.deleteMany({ where: { patientId } });
  await prisma.medication.deleteMany({ where: { patientId } });
  await prisma.carePlan.deleteMany({ where: { patientId } });
  await prisma.patientDocument.deleteMany({ where: { patientId } });
  await prisma.exerciseAssignment.deleteMany({ where: { patientId } });
  await prisma.notification.deleteMany({ where: { userId: patientId } });
  await prisma.conversation.deleteMany({ where: { participants: { some: { userId: patientId } } } });

  const scheduledAt = new Date(Date.now() + (3 + dayOffset) * 24 * 60 * 60 * 1000);
  const visit = await prisma.visit.create({
    data: {
      patientId,
      clinicianId,
      scheduledAt,
      status: "CONFIRMED",
      visitType: "HOME_HEALTH",
      purpose: `${label} follow-up`,
      address: "1 Fixture Way",
    },
  });
  const prep = await prisma.visitPrepTask.create({
    data: { visitId: visit.id, text: "Have medication list ready", createdByClinicianId: clinicianId },
  });
  const vital = await prisma.vitalSign.create({
    data: { patientId, recordedBy: clinicianId, type: "BLOOD_PRESSURE", value: "128/82", unit: "mmHg", trend: "STABLE" },
  });
  const med = await prisma.medication.create({
    data: { patientId, prescribedBy: clinicianId, name: "Lisinopril", dosage: "10 mg", frequency: "Daily", status: "ACTIVE" },
  });
  const plan = await prisma.carePlan.create({
    data: {
      patientId,
      createdByClinicianId: clinicianId,
      status: "ACTIVE",
      items: { create: [{ type: "GOAL", title: `${label} walk 10 minutes daily`, sortOrder: 0 }] },
    },
    include: { items: true },
  });
  const doc = await prisma.patientDocument.create({
    data: {
      patientId,
      uploadedByUserId: clinicianId,
      docType: "VISIT_SUMMARY",
      filename: `${label}-summary.pdf`,
      contentType: "application/pdf",
      blobUrl: `https://example.invalid/${patientId}/summary.pdf`,
      blobPath: `${patientId}/summary.pdf`,
    },
  });
  const hidden = await prisma.patientDocument.create({
    data: {
      patientId,
      uploadedByUserId: clinicianId,
      docType: "INTERNAL_NOTE",
      filename: `${label}-internal.pdf`,
      contentType: "application/pdf",
      blobUrl: `https://example.invalid/${patientId}/internal.pdf`,
      blobPath: `${patientId}/internal.pdf`,
      isHidden: true,
    },
  });
  const conversation = await prisma.conversation.create({
    data: {
      subject: `${label} question`,
      participants: { create: [{ userId: patientId }, { userId: clinicianId, unreadCount: 1 }] },
      messages: { create: { senderId: patientId, content: `**Subject:** ${label} question\n\nIs my visit still on?` } },
    },
    include: { messages: true },
  });
  const exercise = await prisma.exercise.create({
    data: { name: `${label} heel raises`, instructions: "10 reps, twice daily", createdByClinicianId: clinicianId },
  });
  const hep = await prisma.exerciseAssignment.create({
    data: {
      patientId,
      assignedByClinicianId: clinicianId,
      exerciseId: exercise.id,
      frequencyPerWeek: 5,
      startDate: new Date(),
    },
  });
  const notification = await prisma.notification.create({
    data: { userId: patientId, type: "VISIT_APPROVED", title: "Visit confirmed", body: `${label} visit confirmed` },
  });
  const availabilityIds = await seedAllDayAvailability(prisma, clinicianId, -7, 60);

  return {
    visitId: visit.id,
    vitalId: vital.id,
    medicationId: med.id,
    carePlanId: plan.id,
    carePlanItemId: plan.items[0].id,
    documentId: doc.id,
    hiddenDocumentId: hidden.id,
    conversationId: conversation.id,
    messageId: conversation.messages[0].id,
    hepAssignmentId: hep.id,
    prepTaskId: prep.id,
    notificationId: notification.id,
    caregiverLinkId,
    availabilityId: availabilityIds[7],
  };
}

export async function seedFixtures(prisma: PrismaClient, password = FIXTURE_PASSWORD): Promise<FixtureIds> {
  const passwordHash = await bcrypt.hash(password, 10);

  const admin = await upsertUser(prisma, "fx_admin", "ADMIN", passwordHash);
  await prisma.adminProfile.upsert({
    where: { userId: admin.id },
    update: {},
    create: { userId: admin.id, displayName: "Fixture Admin", superAdmin: true },
  });
  const clinician = await upsertUser(prisma, "fx_clinician", "CLINICIAN", passwordHash);
  const otherClinician = await upsertUser(prisma, "fx_clinician_other", "CLINICIAN", passwordHash);
  for (const c of [clinician, otherClinician]) {
    await prisma.clinicianProfile.upsert({
      where: { userId: c.id },
      update: {},
      create: { userId: c.id, username: c.username, specialization: "Home Health RN" },
    });
  }
  const patient = await upsertUser(prisma, "fx_patient", "PATIENT", passwordHash);
  const otherPatient = await upsertUser(prisma, "fx_patient_other", "PATIENT", passwordHash);
  const caregiver = await upsertUser(prisma, "fx_caregiver", "CAREGIVER", passwordHash);
  const unlinkedCaregiver = await upsertUser(prisma, "fx_caregiver_unlinked", "CAREGIVER", passwordHash);
  for (const c of [caregiver, unlinkedCaregiver]) {
    await prisma.caregiverProfile.upsert({
      where: { userId: c.id },
      update: {},
      create: { userId: c.id, relationship: "Family", legalFirstName: c.username },
    });
  }

  const patientData = await seedPatientData(prisma, patient.id, clinician.id, caregiver.id, "Patient A", 0);
  const otherPatientData = await seedPatientData(prisma, otherPatient.id, otherClinician.id, null, "Patient B", 1);

  await prisma.conversation.deleteMany({
    where: { participants: { some: { userId: { in: [caregiver.id, admin.id] } } } },
  });
  const caregiverConversation = await prisma.conversation.create({
    data: {
      subject: "Caregiver question",
      participants: { create: [{ userId: caregiver.id }, { userId: clinician.id }] },
      messages: { create: { senderId: caregiver.id, content: "**Subject:** Caregiver question\n\nHow did the visit go?" } },
    },
  });
  const adminConversation = await prisma.conversation.create({
    data: {
      subject: "Welcome",
      participants: { create: [{ userId: admin.id }, { userId: patient.id }] },
      messages: { create: { senderId: admin.id, content: "**Subject:** Welcome\n\nWelcome to the portal." } },
    },
  });

  return {
    password,
    admin,
    clinician,
    otherClinician,
    patient,
    otherPatient,
    caregiver,
    unlinkedCaregiver,
    patientData,
    otherPatientData,
    conversations: {
      patient: patientData.conversationId,
      clinician: patientData.conversationId,
      caregiver: caregiverConversation.id,
      admin: adminConversation.id,
    },
  };
}
