/**
 * Measures p50 / p95 latency and SQL queries per request for the dashboard,
 * records, schedule and messaging endpoints, against whatever database
 * DATABASE_URL points at (seed it first with `npm run seed:scale`).
 *
 *   npm run bench -- [--iterations=50] [--warmup=5] [--out=perf/results/after.json] [--only=records]
 *
 * The app is started in-process on a random local port and called over HTTP
 * one request at a time, so numbers are per-request server latency without
 * concurrency. Signs in as scale_patient_00001, scale_clinician_00001,
 * scale_caregiver_00001 and scale_admin_00001.
 */
process.env.PRISMA_QUERY_EVENTS = "1";
process.env.DISABLE_REMINDER_SCHEDULER = "true";
process.env.RATE_LIMIT_MULTIPLIER = process.env.RATE_LIMIT_MULTIPLIER || "1000";

import "../src/loadEnv";
import { execSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import type { AddressInfo } from "net";

type Role = "patient" | "clinician" | "caregiver" | "admin";
type Endpoint = { name: string; role: Role; path: (ctx: Ctx) => string };
type Ctx = { ids: Record<Role, string> };

const DAY = 864e5;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();

export const ENDPOINTS: Endpoint[] = [
  { name: "patient: visits", role: "patient", path: () => "/api/visits" },
  { name: "patient: active medications", role: "patient", path: () => "/api/medications?status=ACTIVE" },
  { name: "patient: latest vitals", role: "patient", path: (c) => `/api/vitals/latest/${c.ids.patient}` },
  { name: "patient: records overview", role: "patient", path: (c) => `/api/records/overview?patientId=${c.ids.patient}` },
  { name: "patient: schedule (4 weeks)", role: "patient", path: () => `/api/schedule?from=${iso(0)}&to=${iso(28)}&includePrepTasks=true` },
  { name: "patient: message inbox", role: "patient", path: () => "/api/simple-messages/inbox" },
  { name: "patient: conversation list", role: "patient", path: () => "/api/simple-messages/conversations" },
  { name: "patient: messageable clinicians", role: "patient", path: () => "/api/simple-messages/assigned-clinicians" },
  { name: "caregiver: overview", role: "caregiver", path: () => "/api/caregiver/overview" },
  { name: "clinician: worklist visits", role: "clinician", path: () => "/api/visits" },
  { name: "clinician: schedule (4 weeks)", role: "clinician", path: () => `/api/schedule?from=${iso(0)}&to=${iso(28)}&includePrepTasks=true` },
  { name: "clinician: assigned patients", role: "clinician", path: () => "/api/simple-messages/assigned-patients" },
  { name: "clinician: message inbox", role: "clinician", path: () => "/api/simple-messages/inbox" },
  { name: "admin: stats", role: "admin", path: () => "/api/admin/stats" },
  { name: "admin: analytics KPIs", role: "admin", path: () => "/api/admin/analytics" },
  { name: "admin: daily analytics", role: "admin", path: () => "/api/admin/daily-analytics" },
];

function arg(name: string, fallback: string) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

function percentile(sorted: number[], p: number) {
  if (sorted.length === 0) return NaN;
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))];
}

async function main() {
  const iterations = Number(arg("iterations", "50"));
  const warmup = Number(arg("warmup", "5"));
  const only = arg("only", "");
  const out = arg("out", "");

  const { app } = await import("../src/app");
  const { prisma, onQuery } = await import("../src/db");

  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const password = process.env.SCALE_PASSWORD || "Scale!Pass2026";
  const cookies = {} as Record<Role, string>;
  const ids = {} as Record<Role, string>;
  for (const role of ["patient", "clinician", "caregiver", "admin"] as Role[]) {
    const username = `scale_${role}_00001`;
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ emailOrUsername: username, password }),
    });
    if (res.status !== 200) throw new Error(`Login as ${username} failed (${res.status}). Run npm run seed:scale first.`);
    cookies[role] = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    ids[role] = (await res.json()).user.id;
  }
  const ctx: Ctx = { ids };

  let queries = 0;
  onQuery(() => {
    queries += 1;
  });

  const results: { endpoint: string; path: string; status: number; bytes: number; queries: number; p50: number; p95: number; mean: number; n: number }[] = [];
  for (const ep of ENDPOINTS.filter((e) => !only || e.name.includes(only))) {
    const url = `${base}${ep.path(ctx)}`;
    const times: number[] = [];
    let status = 0;
    let bytes = 0;
    let q = 0;
    for (let i = 0; i < warmup + iterations; i++) {
      queries = 0;
      const t0 = process.hrtime.bigint();
      const res = await fetch(url, { headers: { cookie: cookies[ep.role] } });
      const body = await res.arrayBuffer();
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      status = res.status;
      bytes = body.byteLength;
      q = queries;
      if (i >= warmup) times.push(ms);
    }
    if (status !== 200) throw new Error(`${ep.name} returned ${status}`);
    times.sort((a, b) => a - b);
    const round = (x: number) => Math.round(x * 10) / 10;
    results.push({
      endpoint: ep.name,
      path: ep.path(ctx).split("?")[0].replace(ids.patient, ":patientId"),
      status,
      bytes,
      queries: q,
      p50: round(percentile(times, 50)),
      p95: round(percentile(times, 95)),
      mean: round(times.reduce((a, b) => a + b, 0) / times.length),
      n: times.length,
    });
    console.log(`${ep.name.padEnd(34)} p50 ${String(round(percentile(times, 50))).padStart(7)} ms  p95 ${String(round(percentile(times, 95))).padStart(7)} ms  ${String(q).padStart(4)} queries  ${(bytes / 1024).toFixed(1).padStart(8)} KB`);
  }

  const counts = {
    patients: await prisma.user.count({ where: { role: "PATIENT" } }),
    clinicians: await prisma.user.count({ where: { role: "CLINICIAN" } }),
    caregivers: await prisma.user.count({ where: { role: "CAREGIVER" } }),
    visits: await prisma.visit.count(),
    messages: await prisma.message.count(),
    documents: await prisma.patientDocument.count(),
    vitals: await prisma.vitalSign.count(),
  };
  let commit = "unknown";
  try {
    commit = execSync("git rev-parse --short HEAD").toString().trim();
  } catch {
    /* not a git checkout */
  }
  const report = {
    commit,
    measuredAt: new Date().toISOString(),
    iterations,
    warmup,
    machine: `${os.cpus()[0]?.model ?? "unknown cpu"} x${os.cpus().length}, ${Math.round(os.totalmem() / 2 ** 30)} GB, ${process.platform}`,
    node: process.version,
    dataset: counts,
    results,
  };
  if (out) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
    console.log(`\nWrote ${out}`);
  }
  server.close();
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
