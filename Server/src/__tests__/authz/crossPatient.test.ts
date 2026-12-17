// Cross-patient access (IDOR) tests.
//
// Each actor tries to read or change records of a patient it has no
// relationship with:
//   patient A            -> patient B's records
//   caregiver of A       -> patient B's records
//   clinician of A       -> patient B's records (B has a different clinician)
//   unlinked caregiver   -> patient A's records (no caregiver link / consent)
//
// Reads must be refused (401/403/404) or return data that contains none of the
// target's identifiers. Writes must be refused (403/404) and change nothing.
import request from "supertest";
import { app } from "../../app";
import { prisma } from "../../db";
import { fx } from "../fixtures";
import type { FixtureIds, PatientData } from "../../seed/fixtures";

type Actor = "patient" | "caregiver" | "clinician" | "unlinkedCaregiver";
type Target = { patientId: string; clinicianId: string; data: PatientData; name: string; username: string };

type Case = {
  name: string;
  method: "get" | "post" | "put" | "patch" | "delete";
  path: (t: Target) => string;
  body?: (t: Target) => Record<string, unknown>;
  /** Writes must be refused; reads may succeed if they leak nothing. */
  write?: boolean;
  actors?: Actor[];
  /** Statuses that count as refused for this write (default 403/404). */
  refusedWith?: number[];
  /** Extra check that the write changed nothing. */
  unchanged?: (t: Target) => Promise<void>;
};

const ACTORS: Actor[] = ["patient", "caregiver", "clinician", "unlinkedCaregiver"];

function targetFor(actor: Actor, f: FixtureIds): Target {
  if (actor === "unlinkedCaregiver") {
    return { patientId: f.patient.id, clinicianId: f.clinician.id, data: f.patientData, name: "Patient A Fixture", username: f.patient.username };
  }
  return { patientId: f.otherPatient.id, clinicianId: f.otherClinician.id, data: f.otherPatientData, name: "Patient B Fixture", username: f.otherPatient.username };
}

/** Strings that must never appear in a response to an unrelated actor. */
function secrets(t: Target): string[] {
  const d = t.data;
  return [
    t.patientId, t.name, t.username,
    d.visitId, d.vitalId, d.medicationId, d.carePlanId, d.carePlanItemId, d.documentId,
    d.hiddenDocumentId, d.conversationId, d.messageId, d.hepAssignmentId, d.prepTaskId, d.notificationId,
  ];
}

const inDays = (n: number) => new Date(Date.now() + n * 864e5).toISOString();

