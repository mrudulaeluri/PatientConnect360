// Hits every API route as every role (plus signed out) and checks the result
// against the declared access matrix in accessMatrix.ts.
import { listRoutes } from "../../lib/routeInventory";
import request from "supertest";
import { app } from "../../app";
import { fx } from "../fixtures";
import { ACCESS_MATRIX, ROLES, Role, MatrixEntry, Req } from "./accessMatrix";

type Sessions = Record<Exclude<Role, "anon">, string>;

async function login(username: string): Promise<string> {
  const res = await request(app).post("/api/auth/login").send({ emailOrUsername: username, password: fx.password });
  if (res.status !== 200) throw new Error(`login ${username} failed: ${res.status}`);
  const raw = res.headers["set-cookie"] as unknown as string[];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

export function send(entry: Pick<MatrixEntry, "method">, req: Req, cookie?: string) {
  const method = entry.method.toLowerCase() as "get" | "post" | "put" | "patch" | "delete";
  let r = request(app)[method](req.path);
  if (cookie) r = r.set("Cookie", cookie);
  if (req.upload) {
    for (const [k, v] of Object.entries(req.upload.fields)) r = r.field(k, v);
    return r.attach("file", req.upload.content, { filename: req.upload.filename, contentType: req.upload.contentType ?? "text/plain" });
  }
  if (req.body !== undefined) r = r.send(req.body);
  return r;
}

let sessions: Sessions;

beforeAll(async () => {
  sessions = {
    patient: await login(fx.patient.username),
    caregiver: await login(fx.caregiver.username),
    clinician: await login(fx.clinician.username),
    admin: await login(fx.admin.username),
  };
});

describe("access matrix covers every route", () => {
  it("has exactly one entry per (method, route) the server exposes", () => {
    const served = listRoutes(app).routes.map((r) => `${r.method} ${r.path}`).sort();
    const declared = ACCESS_MATRIX.map((e) => `${e.method} ${e.route}`).sort();
    expect(declared.filter((d, i) => declared.indexOf(d) !== i)).toEqual([]);
    expect(served.filter((r) => !declared.includes(r))).toEqual([]); // undeclared routes
    expect(declared.filter((d) => !served.includes(d))).toEqual([]); // stale entries
  });
});

describe.each(ACCESS_MATRIX.map((e) => [`${e.method} ${e.route}`, e] as const))("%s", (_name, entry) => {
  it.each(ROLES)("as %s", async (role) => {
    const cookie = role === "anon" ? undefined : sessions[role];
    const allowed = entry.allow.includes(role);
    const req = allowed ? (entry.probe ?? entry.real)(fx, role) : entry.real(fx, role);
    const res = await send(entry, req, cookie);

    if (allowed) {
      // Gets past authorization; validation errors / 404 / rate limits are fine, crashes are not.
      expect({ role, rejected: [401, 403].includes(res.status), crashed: res.status >= 500 }).toEqual({
        role,
        rejected: false,
        crashed: false,
      });
    } else {
      expect({ role, status: res.status }).toEqual({ role, status: role === "anon" ? 401 : 403 });
    }
  });
});
