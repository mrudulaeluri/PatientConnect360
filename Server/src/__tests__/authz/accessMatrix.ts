// Declared access matrix for every API route.
//
// `allow` lists the roles that may call the route at all. Ownership rules
// (e.g. "only the patient's own records", "only linked caregivers") are checked
// separately in crossPatient.test.ts; here a role is "allowed" when the route
// does not reject it for its role alone.
//
// Each entry supplies two ways to build a request:
//   real  - real fixture ids and a valid body: a role NOT in `allow` must get 401/403
//   probe - nonexistent ids / empty body: a role in `allow` must get past
//           authorization (any status except 401/403/5xx) without changing data
//
// accessMatrix.test.ts fails if any route the server exposes is missing here.
import type { FixtureIds } from "../../seed/fixtures";

export type Role = "anon" | "patient" | "caregiver" | "clinician" | "admin";
export const ROLES: Role[] = ["anon", "patient", "caregiver", "clinician", "admin"];

const ALL: Role[] = [...ROLES];
const AUTHED: Role[] = ["patient", "caregiver", "clinician", "admin"];
const STAFF: Role[] = ["clinician", "admin"];
const FAMILY: Role[] = ["patient", "caregiver"];

export type Req = {
  path: string;
  body?: Record<string, unknown>;
  /** Sent as multipart/form-data with these fields plus `file`. */
  upload?: { fields: Record<string, string>; filename: string; content: Buffer; contentType?: string };
};
type Build = (fx: FixtureIds, role: Role) => Req;

export type MatrixEntry = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  route: string;
  allow: Role[];
  note?: string;
  real: Build;
  probe?: Build;
};

const MISSING = "00000000-0000-0000-0000-000000000000";
const p = (fx: FixtureIds) => fx.patientData;
/** A conversation the calling role participates in. */
const ownConversation = (fx: FixtureIds, role: Role) =>
  role === "anon" ? MISSING : fx.conversations[role];

function same(path: string, body?: Record<string, unknown>): Build {
  return () => ({ path, body });
}