export const CASES: Case[] = [
  // ── Vitals ────────────────────────────────────────────────────────────
  { name: "list vitals for patient", method: "get", path: (t) => `/api/vitals?patientId=${t.patientId}` },
  { name: "latest vitals for patient", method: "get", path: (t) => `/api/vitals/latest/${t.patientId}` },
  { name: "read one vital", method: "get", path: (t) => `/api/vitals/${t.data.vitalId}` },
  { name: "record vital", method: "post", write: true, path: () => "/api/vitals", body: (t) => ({ patientId: t.patientId, type: "HEART_RATE", value: "71" }) },
  {
    name: "edit vital", method: "patch", write: true, path: (t) => `/api/vitals/${t.data.vitalId}`, body: () => ({ value: "200/120" }),
    unchanged: async (t) => expect((await prisma.vitalSign.findUnique({ where: { id: t.data.vitalId } }))?.value).toBe("128/82"),
  },

  // ── Medications ───────────────────────────────────────────────────────
  { name: "list medications for patient", method: "get", path: (t) => `/api/medications?patientId=${t.patientId}` },
  { name: "read one medication", method: "get", path: (t) => `/api/medications/${t.data.medicationId}` },
  { name: "prescribe medication", method: "post", write: true, path: () => "/api/medications", body: (t) => ({ patientId: t.patientId, name: "Warfarin", dosage: "5 mg" }) },
  {
    name: "edit medication", method: "patch", write: true, path: (t) => `/api/medications/${t.data.medicationId}`, body: () => ({ dosage: "500 mg" }),
    unchanged: async (t) => expect((await prisma.medication.findUnique({ where: { id: t.data.medicationId } }))?.dosage).toBe("10 mg"),
  },

  // ── Visits, schedule, prep tasks ──────────────────────────────────────
  { name: "list visits", method: "get", path: () => "/api/visits" },
  { name: "list visits filtered to patient", method: "get", path: (t) => `/api/visits?patientId=${t.patientId}` },
  { name: "read one visit", method: "get", path: (t) => `/api/visits/${t.data.visitId}` },
  { name: "schedule for patient", method: "get", path: (t) => `/api/schedule?patientId=${t.patientId}&includePrepTasks=true` },
  { name: "prep tasks for visit", method: "get", path: (t) => `/api/visits/${t.data.visitId}/prep-tasks` },
  {
    name: "cancel visit", method: "patch", write: true, path: (t) => `/api/visits/${t.data.visitId}`, body: () => ({ status: "CANCELLED", cancelReason: "not mine" }),
    unchanged: async (t) => expect((await prisma.visit.findUnique({ where: { id: t.data.visitId } }))?.status).toBe("CONFIRMED"),
  },
  {
    // Patients always book for themselves (body patientId is ignored), so a patient gets 400
    // "no assignment with that clinician"; what matters is that no visit appears for the target.
    name: "book visit for patient", method: "post", write: true, refusedWith: [400, 403, 404],
    path: () => "/api/visits", body: (t) => ({ patientId: t.patientId, clinicianId: t.clinicianId, scheduledAt: inDays(5) }),
    unchanged: async (t) => expect(await prisma.visit.count({ where: { patientId: t.patientId } })).toBe(1),
  },
  { name: "request reschedule", method: "post", write: true, path: (t) => `/api/visits/${t.data.visitId}/reschedule-request`, body: () => ({ scheduledAt: inDays(9), reason: "conflict" }) },
  { name: "write visit summary", method: "patch", write: true, path: (t) => `/api/visits/${t.data.visitId}/summary`, body: () => ({ summaryDiagnosis: "tampered" }) },
  { name: "add prep task", method: "post", write: true, path: (t) => `/api/visits/${t.data.visitId}/prep-tasks`, body: () => ({ text: "tampered" }) },
  {
    name: "tick prep task", method: "patch", write: true, path: (t) => `/api/visits/prep-tasks/${t.data.prepTaskId}`, body: () => ({ isDone: true }),
    unchanged: async (t) => expect((await prisma.visitPrepTask.findUnique({ where: { id: t.data.prepTaskId } }))?.isDone).toBe(false),
  },

  // ── Care plans ────────────────────────────────────────────────────────
  { name: "read care plans", method: "get", path: (t) => `/api/care-plans?patientId=${t.patientId}` },
  { name: "create care plan", method: "post", write: true, path: () => "/api/care-plans", body: (t) => ({ patientId: t.patientId }) },
  { name: "add care plan item", method: "post", write: true, path: (t) => `/api/care-plans/${t.data.carePlanId}/items`, body: () => ({ type: "GOAL", title: "tampered" }) },
  { name: "edit care plan item", method: "patch", write: true, path: (t) => `/api/care-plans/items/${t.data.carePlanItemId}`, body: () => ({ title: "tampered" }) },
  { name: "edit care plan", method: "patch", write: true, path: (t) => `/api/care-plans/${t.data.carePlanId}`, body: () => ({ status: "ARCHIVED" }) },
  { name: "record care plan progress", method: "post", write: true, path: (t) => `/api/care-plans/items/${t.data.carePlanItemId}/progress`, body: () => ({ status: "COMPLETED" }) },
  { name: "record care plan check-in", method: "post", write: true, path: (t) => `/api/care-plans/${t.data.carePlanId}/checkins`, body: () => ({ status: "OK" }) },

  // ── Documents ─────────────────────────────────────────────────────────
  { name: "list documents", method: "get", path: (t) => `/api/patient-documents?patientId=${t.patientId}` },
  { name: "document download link", method: "post", write: true, path: (t) => `/api/patient-documents/${t.data.documentId}/download-url` },
  { name: "hidden document download link", method: "post", write: true, path: (t) => `/api/patient-documents/${t.data.hiddenDocumentId}/download-url` },
  {
    name: "hide / rename document", method: "patch", write: true, path: (t) => `/api/patient-documents/${t.data.documentId}`, body: () => ({ filename: "tampered.pdf" }),
    unchanged: async (t) => expect((await prisma.patientDocument.findUnique({ where: { id: t.data.documentId } }))?.filename).not.toBe("tampered.pdf"),
  },

  // ── Records overview, HEP ─────────────────────────────────────────────
  { name: "records overview", method: "get", path: (t) => `/api/records/overview?patientId=${t.patientId}` },
  { name: "home exercise program", method: "get", path: (t) => `/api/hep?patientId=${t.patientId}` },
  { name: "assign exercise", method: "post", write: true, path: () => "/api/hep/assignments", body: (t) => ({ patientId: t.patientId, exerciseName: "x", instructions: "x", frequencyPerWeek: 3, startDate: inDays(0) }) },
  { name: "edit exercise assignment", method: "patch", write: true, path: (t) => `/api/hep/assignments/${t.data.hepAssignmentId}`, body: () => ({ status: "PAUSED" }) },
  { name: "log exercise completion", method: "post", write: true, path: (t) => `/api/hep/assignments/${t.data.hepAssignmentId}/complete`, body: () => ({ comment: "x" }) },

  // ── Messages ──────────────────────────────────────────────────────────
  { name: "read conversation", method: "get", path: (t) => `/api/simple-messages/conversation/${t.data.conversationId}` },
  { name: "inbox", method: "get", path: () => "/api/simple-messages/inbox" },
  { name: "sent items", method: "get", path: () => "/api/simple-messages/sent" },
  { name: "conversation list", method: "get", path: () => "/api/simple-messages/conversations" },
  { name: "message notifications", method: "get", path: () => "/api/simple-messages/notifications" },
  { name: "reply in conversation", method: "post", write: true, path: (t) => `/api/simple-messages/conversation/${t.data.conversationId}/reply`, body: () => ({ body: "tampered" }) },
  { name: "star conversation", method: "post", write: true, path: (t) => `/api/simple-messages/conversations/${t.data.conversationId}/star` },
  { name: "message the patient's clinician", method: "post", write: true, actors: ["patient", "caregiver", "unlinkedCaregiver"], path: () => "/api/simple-messages/send", body: (t) => ({ recipientId: t.clinicianId, subject: "x", body: "x" }) },
  { name: "message the patient", method: "post", write: true, actors: ["clinician"], path: () => "/api/simple-messages/send", body: (t) => ({ recipientId: t.patientId, subject: "x", body: "x" }) },
  {
    name: "mark someone else's message read", method: "post", path: () => "/api/simple-messages/mark-read", body: (t) => ({ messageIds: [t.data.messageId] }),
    unchanged: async (t) => expect((await prisma.message.findUnique({ where: { id: t.data.messageId } }))?.isRead).toBe(false),
  },

  // ── Notifications, caregiver portal, feedback, links ──────────────────
  { name: "notifications", method: "get", path: () => "/api/notifications" },
  {
    name: "mark someone else's notification read", method: "post", write: true, path: (t) => `/api/notifications/${t.data.notificationId}/read`,
    unchanged: async (t) => expect((await prisma.notification.findUnique({ where: { id: t.data.notificationId } }))?.isRead).toBe(false),
  },
  { name: "caregiver patient overview", method: "get", path: (t) => `/api/caregiver/patients/${t.patientId}/overview` },
  { name: "caregiver alerts for patient", method: "get", path: (t) => `/api/caregiver/alerts?patientId=${t.patientId}` },
  { name: "caregiver overview", method: "get", path: () => "/api/caregiver/overview" },
  { name: "caregiver progress", method: "get", path: () => "/api/caregiver/progress" },
  { name: "caregiver safety", method: "get", path: () => "/api/caregiver/safety" },
  { name: "caregiver patient list", method: "get", path: () => "/api/caregiver/patients" },
  { name: "caregiver links", method: "get", path: () => "/api/caregiver-links" },
  { name: "clinician feedback for patient", method: "get", path: (t) => `/api/family-feedback/clinician?patientId=${t.patientId}` },
  { name: "submit family feedback", method: "post", write: true, path: () => "/api/family-feedback", body: (t) => ({ patientId: t.patientId, eventType: "VISIT_COMPLETED", ratingHelpfulness: 1 }) },
  { name: "clinicians messageable", method: "get", path: () => "/api/simple-messages/assigned-clinicians" },
  { name: "patients messageable", method: "get", path: () => "/api/simple-messages/assigned-patients" },
  { name: "availability list", method: "get", path: () => "/api/availability" },
  { name: "other clinician's availability slot", method: "get", path: (t) => `/api/availability/${t.data.availabilityId}` },
];

