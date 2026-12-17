// Password reset by emailed one-time code (dev OTP provider in tests).
import request from "supertest";
import { app } from "../../app";
import { prisma } from "../../db";
import { createUser, login } from "../helpers";

const CODE = process.env.OTP_DEV_CODE as string;
const NEW_PASSWORD = "Brand!NewPass42";

describe("password reset", () => {
  it("gives the same answer for unknown and known emails", async () => {
    const user = await createUser("PATIENT", "Old!Password11");
    const unknown = await request(app).post("/api/password-reset/request").send({ email: "nobody@nowhere.test" });
    const known = await request(app).post("/api/password-reset/request").send({ email: user.email });
    expect(unknown.status).toBe(200);
    expect(known.status).toBe(200);
    expect(unknown.body).toEqual(known.body);
  });

  it("resets the password with the right code", async () => {
    const user = await createUser("PATIENT", "Old!Password11");
    await request(app).post("/api/password-reset/request").send({ email: user.email }).expect(200);
    const res = await request(app)
      .post("/api/password-reset/verify")
      .send({ email: user.email, otp: CODE, newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD });
    expect(res.status).toBe(200);
    await expect(login(user.username, NEW_PASSWORD)).resolves.toMatch(/^auth=/);
    await expect(login(user.username, "Old!Password11")).rejects.toThrow(/401/);
  });

  it("enforces the password policy", async () => {
    const user = await createUser("PATIENT", "Old!Password11");
    await request(app).post("/api/password-reset/request").send({ email: user.email }).expect(200);
    for (const weak of ["short1!A", "alllowercase1!", "NoSpecialChars12"]) {
      const res = await request(app)
        .post("/api/password-reset/verify")
        .send({ email: user.email, otp: CODE, newPassword: weak, confirmPassword: weak });
      expect(res.status).toBe(400);
    }
    const mismatch = await request(app)
      .post("/api/password-reset/verify")
      .send({ email: user.email, otp: CODE, newPassword: NEW_PASSWORD, confirmPassword: `${NEW_PASSWORD}x` });
    expect(mismatch.status).toBe(400);
  });

  it("stops accepting codes after 5 wrong attempts, even the right one", async () => {
    const user = await createUser("PATIENT", "Old!Password11");
    await request(app).post("/api/password-reset/request").send({ email: user.email }).expect(200);
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      statuses.push(
        (await request(app)
          .post("/api/password-reset/verify")
          .send({ email: user.email, otp: "999999", newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD })).status
      );
    }
    expect(statuses).toEqual([401, 401, 401, 401, 429]);
    const right = await request(app)
      .post("/api/password-reset/verify")
      .send({ email: user.email, otp: CODE, newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD });
    expect(right.status).toBe(429);
    const row = await prisma.user.findUnique({ where: { id: user.id }, select: { passwordResetAttempts: true } });
    expect(row?.passwordResetAttempts).toBe(5);
  });

  it("a code is single use", async () => {
    const user = await createUser("PATIENT", "Old!Password11");
    await request(app).post("/api/password-reset/request").send({ email: user.email }).expect(200);
    const body = { email: user.email, otp: CODE, newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD };
    expect((await request(app).post("/api/password-reset/verify").send(body)).status).toBe(200);
    expect((await request(app).post("/api/password-reset/verify").send(body)).status).toBe(401);
  });
});
