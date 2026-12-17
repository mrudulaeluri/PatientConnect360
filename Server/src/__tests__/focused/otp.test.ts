// Signup one-time codes. Tests run with OTP_DEV_MODE=true and OTP_DEV_CODE=246810,
// so no Twilio call is made.
import request from "supertest";
import { app } from "../../app";
import { prisma } from "../../db";

const CODE = process.env.OTP_DEV_CODE as string;
let n = 0;
function newSignup() {
  n += 1;
  const username = `otp_${Date.now()}_${n}`;
  return { email: `${username}@tests.pc360.test`, username, password: "Signup!Pass99", role: "PATIENT" };
}

describe("signup OTP", () => {
  it("rejects weak passwords before sending a code", async () => {
    const res = await request(app).post("/api/auth/send-otp").send({ ...newSignup(), password: "short" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/at least 10 characters/);
  });

  it("creates the account only after the correct code", async () => {
    const s = newSignup();
    expect((await request(app).post("/api/auth/send-otp").send(s)).status).toBe(200);
    expect(await prisma.user.findUnique({ where: { email: s.email } })).toBeNull();

    const wrong = await request(app).post("/api/auth/verify-otp").send({ email: s.email, code: "000000" });
    expect(wrong.status).toBe(400);

    const ok = await request(app).post("/api/auth/verify-otp").send({ email: s.email, code: CODE });
    expect(ok.status).toBe(200);
    expect(ok.body.user).toEqual(expect.objectContaining({ username: s.username, role: "PATIENT" }));
    expect(await prisma.pendingVerification.findUnique({ where: { email: s.email } })).toBeNull();
  });

  it("locks verification after 3 wrong codes, even if the 4th is right", async () => {
    const s = newSignup();
    await request(app).post("/api/auth/send-otp").send(s).expect(200);
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await request(app).post("/api/auth/verify-otp").send({ email: s.email, code: "111111" })).status);
    }
    expect(statuses).toEqual([400, 400, 423]);
    const right = await request(app).post("/api/auth/verify-otp").send({ email: s.email, code: CODE });
    expect(right.status).toBe(423);
    expect(await prisma.user.findUnique({ where: { email: s.email } })).toBeNull();
  });

  it("enforces a 60 second cooldown on resend", async () => {
    const s = newSignup();
    await request(app).post("/api/auth/send-otp").send(s).expect(200);
    const res = await request(app).post("/api/auth/resend-otp").send({ email: s.email });
    expect(res.status).toBe(429);
    expect(res.body.retryAfter).toBeGreaterThan(0);
  });

  it("requires an invitation for clinician and admin signups", async () => {
    for (const role of ["CLINICIAN", "ADMIN"]) {
      const res = await request(app).post("/api/auth/send-otp").send({ ...newSignup(), role });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/Invitation code is required/);
    }
  });

  it("rate-limits code sends for one email (429 after 5)", async () => {
    const s = newSignup();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await request(app).post("/api/auth/resend-otp").send({ email: s.email })).status);
    }
    expect(statuses[5]).toBe(429);
  });

  it("dev codes are refused in production", () => {
    const prev = { env: process.env.NODE_ENV, dev: process.env.OTP_DEV_MODE };
    process.env.NODE_ENV = "production";
    process.env.OTP_DEV_MODE = "true";
    try {
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        expect(require("../../lib/otp").otpProvider()).toBe("none");
      });
    } finally {
      process.env.NODE_ENV = prev.env;
      process.env.OTP_DEV_MODE = prev.dev;
    }
  });
});