const usernames: Record<Actor, string> = {
  patient: fx.patient.username,
  caregiver: fx.caregiver.username,
  clinician: fx.clinician.username,
  unlinkedCaregiver: fx.unlinkedCaregiver.username,
};
const cookies = {} as Record<Actor, string>;

beforeAll(async () => {
  for (const actor of ACTORS) {
    const res = await request(app).post("/api/auth/login").send({ emailOrUsername: usernames[actor], password: fx.password });
    expect(res.status).toBe(200);
    cookies[actor] = (res.headers["set-cookie"] as unknown as string[]).map((c) => c.split(";")[0]).join("; ");
  }
});

// Other suites (e.g. the access matrix's read-all probe) legitimately change
// these fields on the fixture rows; reset them so "unchanged" checks are exact.
beforeEach(async () => {
  for (const d of [fx.patientData, fx.otherPatientData]) {
    await prisma.notification.update({ where: { id: d.notificationId }, data: { isRead: false } });
    await prisma.message.update({ where: { id: d.messageId }, data: { isRead: false } });
    await prisma.visitPrepTask.update({ where: { id: d.prepTaskId }, data: { isDone: false, doneAt: null, doneByUserId: null } });
  }
});

const rows = ACTORS.flatMap((actor) =>
  CASES.filter((c) => !c.actors || c.actors.includes(actor)).map((c) => [actor, c.name, c] as const)
);

describe.each(rows)("%s: %s", (actor, _name, c) => {
  it("is refused or leaks nothing", async () => {
    const t = targetFor(actor, fx);
    let r = request(app)[c.method](c.path(t)).set("Cookie", cookies[actor]);
    if (c.body) r = r.send(c.body(t));
    const res = await r;

    if (c.write) {
      const refused = (c.refusedWith ?? [403, 404]).includes(res.status);
      expect({ actor, status: res.status, refused }).toEqual({ actor, status: res.status, refused: true });
    } else {
      expect(res.status).toBeLessThan(500);
    }
    const text = JSON.stringify(res.body ?? {});
    const leaked = secrets(t).filter((s) => text.includes(s));
    expect({ actor, leaked }).toEqual({ actor, leaked: [] });
    if (c.unchanged) await c.unchanged(t);
  });
});
