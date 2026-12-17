// Patient documents: upload type and size limits, role access, hidden documents
// and caregiver consent. Blob storage is not configured in tests, so a request
// that passes every check ends in 503 "storage not configured".
import request from "supertest";
import { app } from "../../app";
import { prisma } from "../../db";
import { fx } from "../fixtures";
import { login } from "../helpers";

const PDF = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(64, 0x20)]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const EXE = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(64, 0)]);

let clinician: string, patient: string, caregiver: string, otherClinician: string, admin: string;

beforeAll(async () => {
  clinician = await login(fx.clinician.username, fx.password);
  otherClinician = await login(fx.otherClinician.username, fx.password);
  patient = await login(fx.patient.username, fx.password);
  caregiver = await login(fx.caregiver.username, fx.password);
  admin = await login(fx.admin.username, fx.password);
});

afterEach(async () => {
  await prisma.patientPrivacySettings.update({
    where: { patientId: fx.patient.id },
    data: { shareDocumentsWithCaregivers: true },
  });
});

function upload(cookie: string, filename: string, content: Buffer, contentType: string, patientId = fx.patient.id) {
  return request(app)
    .post("/api/patient-documents")
    .set("Cookie", cookie)
    .field("patientId", patientId)
    .field("docType", "LAB_RESULT")
    .attach("file", content, { filename, contentType });
}

describe("upload validation", () => {
  it.each([
    ["real PDF", "report.pdf", PDF, "application/pdf"],
    ["real PNG", "wound.png", PNG, "image/png"],
    ["plain text", "note.txt", Buffer.from("BP stable"), "text/plain"],
  ])("accepts a %s (then reports storage unconfigured)", async (_label, name, content, type) => {
    const res = await upload(clinician, name, content, type);
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/storage is not configured/i);
  });

  it.each([
    ["an executable renamed to .pdf", "invoice.pdf", EXE, "application/pdf"],
    ["a PNG claiming to be a PDF", "scan.pdf", PNG, "application/pdf"],
    ["binary data labelled text", "notes.txt", Buffer.from([0x00, 0x01, 0x02]), "text/plain"],
  ])("rejects %s with 415", async (_label, name, content, type) => {
    expect((await upload(clinician, name, content, type)).status).toBe(415);
  });

  it.each([
    ["an HTML page", "page.html", Buffer.from("<script>alert(1)</script>"), "text/html"],
    ["an SVG", "logo.svg", Buffer.from("<svg/>"), "image/svg+xml"],
    ["a PDF extension with a mismatched MIME type", "x.pdf", PDF, "text/plain"],
    ["no extension", "README", Buffer.from("hi"), "text/plain"],
  ])("rejects %s before reading the body", async (_label, name, content, type) => {
    expect((await upload(clinician, name, content, type)).status).toBe(415);
  });

  it("rejects files over 15 MB with 413", async () => {
    const big = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(15 * 1024 * 1024 + 1, 0x20)]);
    expect((await upload(clinician, "big.pdf", big, "application/pdf")).status).toBe(413);
  });
});

describe("upload access", () => {
  it.each([
    ["the patient", () => patient],
    ["a linked caregiver", () => caregiver],
    ["a clinician not assigned to the patient", () => otherClinician],
  ])("%s cannot upload", async (_label, cookie) => {
    expect((await upload(cookie(), "report.pdf", PDF, "application/pdf")).status).toBe(403);
  });

  it("an admin can upload for any patient", async () => {
    expect((await upload(admin, "report.pdf", PDF, "application/pdf", fx.otherPatient.id)).status).toBe(503);
  });

  it("an unassigned clinician cannot rename another patient's document", async () => {
    const res = await request(app)
      .patch(`/api/patient-documents/${fx.patientData.documentId}`)
      .set("Cookie", otherClinician)
      .send({ filename: "x.pdf" });
    expect(res.status).toBe(403);
  });
});

describe("reading documents", () => {
  const list = (cookie: string) => request(app).get(`/api/patient-documents?patientId=${fx.patient.id}`).set("Cookie", cookie);

  it("patient and caregiver do not see hidden documents; clinician does", async () => {
    const ids = (r: request.Response) => r.body.documents.map((d: { id: string }) => d.id);
    const forPatient = await list(patient);
    const forCaregiver = await list(caregiver);
    const forClinician = await list(clinician);
    expect(ids(forPatient)).toContain(fx.patientData.documentId);
    expect(ids(forPatient)).not.toContain(fx.patientData.hiddenDocumentId);
    expect(ids(forCaregiver)).not.toContain(fx.patientData.hiddenDocumentId);
    expect(ids(forClinician)).toContain(fx.patientData.hiddenDocumentId);
  });

  it("patient cannot get a download link for a hidden document", async () => {
    const res = await request(app).post(`/api/patient-documents/${fx.patientData.hiddenDocumentId}/download-url`).set("Cookie", patient);
    expect(res.status).toBe(403);
  });

  it("caregiver loses list and download access when the patient withdraws document consent", async () => {
    await request(app).patch("/api/patients/me/privacy").set("Cookie", patient).send({ shareDocumentsWithCaregivers: false }).expect(200);
    const listed = await list(caregiver);
    expect(listed.status).toBe(403);
    expect(listed.body.error).toMatch(/Document sharing is disabled/);
    const dl = await request(app).post(`/api/patient-documents/${fx.patientData.documentId}/download-url`).set("Cookie", caregiver);
    expect(dl.status).toBe(403);
    // The patient's own access is unaffected.
    expect((await list(patient)).status).toBe(200);
  });

  it("an unlinked caregiver cannot list documents even with consent on", async () => {
    const unlinked = await login(fx.unlinkedCaregiver.username, fx.password);
    expect((await list(unlinked)).status).toBe(403);
  });
});
