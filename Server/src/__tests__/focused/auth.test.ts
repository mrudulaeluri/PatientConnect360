// Authentication: cookie flags, token validation, role checks, startup config,
// lockout and rate limiting.
import jwt from "jsonwebtoken";
import request from "supertest";
import { app } from "../../app";
import { fx } from "../fixtures";
import { createUser, login } from "../helpers";

const secret = () => process.env.JWT_SECRET as string;
const asCookie = (token: string) => `auth=${token}`;

describe("auth cookie", () => {
  it("is httpOnly, SameSite=Lax, path=/ and not Secure outside production", async () => {
    const res = await request(app).post("/api/auth/login").send({ emailOrUsername: fx.patient.username, password: fx.password });
    expect(res.status).toBe(200);
    const cookie = (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("auth="))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).not.toMatch(/;\s*Secure/i);
    expect(res.body.user).toEqual(expect.objectContaining({ username: fx.patient.username, role: "PATIENT" }));
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|token/i);
  });

  it("is Secure and SameSite=None in production", () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { authCookieOptions } = require("../../lib/authToken");
        expect(authCookieOptions()).toEqual(expect.objectContaining({ httpOnly: true, secure: true, sameSite: "none" }));
      });
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  it("remember-me extends the cookie to 30 days", async () => {
    const res = await request(app).post("/api/auth/login").send({ emailOrUsername: fx.patient.username, password: fx.password, rememberMe: true });
    const cookie = (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("auth="))!;
    const maxAge = Number(/Max-Age=(\d+)/i.exec(cookie)![1]);
    expect(maxAge).toBe(30 * 24 * 60 * 60);
  });

  it("logout clears the cookie", async () => {
    const res = await request(app).post("/api/auth/logout");
    const cookie = (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("auth="))!;
    expect(cookie).toMatch(/Expires=Thu, 01 Jan 1970/);
  });
});

describe("token validation", () => {
  const route = "/api/notifications";

  it("accepts a valid token", async () => {
    const token = jwt.sign({ uid: fx.patient.id, role: "PATIENT" }, secret(), { expiresIn: "5m" });
    expect((await request(app).get(route).set("Cookie", asCookie(token))).status).toBe(200);
  });

  it("rejects an expired token", async () => {
    const token = jwt.sign({ uid: fx.patient.id, role: "PATIENT", exp: Math.floor(Date.now() / 1000) - 60 }, secret());
    expect((await request(app).get(route).set("Cookie", asCookie(token))).status).toBe(401);
  });

  it("rejects a token whose payload was edited (role escalated)", async () => {
    const token = jwt.sign({ uid: fx.patient.id, role: "PATIENT" }, secret(), { expiresIn: "5m" });
    const [h, , s] = token.split(".");
    const forgedPayload = Buffer.from(JSON.stringify({ uid: fx.patient.id, role: "ADMIN" })).toString("base64url");
    const tampered = `${h}.${forgedPayload}.${s}`;
    expect((await request(app).get("/api/admin/users").set("Cookie", asCookie(tampered))).status).toBe(401);
  });

  it("rejects a token signed with another secret", async () => {
    const token = jwt.sign({ uid: fx.admin.id, role: "ADMIN" }, "dev_secret", { expiresIn: "5m" });
    expect((await request(app).get("/api/admin/users").set("Cookie", asCookie(token))).status).toBe(401);
  });

  it("rejects an unsigned (alg=none) token", async () => {
    const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({ uid: fx.admin.id, role: "ADMIN" })).toString("base64url");
    expect((await request(app).get("/api/admin/users").set("Cookie", asCookie(`${header}.${payload}.`))).status).toBe(401);
  });

  it("rejects a token with an unknown role", async () => {
    const token = jwt.sign({ uid: fx.admin.id, role: "SUPERUSER" }, secret(), { expiresIn: "5m" });
    expect((await request(app).get(route).set("Cookie", asCookie(token))).status).toBe(401);
  });

  it("/api/auth/me returns no user for a tampered token", async () => {
    const res = await request(app).get("/api/auth/me").set("Cookie", asCookie("not.a.jwt"));
    expect(res.status).toBe(200);
    expect(res.body.user).toBeNull();
  });
});

describe("role checks", () => {
  it.each([
    ["patient", () => fx.patient.username],
    ["caregiver", () => fx.caregiver.username],
    ["clinician", () => fx.clinician.username],
  ])("%s cannot use admin endpoints", async (_role, username) => {
    const cookie = await login(username(), fx.password);
    expect((await request(app).get("/api/admin/users").set("Cookie", cookie)).status).toBe(403);
    expect((await request(app).put(`/api/admin/users/${fx.patient.id}`).set("Cookie", cookie).send({ role: "ADMIN" })).status).toBe(403);
  });

  it("signed-out requests get 401", async () => {
    expect((await request(app).get("/api/admin/users")).status).toBe(401);
    expect((await request(app).get("/api/visits")).status).toBe(401);
  });

  it("direct registration cannot create an admin", async () => {
    const res = await request(app).post("/api/auth/register").send({
      email: `selfadmin_${Date.now()}@example.com`, username: `selfadmin_${Date.now()}`, password: "Str0ng!Password", role: "ADMIN",
    });
    expect(res.status).toBe(403);
  });
});

describe("startup configuration", () => {
  function loadConfigWith(secretValue: string | undefined) {
    const prev = process.env.JWT_SECRET;
    if (secretValue === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = secretValue;
    try {
      let result: unknown;
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const config = require("../../config");
        try {
          config.assertConfig();
          result = "ok";
        } catch (e) {
          result = e;
        }
      });
      return result;
    } finally {
      process.env.JWT_SECRET = prev;
    }
  }

  it("refuses to start without JWT_SECRET", () => {
    expect(String(loadConfigWith(undefined))).toMatch(/JWT_SECRET is not set/);
  });

  it("refuses a JWT_SECRET shorter than 32 characters", () => {
    expect(String(loadConfigWith("dev_secret"))).toMatch(/at least 32 characters/);
  });

  it("accepts a long secret", () => {
    expect(loadConfigWith("x".repeat(48))).toBe("ok");
  });
});

describe("login abuse protection", () => {
  it("does not reveal whether the account exists and never returns credentials", async () => {
    const unknown = await request(app).post("/api/auth/login").send({ emailOrUsername: "nobody_here", password: "wrong" });
    const wrongPw = await request(app).post("/api/auth/login").send({ emailOrUsername: fx.otherClinician.username, password: "wrong" });
    expect(unknown.status).toBe(401);
    expect(wrongPw.status).toBe(401);
    expect(unknown.body).toEqual({ error: "invalid credentials" });
    expect(wrongPw.body).toEqual({ error: "invalid credentials" });
  });

  it("locks an account after 5 failed attempts", async () => {
    const pw = "Correct!Horse9";
    const user = await createUser("PATIENT", pw);
    for (let i = 0; i < 5; i++) {
      expect((await request(app).post("/api/auth/login").send({ emailOrUsername: user.username, password: "wrong" })).status).toBe(401);
    }
    const locked = await request(app).post("/api/auth/login").send({ emailOrUsername: user.username, password: pw });
    expect(locked.status).toBe(423);
  });

  it("rate-limits repeated failed logins for one account (429 on the 11th)", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      statuses.push((await request(app).post("/api/auth/login").send({ emailOrUsername: "ratelimit_probe", password: "wrong" })).status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});
