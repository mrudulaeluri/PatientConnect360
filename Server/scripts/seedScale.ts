/**
 * Seeds a large synthetic dataset for performance and load testing.
 *
 *   npm run seed:scale                      # defaults below
 *   npm run seed:scale -- --scale=0.1       # 10% of every count
 *   npm run seed:scale -- --patients=500 --visits=10000
 *   npm run seed:scale -- --reset           # delete earlier scale data first
 *
 * Every count can also be set with an environment variable, e.g. SCALE_PATIENTS.
 * All generated accounts use usernames starting with "scale_" and the password
 * in SCALE_PASSWORD (default "Scale!Pass2026"). Data is deterministic for a
 * given configuration (seeded random numbers), except for generated ids and
 * timestamps relative to "now".
 *
 * Documents are metadata only: blob URLs point at an unroutable host.
 */
import "../src/loadEnv";
import bcrypt from "bcrypt";
import { randomUUID } from "crypto";
import { Prisma, PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const DEFAULTS = {
  clinicians: 100,
  patients: 3000,
  caregivers: 1500,
  visits: 60000,
  messages: 30000,
  documents: 10000,
  vitalsPerPatient: 20,
  medicationsPerPatient: 4,
  carePlanItemsPerPatient: 4,
};
type Config = typeof DEFAULTS;

function readConfig(): { config: Config; reset: boolean } {
  const args = new Map(
    process.argv.slice(2).map((a) => {
      const [k, v] = a.replace(/^--/, "").split("=");
      return [k, v ?? "true"] as const;
    })
  );
  const scale = Number(args.get("scale") ?? process.env.SCALE_FACTOR ?? 1);
  const config = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS) as (keyof Config)[]) {
    const envName = `SCALE_${key.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`;
    const explicit = args.get(key) ?? process.env[envName];
    const perPatient = key.endsWith("PerPatient");
    config[key] = explicit !== undefined ? Number(explicit) : perPatient ? DEFAULTS[key] : Math.max(1, Math.round(DEFAULTS[key] * scale));
  }
  return { config, reset: args.get("reset") === "true" };
}