export const ACCESS_MATRIX: MatrixEntry[] = [
  // ── Health ─────────────────────────────────────────────────────────────
  { method: "GET", route: "/health", allow: ALL, real: same("/health") },
  { method: "GET", route: "/db/ping", allow: ALL, real: same("/db/ping") },

  // ── Auth (public by design; abuse is rate limited) ─────────────────────
  { method: "POST", route: "/api/auth/register", allow: ALL, real: same("/api/auth/register", {}) },
  { method: "POST", route: "/api/auth/send-otp", allow: ALL, real: same("/api/auth/send-otp", {}) },
  { method: "POST", route: "/api/auth/resend-otp", allow: ALL, real: same("/api/auth/resend-otp", {}) },
  { method: "POST", route: "/api/auth/verify-otp", allow: ALL, real: same("/api/auth/verify-otp", {}) },
  { method: "POST", route: "/api/auth/login", allow: ALL, real: same("/api/auth/login", {}) },
  { method: "POST", route: "/api/auth/logout", allow: ALL, real: same("/api/auth/logout") },
  { method: "GET", route: "/api/auth/me", allow: ALL, note: "returns { user: null } when signed out", real: same("/api/auth/me") },
  { method: "POST", route: "/api/password-reset/request", allow: ALL, real: same("/api/password-reset/request", {}) },
  { method: "POST", route: "/api/password-reset/verify", allow: ALL, real: same("/api/password-reset/verify", {}) },

  // ── Admin ──────────────────────────────────────────────────────────────
  { method: "GET", route: "/api/admin/users", allow: ["admin"], real: same("/api/admin/users") },
  { method: "GET", route: "/api/admin/assignments", allow: ["admin"], real: same("/api/admin/assignments") },
  {
    method: "POST", route: "/api/admin/assignments", allow: ["admin"],
    real: (fx) => ({ path: "/api/admin/assignments", body: { patientId: fx.otherPatient.id, clinicianId: fx.clinician.id } }),
    probe: same("/api/admin/assignments", {}),
  },
  {
    method: "PATCH", route: "/api/admin/assignments/:id", allow: ["admin"],
    real: () => ({ path: `/api/admin/assignments/${MISSING}`, body: { isActive: false } }),
  },
  { method: "DELETE", route: "/api/admin/assignments/:id", allow: ["admin"], real: () => ({ path: `/api/admin/assignments/${MISSING}` }) },
  { method: "GET", route: "/api/admin/users/by-role", allow: ["admin"], real: same("/api/admin/users/by-role?role=PATIENT") },
  { method: "GET", route: "/api/admin/users/:id", allow: ["admin"], real: (fx) => ({ path: `/api/admin/users/${fx.otherPatient.id}` }) },
  {
    method: "PUT", route: "/api/admin/users/:id", allow: ["admin"],
    real: (fx) => ({ path: `/api/admin/users/${fx.otherPatient.id}`, body: { role: "ADMIN" } }),
    probe: () => ({ path: `/api/admin/users/${MISSING}`, body: {} }),
  },
  {
    method: "DELETE", route: "/api/admin/users/:id", allow: ["admin"],
    real: (fx) => ({ path: `/api/admin/users/${fx.otherPatient.id}` }),
    probe: () => ({ path: `/api/admin/users/${MISSING}` }),
  },
  { method: "GET", route: "/api/admin/stats", allow: ["admin"], real: same("/api/admin/stats") },
  { method: "GET", route: "/api/admin/analytics", allow: ["admin"], real: same("/api/admin/analytics") },
  { method: "GET", route: "/api/admin/daily-analytics", allow: ["admin"], real: same("/api/admin/daily-analytics") },
  { method: "GET", route: "/api/admin/pilot-readiness", allow: ["admin"], real: same("/api/admin/pilot-readiness") },
  { method: "GET", route: "/api/admin/family-feedback", allow: ["admin"], real: same("/api/admin/family-feedback") },
  { method: "GET", route: "/api/admin/settings/public", allow: ALL, note: "agency branding for the login page", real: same("/api/admin/settings/public") },
  { method: "GET", route: "/api/admin/settings", allow: ["admin"], real: same("/api/admin/settings") },
  {
    method: "PUT", route: "/api/admin/settings", allow: ["admin"],
    real: same("/api/admin/settings", { portalName: "Hijacked" }),
    probe: same("/api/admin/settings", { primaryColor: "not-a-color" }),
  },
  { method: "GET", route: "/api/admin/audit-logs", allow: ["admin"], real: same("/api/admin/audit-logs") },
  { method: "GET", route: "/api/admin/audit-logs/export", allow: ["admin"], real: same("/api/admin/audit-logs/export") },
  { method: "GET", route: "/api/admin/messages", allow: ["admin"], real: same("/api/admin/messages") },

  // ── Admin message moderation ───────────────────────────────────────────
  { method: "GET", route: "/api/messages/conversations", allow: ["admin"], real: same("/api/messages/conversations") },
  {
    method: "GET", route: "/api/messages/conversation/:id", allow: ["admin"], note: "admin must be a participant",
    real: (fx) => ({ path: `/api/messages/conversation/${fx.otherPatientData.conversationId}` }),
    probe: (fx) => ({ path: `/api/messages/conversation/${fx.conversations.admin}` }),
  },
  {
    method: "POST", route: "/api/messages/conversation", allow: ["admin"],
    real: (fx) => ({ path: "/api/messages/conversation", body: { recipientId: fx.otherPatient.id, initialMessage: "hi" } }),
    probe: same("/api/messages/conversation", {}),
  },
  {
    method: "POST", route: "/api/messages/conversation/:id/message", allow: ["admin"],
    real: (fx) => ({ path: `/api/messages/conversation/${fx.otherPatientData.conversationId}/message`, body: { content: "hi" } }),
    probe: () => ({ path: `/api/messages/conversation/${MISSING}/message`, body: {} }),
  },
  { method: "GET", route: "/api/messages/unread-count", allow: ["admin"], real: same("/api/messages/unread-count") },
  { method: "GET", route: "/api/messages/notifications", allow: ["admin"], real: same("/api/messages/notifications") },
  { method: "PUT", route: "/api/messages/:id/read", allow: ["admin"], real: (fx) => ({ path: `/api/messages/${fx.otherPatientData.messageId}/read` }), probe: () => ({ path: `/api/messages/${MISSING}/read` }) },
  { method: "PUT", route: "/api/messages/:id/unread", allow: ["admin"], real: (fx) => ({ path: `/api/messages/${fx.otherPatientData.messageId}/unread` }), probe: () => ({ path: `/api/messages/${MISSING}/unread` }) },
  { method: "DELETE", route: "/api/messages/:id", allow: ["admin"], real: (fx) => ({ path: `/api/messages/${fx.otherPatientData.messageId}` }), probe: () => ({ path: `/api/messages/${MISSING}` }) },
  {
    method: "POST", route: "/api/messages/send", allow: ["admin"],
    real: (fx) => ({ path: "/api/messages/send", body: { to: fx.otherPatient.id, content: "hi" } }),
    probe: same("/api/messages/send", {}),
  },

  // ── Messaging (ownership: participants / care relationships) ───────────
  { method: "GET", route: "/api/simple-messages/assigned-clinicians", allow: FAMILY, real: same("/api/simple-messages/assigned-clinicians") },
  { method: "GET", route: "/api/simple-messages/assigned-patients", allow: ["clinician"], real: same("/api/simple-messages/assigned-patients") },
  { method: "POST", route: "/api/simple-messages/send", allow: AUTHED, real: same("/api/simple-messages/send", {}) },
  { method: "GET", route: "/api/simple-messages/inbox", allow: AUTHED, real: same("/api/simple-messages/inbox") },
  { method: "GET", route: "/api/simple-messages/sent", allow: AUTHED, real: same("/api/simple-messages/sent") },
  {
    method: "GET", route: "/api/simple-messages/conversation/:id", allow: AUTHED, note: "participants only",
    real: (fx) => ({ path: `/api/simple-messages/conversation/${fx.otherPatientData.conversationId}` }),
    probe: (fx, role) => ({ path: `/api/simple-messages/conversation/${ownConversation(fx, role)}` }),
  },
  { method: "POST", route: "/api/simple-messages/conversation/:id/reply", allow: AUTHED, real: () => ({ path: `/api/simple-messages/conversation/${MISSING}/reply`, body: {} }) },
  { method: "POST", route: "/api/simple-messages/mark-read", allow: AUTHED, real: same("/api/simple-messages/mark-read", {}) },
  { method: "GET", route: "/api/simple-messages/notifications", allow: AUTHED, real: same("/api/simple-messages/notifications") },
  { method: "GET", route: "/api/simple-messages/conversations", allow: AUTHED, real: same("/api/simple-messages/conversations") },
  {
    method: "POST", route: "/api/simple-messages/conversations/:id/star", allow: AUTHED, note: "participants only",
    real: (fx) => ({ path: `/api/simple-messages/conversations/${fx.otherPatientData.conversationId}/star` }),
    probe: (fx, role) => ({ path: `/api/simple-messages/conversations/${ownConversation(fx, role)}/star` }),
  },
  { method: "DELETE", route: "/api/simple-messages/conversations/:id/star", allow: AUTHED, real: () => ({ path: `/api/simple-messages/conversations/${MISSING}/star` }) },

  // ── Visits ─────────────────────────────────────────────────────────────
  { method: "GET", route: "/api/visits/", allow: AUTHED, note: "scoped to the caller's patients", real: same("/api/visits") },
  { method: "GET", route: "/api/visits/admin/requests", allow: ["admin"], real: same("/api/visits/admin/requests") },
  { method: "GET", route: "/api/visits/:id", allow: AUTHED, real: () => ({ path: `/api/visits/${MISSING}` }) },
  {
    method: "POST", route: "/api/visits/", allow: ["admin", "patient", "caregiver"],
    real: (fx) => ({ path: "/api/visits", body: { patientId: fx.otherPatient.id, clinicianId: fx.otherClinician.id, scheduledAt: new Date(Date.now() + 864e5).toISOString() } }),
    probe: same("/api/visits", {}),
  },
  {
    method: "POST", route: "/api/visits/:id/reschedule-request", allow: FAMILY,
    real: (fx) => ({ path: `/api/visits/${fx.otherPatientData.visitId}/reschedule-request`, body: { scheduledAt: new Date(Date.now() + 2 * 864e5).toISOString(), reason: "x" } }),
    probe: () => ({ path: `/api/visits/${MISSING}/reschedule-request`, body: {} }),
  },
  {
    method: "POST", route: "/api/visits/:id/review", allow: ["admin"],
    real: (fx) => ({ path: `/api/visits/${fx.otherPatientData.visitId}/review`, body: { action: "REJECT" } }),
    probe: () => ({ path: `/api/visits/${MISSING}/review`, body: {} }),
  },
  {
    method: "PATCH", route: "/api/visits/:id/summary", allow: STAFF,
    real: (fx) => ({ path: `/api/visits/${fx.otherPatientData.visitId}/summary`, body: { summaryDiagnosis: "x" } }),
    probe: () => ({ path: `/api/visits/${MISSING}/summary`, body: {} }),
  },
  { method: "PATCH", route: "/api/visits/:id", allow: AUTHED, note: "party to the visit or linked caregiver", real: () => ({ path: `/api/visits/${MISSING}`, body: {} }) },
  {
    method: "DELETE", route: "/api/visits/:id", allow: ["admin"],
    real: (fx) => ({ path: `/api/visits/${fx.otherPatientData.visitId}` }),
    probe: () => ({ path: `/api/visits/${MISSING}` }),
  },
  { method: "GET", route: "/api/visits/:visitId/prep-tasks", allow: AUTHED, real: () => ({ path: `/api/visits/${MISSING}/prep-tasks` }) },
  {
    method: "POST", route: "/api/visits/:visitId/prep-tasks", allow: STAFF,
    real: (fx) => ({ path: `/api/visits/${fx.otherPatientData.visitId}/prep-tasks`, body: { text: "x" } }),
    probe: () => ({ path: `/api/visits/${MISSING}/prep-tasks`, body: {} }),
  },
  { method: "PATCH", route: "/api/visits/prep-tasks/:taskId", allow: AUTHED, real: () => ({ path: `/api/visits/prep-tasks/${MISSING}`, body: {} }) },

  // ── Medications ────────────────────────────────────────────────────────
  { method: "GET", route: "/api/medications/search", allow: AUTHED, note: "drug-name lookup, no patient data", real: same("/api/medications/search") },
  { method: "GET", route: "/api/medications/", allow: AUTHED, real: same("/api/medications") },
  { method: "GET", route: "/api/medications/:id", allow: AUTHED, real: () => ({ path: `/api/medications/${MISSING}` }) },
  {
    method: "POST", route: "/api/medications/", allow: STAFF,
    real: (fx) => ({ path: "/api/medications", body: { patientId: fx.otherPatient.id, name: "x", dosage: "1" } }),
    probe: same("/api/medications", {}),
  },
  {
    method: "PATCH", route: "/api/medications/:id", allow: STAFF,
    real: (fx) => ({ path: `/api/medications/${fx.otherPatientData.medicationId}`, body: { dosage: "999 mg" } }),
    probe: () => ({ path: `/api/medications/${MISSING}`, body: {} }),
  },
  {
    method: "DELETE", route: "/api/medications/:id", allow: ["admin"],
    real: (fx) => ({ path: `/api/medications/${fx.otherPatientData.medicationId}` }),
    probe: () => ({ path: `/api/medications/${MISSING}` }),
  },

  // ── Vitals ─────────────────────────────────────────────────────────────
  { method: "GET", route: "/api/vitals/", allow: AUTHED, real: same("/api/vitals") },
  { method: "GET", route: "/api/vitals/latest/:patientId", allow: AUTHED, note: "own / assigned / linked patient only", real: (fx) => ({ path: `/api/vitals/latest/${fx.patient.id}` }) },
  { method: "GET", route: "/api/vitals/:id", allow: AUTHED, real: () => ({ path: `/api/vitals/${MISSING}` }) },
  {
    method: "POST", route: "/api/vitals/", allow: STAFF,
    real: (fx) => ({ path: "/api/vitals", body: { patientId: fx.otherPatient.id, type: "HEART_RATE", value: "70" } }),
    probe: same("/api/vitals", {}),
  },
  {
    method: "POST", route: "/api/vitals/batch", allow: STAFF,
    real: (fx) => ({ path: "/api/vitals/batch", body: { patientId: fx.otherPatient.id, vitals: [{ type: "HEART_RATE", value: "70" }] } }),
    probe: same("/api/vitals/batch", {}),
  },
  {
    method: "PATCH", route: "/api/vitals/:id", allow: STAFF,
    real: (fx) => ({ path: `/api/vitals/${fx.otherPatientData.vitalId}`, body: { value: "200/120" } }),
    probe: () => ({ path: `/api/vitals/${MISSING}`, body: {} }),
  },
  {
    method: "DELETE", route: "/api/vitals/:id", allow: ["admin"],
    real: (fx) => ({ path: `/api/vitals/${fx.otherPatientData.vitalId}` }),
    probe: () => ({ path: `/api/vitals/${MISSING}` }),
  },

  // ── Clinician availability ─────────────────────────────────────────────
  { method: "GET", route: "/api/availability/", allow: AUTHED, note: "caregivers get an empty list", real: same("/api/availability") },
  { method: "GET", route: "/api/availability/:id", allow: ["patient", "clinician", "admin"], real: (fx) => ({ path: `/api/availability/${fx.otherPatientData.availabilityId}` }), probe: () => ({ path: `/api/availability/${MISSING}` }) },
  {
    method: "POST", route: "/api/availability/", allow: STAFF,
    real: same("/api/availability", { date: "2031-01-01", startTime: "09:00", endTime: "10:00" }),
    probe: same("/api/availability", {}),
  },
  {
    method: "POST", route: "/api/availability/batch", allow: STAFF,
    real: same("/api/availability/batch", { slots: [{ date: "2031-01-02", startTime: "09:00", endTime: "10:00" }] }),
    probe: same("/api/availability/batch", {}),
  },
  {
    method: "PATCH", route: "/api/availability/:id/review", allow: ["admin"],
    real: (fx) => ({ path: `/api/availability/${fx.otherPatientData.availabilityId}/review`, body: { status: "REJECTED" } }),
    probe: () => ({ path: `/api/availability/${MISSING}/review`, body: {} }),
  },
  {
    method: "DELETE", route: "/api/availability/:id", allow: STAFF,
    real: (fx) => ({ path: `/api/availability/${fx.otherPatientData.availabilityId}` }),
    probe: () => ({ path: `/api/availability/${MISSING}` }),
  },

  // ── Caregiver invitations and links ────────────────────────────────────
  {
    method: "POST", route: "/api/caregiver-invitations/", allow: ["patient"],
    real: same("/api/caregiver-invitations", { email: "intruder@example.com", firstName: "In", lastName: "Truder" }),
    probe: same("/api/caregiver-invitations", {}),
  },
  { method: "GET", route: "/api/caregiver-invitations/", allow: ["patient"], real: same("/api/caregiver-invitations") },
  { method: "DELETE", route: "/api/caregiver-invitations/:id", allow: ["patient"], real: () => ({ path: `/api/caregiver-invitations/${MISSING}` }) },
  { method: "GET", route: "/api/caregiver-invitations/validate/:code", allow: ALL, note: "signup form; rate limited", real: same("/api/caregiver-invitations/validate/NOPE0000") },
  { method: "GET", route: "/api/caregiver-links/", allow: ["patient", "caregiver", "admin"], real: same("/api/caregiver-links") },
  {
    method: "PATCH", route: "/api/caregiver-links/:id", allow: ["patient", "admin"],
    real: (fx) => ({ path: `/api/caregiver-links/${fx.patientData.caregiverLinkId}`, body: { isActive: false } }),
    probe: () => ({ path: `/api/caregiver-links/${MISSING}`, body: {} }),
  },
  { method: "POST", route: "/api/caregiver-links/use-code", allow: ["caregiver"], real: same("/api/caregiver-links/use-code", { code: "NOPE0000" }) },
  {
    method: "DELETE", route: "/api/caregiver-links/:id", allow: ["patient", "admin"],
    real: (fx) => ({ path: `/api/caregiver-links/${fx.patientData.caregiverLinkId}` }),
    probe: () => ({ path: `/api/caregiver-links/${MISSING}` }),
  },

  // ── Caregiver portal ───────────────────────────────────────────────────
  { method: "GET", route: "/api/caregiver/overview/", allow: ["caregiver"], real: same("/api/caregiver/overview") },
  { method: "GET", route: "/api/caregiver/progress/", allow: ["caregiver"], real: same("/api/caregiver/progress") },
  { method: "GET", route: "/api/caregiver/alerts/", allow: ["caregiver"], real: same("/api/caregiver/alerts") },
  { method: "GET", route: "/api/caregiver/access/", allow: ["caregiver"], real: same("/api/caregiver/access") },
  { method: "GET", route: "/api/caregiver/safety/", allow: ["caregiver"], real: same("/api/caregiver/safety") },
  { method: "GET", route: "/api/caregiver/patients/", allow: ["caregiver"], real: same("/api/caregiver/patients") },
  { method: "GET", route: "/api/caregiver/patients/:patientId/overview", allow: ["caregiver"], real: (fx) => ({ path: `/api/caregiver/patients/${fx.patient.id}/overview` }) },

  // ── Family feedback ────────────────────────────────────────────────────
  {
    method: "POST", route: "/api/family-feedback/", allow: ["caregiver"],
    real: (fx) => ({ path: "/api/family-feedback", body: { patientId: fx.patient.id, eventType: "VISIT_COMPLETED", ratingHelpfulness: 5 } }),
    probe: same("/api/family-feedback", {}),
  },
  { method: "GET", route: "/api/family-feedback/admin", allow: ["admin"], real: same("/api/family-feedback/admin") },
  { method: "GET", route: "/api/family-feedback/clinician", allow: ["clinician"], real: same("/api/family-feedback/clinician") },

  // ── Care plans ─────────────────────────────────────────────────────────
  { method: "GET", route: "/api/care-plans/", allow: AUTHED, note: "relationship + caregiver consent", real: (fx) => ({ path: `/api/care-plans?patientId=${fx.patient.id}` }) },
  {
    method: "POST", route: "/api/care-plans/", allow: STAFF,
    real: (fx) => ({ path: "/api/care-plans", body: { patientId: fx.patient.id } }),
    probe: () => ({ path: "/api/care-plans", body: {} }),
  },
  {
    method: "POST", route: "/api/care-plans/:id/items", allow: STAFF,
    real: (fx) => ({ path: `/api/care-plans/${p(fx).carePlanId}/items`, body: { type: "GOAL", title: "x" } }),
    probe: () => ({ path: `/api/care-plans/${MISSING}/items`, body: {} }),
  },
  {
    method: "PATCH", route: "/api/care-plans/items/:itemId", allow: STAFF,
    real: (fx) => ({ path: `/api/care-plans/items/${p(fx).carePlanItemId}`, body: { title: "changed" } }),
    probe: () => ({ path: `/api/care-plans/items/${MISSING}`, body: {} }),
  },
  {
    method: "POST", route: "/api/care-plans/items/:itemId/progress", allow: FAMILY,
    real: (fx) => ({ path: `/api/care-plans/items/${p(fx).carePlanItemId}/progress`, body: { status: "COMPLETED" } }),
    probe: () => ({ path: `/api/care-plans/items/${MISSING}/progress`, body: {} }),
  },
  {
    method: "POST", route: "/api/care-plans/:id/checkins", allow: FAMILY,
    real: (fx) => ({ path: `/api/care-plans/${p(fx).carePlanId}/checkins`, body: { status: "OK" } }),
    probe: () => ({ path: `/api/care-plans/${MISSING}/checkins`, body: {} }),
  },
  {
    method: "PATCH", route: "/api/care-plans/:id", allow: STAFF,
    real: (fx) => ({ path: `/api/care-plans/${p(fx).carePlanId}`, body: { status: "ARCHIVED" } }),
    probe: () => ({ path: `/api/care-plans/${MISSING}`, body: {} }),
  },

  // ── Patient documents ──────────────────────────────────────────────────
  { method: "GET", route: "/api/patient-documents/", allow: AUTHED, note: "relationship + caregiver consent", real: (fx) => ({ path: `/api/patient-documents?patientId=${fx.patient.id}` }) },
  {
    method: "POST", route: "/api/patient-documents/", allow: STAFF, note: "assigned clinician or admin",
    real: (fx) => ({
      path: "/api/patient-documents",
      upload: { fields: { patientId: fx.patient.id, docType: "NOTE" }, filename: "note.txt", content: Buffer.from("hello") },
    }),
    // Passes authorization, then fails the content check (415) so nothing is stored.
    probe: (fx) => ({
      path: "/api/patient-documents",
      upload: { fields: { patientId: fx.patient.id }, filename: "fake.pdf", content: Buffer.from("not a pdf"), contentType: "application/pdf" },
    }),
  },
  {
    method: "PATCH", route: "/api/patient-documents/:id", allow: STAFF,
    real: (fx) => ({ path: `/api/patient-documents/${p(fx).documentId}`, body: { isHidden: true } }),
    probe: () => ({ path: `/api/patient-documents/${MISSING}`, body: {} }),
  },
  { method: "POST", route: "/api/patient-documents/:id/download-url", allow: AUTHED, real: () => ({ path: `/api/patient-documents/${MISSING}/download-url` }) },

  // ── Privacy consent ────────────────────────────────────────────────────
  { method: "GET", route: "/api/patients/me/privacy", allow: ["patient"], real: same("/api/patients/me/privacy") },
  {
    method: "PATCH", route: "/api/patients/me/privacy", allow: ["patient"],
    real: same("/api/patients/me/privacy", { shareDocumentsWithCaregivers: true }),
    probe: same("/api/patients/me/privacy", {}),
  },

  // ── Notifications (always the caller's own) ────────────────────────────
  { method: "GET", route: "/api/notifications/", allow: AUTHED, real: same("/api/notifications") },
  { method: "POST", route: "/api/notifications/:id/read", allow: AUTHED, real: () => ({ path: `/api/notifications/${MISSING}/read` }) },
  { method: "POST", route: "/api/notifications/read-all", allow: AUTHED, real: same("/api/notifications/read-all") },
  { method: "GET", route: "/api/notifications/preferences", allow: AUTHED, real: same("/api/notifications/preferences") },
  { method: "PATCH", route: "/api/notifications/preferences", allow: AUTHED, real: same("/api/notifications/preferences", {}) },

  // ── Schedule, HEP, records ─────────────────────────────────────────────
  { method: "GET", route: "/api/schedule/", allow: AUTHED, real: same("/api/schedule") },
  { method: "GET", route: "/api/hep/", allow: AUTHED, real: (fx) => ({ path: `/api/hep?patientId=${fx.patient.id}` }) },
  {
    method: "POST", route: "/api/hep/assignments", allow: STAFF,
    real: (fx) => ({ path: "/api/hep/assignments", body: { patientId: fx.otherPatient.id, exerciseName: "x", instructions: "x", frequencyPerWeek: 1, startDate: new Date().toISOString() } }),
    probe: same("/api/hep/assignments", {}),
  },
  {
    method: "PATCH", route: "/api/hep/assignments/:id", allow: STAFF,
    real: (fx) => ({ path: `/api/hep/assignments/${fx.otherPatientData.hepAssignmentId}`, body: { status: "PAUSED" } }),
    probe: () => ({ path: `/api/hep/assignments/${MISSING}`, body: {} }),
  },
  {
    method: "POST", route: "/api/hep/assignments/:id/complete", allow: FAMILY,
    real: (fx) => ({ path: `/api/hep/assignments/${fx.otherPatientData.hepAssignmentId}/complete`, body: {} }),
    probe: () => ({ path: `/api/hep/assignments/${MISSING}/complete`, body: {} }),
  },
  { method: "GET", route: "/api/records/overview", allow: AUTHED, real: (fx) => ({ path: `/api/records/overview?patientId=${fx.patient.id}` }) },

  // ── Onboarding invitations ─────────────────────────────────────────────
  {
    method: "POST", route: "/api/onboarding-invitations/", allow: ["admin"],
    real: same("/api/onboarding-invitations", { email: "intruder@example.com", targetRole: "ADMIN" }),
    probe: same("/api/onboarding-invitations", {}),
  },
  { method: "GET", route: "/api/onboarding-invitations/", allow: ["admin"], real: same("/api/onboarding-invitations") },
  { method: "GET", route: "/api/onboarding-invitations/validate/:code", allow: ALL, note: "signup form; rate limited", real: same("/api/onboarding-invitations/validate/NOPE0000") },
  { method: "DELETE", route: "/api/onboarding-invitations/:id", allow: ["admin"], real: () => ({ path: `/api/onboarding-invitations/${MISSING}` }) },
];
