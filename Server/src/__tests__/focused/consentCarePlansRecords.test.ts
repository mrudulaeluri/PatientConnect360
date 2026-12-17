// Privacy consent gating, care plans, records overview and therapy progress.
import request from "supertest";
import { app } from "../../app";
import { prisma } from "../../db";
import { fx } from "../fixtures";
import { login } from "../helpers";

let patient: string, caregiver: string, clinician: string, otherClinician: string;

beforeAll(async () => {
  patient = await login(fx.patient.username, fx.password);
  caregiver = await login(fx.caregiver.username, fx.password);
  clinician = await login(fx.clinician.username, fx.password);
  otherClinician = await login(fx.otherClinician.username, fx.password);
});

afterEach(async () => {
  await prisma.patientPrivacySettings.update({
    where: { patientId: fx.patient.id },
    data: { shareDocumentsWithCaregivers: true, carePlanVisibleToCaregivers: true },
  });
});

const setPrivacy = (body: Record<string, unknown>) =>
  request(app).patch("/api/patients/me/privacy").set("Cookie", patient).send(body);

describe("privacy consent settings", () => {
  it("only accepts booleans", async () => {
    expect((await setPrivacy({ carePlanVisibleToCaregivers: "no" })).status).toBe(400);
  });

  it("only the patient can change them", async () => {
    for (const cookie of [caregiver, clinician]) {
      expect((await request(app).patch("/api/patients/me/privacy").set("Cookie", cookie).send({ carePlanVisibleToCaregivers: false })).status).toBe(403);
    }
  });

  it("hides the care plan from the caregiver but not from the patient or clinician", async () => {
    await setPrivacy({ carePlanVisibleToCaregivers: false }).expect(200);
    const url = `/api/care-plans?patientId=${fx.patient.id}`;
    const cg = await request(app).get(url).set("Cookie", caregiver);
    expect(cg.status).toBe(403);
    expect(cg.body.error).toMatch(/Care plan visibility is disabled/);
    expect((await request(app).get(url).set("Cookie", patient)).status).toBe(200);
    expect((await request(app).get(url).set("Cookie", clinician)).status).toBe(200);

    // Caregiver writes are blocked too.
    const progress = await request(app)
      .post(`/api/care-plans/items/${fx.patientData.carePlanItemId}/progress`)
      .set("Cookie", caregiver)
      .send({ status: "IN_PROGRESS" });
    expect(progress.status).toBe(403);
    const checkin = await request(app).post(`/api/care-plans/${fx.patientData.carePlanId}/checkins`).set("Cookie", caregiver).send({ status: "OK" });
    expect(checkin.status).toBe(403);
  });

  it("records overview withholds blocked sections from the caregiver", async () => {
    await setPrivacy({ carePlanVisibleToCaregivers: false, shareDocumentsWithCaregivers: false }).expect(200);
    const res = await request(app).get(`/api/records/overview?patientId=${fx.patient.id}`).set("Cookie", caregiver);
    expect(res.status).toBe(200);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(fx.patientData.carePlanId);
    expect(text).not.toContain(fx.patientData.documentId);
    expect(res.body.privacy).toEqual(expect.objectContaining({ shareDocumentsWithCaregivers: false, carePlanVisibleToCaregivers: false }));
  });
});

describe("care plans", () => {
  it("assigned clinician can create a plan, add an item and the patient records progress", async () => {
    const created = await request(app).post("/api/care-plans").set("Cookie", clinician).send({ patientId: fx.patient.id });
    expect(created.status).toBe(201);
    const planId = created.body.carePlan.id;

    const item = await request(app)
      .post(`/api/care-plans/${planId}/items`)
      .set("Cookie", clinician)
      .send({ type: "INTERVENTION", title: "Daily blood pressure log" });
    expect(item.status).toBe(201);
    const itemId = item.body.item?.id ?? item.body.carePlanItem?.id;
    expect(itemId).toBeTruthy();

    const progress = await request(app).post(`/api/care-plans/items/${itemId}/progress`).set("Cookie", patient).send({ status: "COMPLETED", note: "done" });
    expect(progress.status).toBe(200);
    expect(progress.body.progress.status).toBe("COMPLETED");

    await prisma.carePlan.delete({ where: { id: planId } });
  });

  it("rejects invalid progress statuses", async () => {
    const res = await request(app)
      .post(`/api/care-plans/items/${fx.patientData.carePlanItemId}/progress`)
      .set("Cookie", patient)
      .send({ status: "FINISHED" });
    expect(res.status).toBe(400);
  });

  it("patients and caregivers cannot edit the plan definition", async () => {
    for (const cookie of [patient, caregiver]) {
      const res = await request(app).patch(`/api/care-plans/${fx.patientData.carePlanId}`).set("Cookie", cookie).send({ status: "ARCHIVED" });
      expect(res.status).toBe(403);
    }
  });

  it("a clinician cannot create a plan for a patient they are not assigned to", async () => {
    expect((await request(app).post("/api/care-plans").set("Cookie", otherClinician).send({ patientId: fx.patient.id })).status).toBe(403);
  });
});

describe("records overview and therapy progress", () => {
  it("returns care plan, documents, privacy, latest vitals and therapy progress for the patient", async () => {
    const res = await request(app).get("/api/records/overview").set("Cookie", patient);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ carePlan: expect.any(Object), documents: expect.any(Object), privacy: expect.any(Object) }));
    expect(JSON.stringify(res.body)).toContain(fx.patientData.carePlanId);
    expect(JSON.stringify(res.body)).not.toContain(fx.patientData.hiddenDocumentId);
    expect(res.body.therapyProgress).toBeDefined();
  });

  it("therapy progress reflects care plan item completion", async () => {
    const url = "/api/records/overview";
    const itemUrl = `/api/care-plans/items/${fx.patientData.carePlanItemId}/progress`;
    await request(app).post(itemUrl).set("Cookie", patient).send({ status: "NOT_STARTED" }).expect(200);
    const before = (await request(app).get(url).set("Cookie", patient)).body.therapyProgress;
    await request(app).post(itemUrl).set("Cookie", patient).send({ status: "COMPLETED" }).expect(200);
    const after = (await request(app).get(url).set("Cookie", patient)).body.therapyProgress;
    expect(JSON.stringify(after)).not.toEqual(JSON.stringify(before));
  });

  it("clinician sees hidden documents in the overview", async () => {
    const res = await request(app).get(`/api/records/overview?patientId=${fx.patient.id}`).set("Cookie", clinician);
    expect(JSON.stringify(res.body)).toContain(fx.patientData.hiddenDocumentId);
  });
});