// Deterministic PRNG (mulberry32) so the same config gives the same data shape.
let seed = 0x5ca1ab1e;
function rand() {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
const pad = (n: number, w = 5) => String(n).padStart(w, "0");
const DAY = 864e5;
const now = Date.now();
const startOfToday = new Date(new Date().toISOString().slice(0, 10)).getTime();

async function insert<T>(label: string, rows: T[], write: (chunk: T[]) => Promise<unknown>, size = 5000) {
  const t0 = Date.now();
  for (let i = 0; i < rows.length; i += size) await write(rows.slice(i, i + size));
  console.log(`  ${label.padEnd(26)} ${String(rows.length).padStart(7)}  (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
}

async function resetScaleData() {
  const users = await prisma.user.findMany({ where: { username: { startsWith: "scale_" } }, select: { id: true } });
  if (users.length === 0) return;
  const ids = users.map((u) => u.id);
  console.log(`Removing ${ids.length} earlier scale_ users and their data...`);
  const byPatient = { patientId: { in: ids } };
  await prisma.message.deleteMany({ where: { senderId: { in: ids } } });
  await prisma.conversation.deleteMany({ where: { participants: { some: { userId: { in: ids } } } } });
  await prisma.vitalSign.deleteMany({ where: byPatient });
  await prisma.visit.deleteMany({ where: { OR: [byPatient, { clinicianId: { in: ids } }] } });
  await prisma.medication.deleteMany({ where: byPatient });
  await prisma.patientDocument.deleteMany({ where: byPatient });
  await prisma.carePlan.deleteMany({ where: byPatient });
  await prisma.caregiverPatientLink.deleteMany({ where: byPatient });
  await prisma.patientAssignment.deleteMany({ where: byPatient });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
}

async function main() {
  const { config: c, reset } = readConfig();
  console.log("Scale seed configuration:", c);

  const existing = await prisma.user.count({ where: { username: { startsWith: "scale_" } } });
  if (existing > 0 && !reset) {
    throw new Error(`${existing} scale_ users already exist. Re-run with --reset to replace them.`);
  }
  if (reset) await resetScaleData();

  const passwordHash = await bcrypt.hash(process.env.SCALE_PASSWORD || "Scale!Pass2026", 10);
  const t0 = Date.now();
  console.log("Inserting:");

  await prisma.agencySettings.upsert({ where: { id: "default" }, update: {}, create: { id: "default", portalName: "MediHealth" } });

  // ── Users ──────────────────────────────────────────────────────────────
  const mkUser = (role: "ADMIN" | "CLINICIAN" | "PATIENT" | "CAREGIVER", i: number) => {
    const username = `scale_${role.toLowerCase()}_${pad(i)}`;
    return { id: randomUUID(), username, email: `${username}@scale.pc360.test`, role, passwordHash };
  };
  const admin = mkUser("ADMIN", 1);
  const clinicians = Array.from({ length: c.clinicians }, (_, i) => mkUser("CLINICIAN", i + 1));
  const patients = Array.from({ length: c.patients }, (_, i) => mkUser("PATIENT", i + 1));
  const caregivers = Array.from({ length: c.caregivers }, (_, i) => mkUser("CAREGIVER", i + 1));
  const allUsers = [admin, ...clinicians, ...patients, ...caregivers];
  await insert("users", allUsers, (rows) => prisma.user.createMany({ data: rows }));
  await prisma.adminProfile.create({ data: { userId: admin.id } }).catch(() => undefined);

  const SPECIALTIES = ["Registered Nurse", "Physical Therapist", "Occupational Therapist", "Wound Care Nurse", "Speech Therapist"];
  await insert("clinician profiles", clinicians, (rows) =>
    prisma.clinicianProfile.createMany({
      data: rows.map((u) => ({ userId: u.id, username: u.username, specialization: pick(SPECIALTIES), licenseNumber: `LIC-${u.username.slice(-5)}` })),
    })
  );
  const FIRST = ["Alex", "Sam", "Jordan", "Taylor", "Morgan", "Casey", "Riley", "Jamie", "Avery", "Quinn"];
  const LAST = ["Garcia", "Smith", "Nguyen", "Patel", "Johnson", "Lee", "Brown", "Martinez", "Davis", "Lopez"];
  await insert("patient profiles", patients, (rows) =>
    prisma.patientProfile.createMany({
      data: rows.map((u) => ({
        userId: u.id,
        username: u.username,
        legalName: `${pick(FIRST)} ${pick(LAST)}`,
        dateOfBirth: new Date(Date.UTC(int(1935, 1975), int(0, 11), int(1, 28))),
        phoneNumber: `555-01${pad(int(0, 99), 2)}`,
        homeAddress: `${int(1, 9999)} Main St, Phoenix, AZ`,
        insuranceProvider: pick(["Medicare", "Medicaid", "Aetna", "Humana"]),
        insurancePolicyNumber: `POL-${u.username.slice(-5)}`,
        preferredPharmacyName: "Neighborhood Pharmacy",
        pharmacyAddress: "1 Pharmacy Way, Phoenix, AZ",
        pharmacyPhoneNumber: "555-0100",
      })),
    })
  );
  await insert("caregiver profiles", caregivers, (rows) =>
    prisma.caregiverProfile.createMany({
      data: rows.map((u) => ({ userId: u.id, relationship: pick(["Spouse", "Child", "Sibling", "Friend"]), legalFirstName: pick(FIRST), legalLastName: pick(LAST) })),
    })
  );
  await insert("privacy settings", patients, (rows) =>
    prisma.patientPrivacySettings.createMany({ data: rows.map((u) => ({ patientId: u.id, consentRecordedAt: new Date(), consentVersion: "v1" })) })
  );

  // ── Relationships ─────────────────────────────────────────────────────
  const clinicianOf = (p: number) => clinicians[p % clinicians.length];
  const assignments = patients.map((u, p) => ({ patientId: u.id, clinicianId: clinicianOf(p).id, assignedBy: admin.id }));
  await insert("clinician assignments", assignments, (rows) => prisma.patientAssignment.createMany({ data: rows }));
  // Each caregiver is linked to two patients where possible; every patient gets at most one caregiver.
  const links: Prisma.CaregiverPatientLinkCreateManyInput[] = [];
  caregivers.forEach((cg, i) => {
    for (const p of [i, i + caregivers.length]) {
      if (p < patients.length) links.push({ caregiverId: cg.id, patientId: patients[p].id, relationship: "Family", isPrimary: p === i });
    }
  });
  await insert("caregiver links", links, (rows) => prisma.caregiverPatientLink.createMany({ data: rows }));

  // ── Visits: spread from 150 days ago to 30 days ahead ────────────────
  const VISIT_TYPES = ["HOME_HEALTH", "WOUND_CARE", "PHYSICAL_THERAPY", "OCCUPATIONAL_THERAPY", "MEDICATION_REVIEW", "ROUTINE_CHECKUP"] as const;
  const visits: Prisma.VisitCreateManyInput[] = [];
  for (let v = 0; v < c.visits; v++) {
    const p = v % patients.length;
    const dayOffset = int(-150, 30);
    const scheduledAt = new Date(startOfToday + dayOffset * DAY + int(8, 17) * 36e5);
    const past = scheduledAt.getTime() < now;
    const roll = rand();
    const status = past ? (roll < 0.85 ? "COMPLETED" : roll < 0.93 ? "CANCELLED" : "MISSED") : roll < 0.7 ? "CONFIRMED" : "SCHEDULED";
    visits.push({
      id: randomUUID(),
      patientId: patients[p].id,
      clinicianId: clinicianOf(p).id,
      scheduledAt,
      durationMinutes: pick([30, 45, 60, 90]),
      status,
      visitType: pick(VISIT_TYPES),
      purpose: "Routine home health visit",
      completedAt: status === "COMPLETED" ? new Date(scheduledAt.getTime() + 36e5) : null,
      cancelledAt: status === "CANCELLED" ? scheduledAt : null,
      cancelReason: status === "CANCELLED" ? "Patient unavailable" : null,
      createdBy: admin.id,
    });
  }
  await insert("visits", visits, (rows) => prisma.visit.createMany({ data: rows }));

  // ── Vitals ────────────────────────────────────────────────────────────
  const VITALS: { type: "BLOOD_PRESSURE" | "HEART_RATE" | "TEMPERATURE" | "OXYGEN_SATURATION" | "WEIGHT"; unit: string; value: () => string }[] = [
    { type: "BLOOD_PRESSURE", unit: "mmHg", value: () => `${int(105, 160)}/${int(65, 98)}` },
    { type: "HEART_RATE", unit: "bpm", value: () => String(int(55, 110)) },
    { type: "TEMPERATURE", unit: "F", value: () => (97 + rand() * 3).toFixed(1) },
    { type: "OXYGEN_SATURATION", unit: "%", value: () => String(int(89, 100)) },
    { type: "WEIGHT", unit: "lb", value: () => String(int(110, 260)) },
  ];
  const vitals: Prisma.VitalSignCreateManyInput[] = [];
  patients.forEach((pt, p) => {
    for (let k = 0; k < c.vitalsPerPatient; k++) {
      const vt = VITALS[k % VITALS.length];
      vitals.push({
        patientId: pt.id,
        recordedBy: clinicianOf(p).id,
        type: vt.type,
        value: vt.value(),
        unit: vt.unit,
        trend: pick(["IMPROVING", "STABLE", "STABLE", "DECLINING"] as const),
        recordedAt: new Date(now - int(0, 150) * DAY - int(0, 23) * 36e5),
      });
    }
  });
  await insert("vital signs", vitals, (rows) => prisma.vitalSign.createMany({ data: rows }));

  // ── Medications ───────────────────────────────────────────────────────
  const MEDS = [["Lisinopril", "10 mg"], ["Metformin", "500 mg"], ["Atorvastatin", "20 mg"], ["Furosemide", "40 mg"], ["Warfarin", "5 mg"], ["Levothyroxine", "75 mcg"]];
  const meds: Prisma.MedicationCreateManyInput[] = [];
  patients.forEach((pt, p) => {
    for (let k = 0; k < c.medicationsPerPatient; k++) {
      const [name, dosage] = MEDS[(p + k) % MEDS.length];
      meds.push({
        patientId: pt.id,
        prescribedBy: clinicianOf(p).id,
        name,
        dosage,
        frequency: pick(["Once daily", "Twice daily", "Every morning"]),
        status: rand() < 0.85 ? "ACTIVE" : "DISCONTINUED",
        riskLevel: name === "Warfarin" ? "HIGH_RISK" : "NORMAL",
        startDate: new Date(now - int(10, 400) * DAY),
        refillDueDate: new Date(now + int(-5, 40) * DAY),
      });
    }
  });
  await insert("medications", meds, (rows) => prisma.medication.createMany({ data: rows }));

  // ── Care plans ────────────────────────────────────────────────────────
  const plans = patients.map((pt, p) => ({
    id: randomUUID(),
    patientId: pt.id,
    createdByClinicianId: clinicianOf(p).id,
    status: "ACTIVE" as const,
    reviewBy: new Date(now + int(7, 60) * DAY),
  }));
  await insert("care plans", plans, (rows) => prisma.carePlan.createMany({ data: rows }));
  const ITEMS = [["PROBLEM", "Impaired mobility"], ["GOAL", "Walk 200 feet with a walker"], ["INTERVENTION", "Daily blood pressure log"], ["GOAL", "Independent medication management"]] as const;
  const items: Prisma.CarePlanItemCreateManyInput[] = [];
  for (const plan of plans) {
    for (let k = 0; k < c.carePlanItemsPerPatient; k++) {
      const [type, title] = ITEMS[k % ITEMS.length];
      items.push({ carePlanId: plan.id, type, title, sortOrder: k });
    }
  }
  await insert("care plan items", items, (rows) => prisma.carePlanItem.createMany({ data: rows }));

  // ── Documents (metadata only) ─────────────────────────────────────────
  const DOC_TYPES = ["LAB_RESULT", "DISCHARGE_SUMMARY", "IMAGING", "CARE_PLAN", "INSURANCE", "OTHER"];
  const docs: Prisma.PatientDocumentCreateManyInput[] = [];
  for (let d = 0; d < c.documents; d++) {
    const p = d % patients.length;
    const id = randomUUID();
    const blobPath = `scale/${patients[p].id}/${id}.pdf`;
    docs.push({
      id,
      patientId: patients[p].id,
      uploadedByUserId: clinicianOf(p).id,
      docType: pick(DOC_TYPES),
      filename: `document-${pad(d + 1, 6)}.pdf`,
      contentType: "application/pdf",
      blobPath,
      blobUrl: `https://scale-seed.invalid/patient-documents/${blobPath}`,
      isHidden: rand() < 0.1,
      createdAt: new Date(now - int(0, 365) * DAY),
    });
  }
  await insert("documents (metadata)", docs, (rows) => prisma.patientDocument.createMany({ data: rows }));

  // ── Conversations and messages ────────────────────────────────────────
  // One patient↔clinician conversation per patient and one caregiver↔clinician
  // conversation per caregiver; messages are spread across them evenly.
  const convs: { id: string; a: string; b: string; subject: string }[] = [
    ...patients.map((pt, p) => ({ id: randomUUID(), a: pt.id, b: clinicianOf(p).id, subject: "Care questions" })),
    ...caregivers.map((cg, i) => ({ id: randomUUID(), a: cg.id, b: clinicianOf(i).id, subject: "Family update" })),
  ];
  await insert("conversations", convs, (rows) => prisma.conversation.createMany({ data: rows.map(({ id, subject }) => ({ id, subject })) }));
  await insert("conversation participants", convs.flatMap((cv) => [{ conversationId: cv.id, userId: cv.a }, { conversationId: cv.id, userId: cv.b }]), (rows) =>
    prisma.conversationParticipant.createMany({ data: rows })
  );
  const messages: Prisma.MessageCreateManyInput[] = [];
  for (let m = 0; m < c.messages; m++) {
    const cv = convs[m % convs.length];
    const fromA = Math.floor(m / convs.length) % 2 === 0;
    const createdAt = new Date(now - int(0, 90) * DAY - int(0, 1439) * 6e4);
    messages.push({
      conversationId: cv.id,
      senderId: fromA ? cv.a : cv.b,
      content: `**Subject:** ${cv.subject}\n\n${fromA ? "Quick question about my care plan." : "Thanks, I will review it at the next visit."}`,
      isRead: rand() < 0.8,
      createdAt,
    });
  }
  await insert("messages", messages, (rows) => prisma.message.createMany({ data: rows }));

  // ── Report what is actually in the database ──────────────────────────
  const scaleUser = { username: { startsWith: "scale_" } };
  const counted = {
    agencies: await prisma.agencySettings.count(),
    clinicians: await prisma.user.count({ where: { ...scaleUser, role: "CLINICIAN" } }),
    patients: await prisma.user.count({ where: { ...scaleUser, role: "PATIENT" } }),
    caregivers: await prisma.user.count({ where: { ...scaleUser, role: "CAREGIVER" } }),
    caregiverLinks: await prisma.caregiverPatientLink.count({ where: { caregiver: scaleUser } }),
    visits: await prisma.visit.count({ where: { patient: scaleUser } }),
    messages: await prisma.message.count({ where: { sender: scaleUser } }),
    conversations: convs.length,
    documents: await prisma.patientDocument.count({ where: { patient: scaleUser } }),
    vitals: await prisma.vitalSign.count({ where: { patient: scaleUser } }),
    medications: await prisma.medication.count({ where: { patient: scaleUser } }),
    carePlans: await prisma.carePlan.count({ where: { patient: scaleUser } }),
    carePlanItems: await prisma.carePlanItem.count({ where: { carePlan: { patient: scaleUser } } }),
  };
  console.log(`\nDone in ${((Date.now() - t0) / 1000).toFixed(1)}s. Rows now in the database:`);
  console.table(counted);
  console.log("Sign in as scale_patient_00001, scale_clinician_00001, scale_caregiver_00001 or scale_admin_00001.");
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
