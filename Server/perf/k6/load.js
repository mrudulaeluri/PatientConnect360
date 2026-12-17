// k6 load test for the main read paths of every role.
//
// Needs a server seeded with `npm run seed:scale` and started with a raised
// rate limit (RATE_LIMIT_MULTIPLIER=1000), because every virtual user comes
// from the same IP. Run with Docker (no local k6 needed):
//
//   docker run --rm -i -v "$PWD/perf:/perf" -e BASE_URL=http://host.docker.internal:4000 \
//     grafana/k6 run /perf/k6/load.js
//
// Environment: BASE_URL, VUS (default 20), DURATION (default 60s),
// LOGIN_RATE (logins per second, default 2), PASSWORD (default Scale!Pass2026),
// SUMMARY (file to write the JSON summary to, default /perf/results/k6-summary.json).
import http from "k6/http";
import { check, group } from "k6";

const BASE = __ENV.BASE_URL || "http://localhost:4000";
const PASSWORD = __ENV.PASSWORD || "Scale!Pass2026";
const VUS = Number(__ENV.VUS || 20);
const DURATION = __ENV.DURATION || "60s";
const PATIENTS = 50;
const CLINICIANS = 10;

const ENDPOINTS = [
  "login",
  "patient dashboard: visits",
  "patient dashboard: medications",
  "patient dashboard: latest vitals",
  "records overview",
  "schedule",
  "message list",
  "clinician worklist",
  "admin KPIs",
];

export const options = {
  scenarios: {
    browse: { executor: "constant-vus", vus: VUS, duration: DURATION, exec: "browse" },
    login: {
      executor: "constant-arrival-rate",
      rate: Number(__ENV.LOGIN_RATE || 2),
      timeUnit: "1s",
      duration: DURATION,
      preAllocatedVUs: 5,
      maxVUs: 20,
      exec: "login",
    },
  },
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max"],
  // One threshold per endpoint so the summary reports each one separately.
  thresholds: Object.fromEntries([
    ["http_req_failed", ["rate<0.01"]],
    ...ENDPOINTS.map((n) => [`http_req_duration{name:${n}}`, ["p(95)<5000"]]),
    ...ENDPOINTS.map((n) => [`http_reqs{name:${n}}`, ["count>=0"]]),
    ...ENDPOINTS.map((n) => [`http_req_failed{name:${n}}`, ["rate<0.01"]]),
  ]),
};

const pad = (n) => String(n).padStart(5, "0");

function signIn(username) {
  const res = http.post(`${BASE}/api/auth/login`, JSON.stringify({ emailOrUsername: username, password: PASSWORD }), {
    headers: { "Content-Type": "application/json" },
    tags: { name: "login" },
  });
  check(res, { "login 200": (r) => r.status === 200 });
  const cookie = res.cookies.auth && res.cookies.auth[0] ? `auth=${res.cookies.auth[0].value}` : "";
  const body = res.status === 200 ? res.json() : null;
  return { cookie, id: body ? body.user.id : null };
}

export function setup() {
  const patients = [];
  for (let i = 1; i <= PATIENTS; i++) patients.push(signIn(`scale_patient_${pad(i)}`));
  const clinicians = [];
  for (let i = 1; i <= CLINICIANS; i++) clinicians.push(signIn(`scale_clinician_${pad(i)}`));
  const admin = signIn("scale_admin_00001");
  if (patients.some((p) => !p.id) || clinicians.some((c) => !c.id) || !admin.id) {
    throw new Error("setup sign-in failed: seed with `npm run seed:scale` and raise RATE_LIMIT_MULTIPLIER");
  }
  return { patients, clinicians, admin };
}

function get(path, cookie, name) {
  const res = http.get(`${BASE}${path}`, { headers: { Cookie: cookie }, tags: { name } });
  check(res, { [`${name} 200`]: (r) => r.status === 200 });
  return res;
}

export function browse(data) {
  const p = data.patients[(__VU * 7 + __ITER) % data.patients.length];
  const c = data.clinicians[(__VU + __ITER) % data.clinicians.length];
  const now = new Date();
  const from = now.toISOString();
  const to = new Date(now.getTime() + 28 * 864e5).toISOString();

  group("patient", () => {
    get("/api/visits", p.cookie, "patient dashboard: visits");
    get("/api/medications?status=ACTIVE", p.cookie, "patient dashboard: medications");
    get(`/api/vitals/latest/${p.id}`, p.cookie, "patient dashboard: latest vitals");
    get(`/api/records/overview?patientId=${p.id}`, p.cookie, "records overview");
    get(`/api/schedule?from=${from}&to=${to}&includePrepTasks=true`, p.cookie, "schedule");
    get("/api/simple-messages/inbox", p.cookie, "message list");
  });
  group("clinician", () => {
    get("/api/visits", c.cookie, "clinician worklist");
  });
  // The admin dashboard is opened far less often than patient/clinician views.
  if (__ITER % 10 === 0) {
    group("admin", () => {
      get("/api/admin/analytics", data.admin.cookie, "admin KPIs");
    });
  }
}

export function login() {
  const n = 100 + ((__ITER * 13 + __VU) % 2900);
  signIn(`scale_patient_${pad(n)}`);
}

export function handleSummary(data) {
  const out = __ENV.SUMMARY || "/perf/results/k6-summary.json";
  const seconds = data.state.testRunDurationMs / 1000;
  const rows = ENDPOINTS.map((name) => {
    const d = data.metrics[`http_req_duration{name:${name}}`];
    const n = data.metrics[`http_reqs{name:${name}}`];
    const f = data.metrics[`http_req_failed{name:${name}}`];
    return {
      endpoint: name,
      requests: n ? n.values.count : 0,
      rps: n ? Math.round((n.values.count / seconds) * 10) / 10 : 0,
      p50: d ? Math.round(d.values.med * 10) / 10 : null,
      p95: d ? Math.round(d.values["p(95)"] * 10) / 10 : null,
      errorRate: f ? f.values.rate : null,
    };
  });
  const total = {
    requests: data.metrics.http_reqs.values.count,
    rps: Math.round(data.metrics.http_reqs.values.rate * 10) / 10,
    p50: Math.round(data.metrics.http_req_duration.values.med * 10) / 10,
    p95: Math.round(data.metrics.http_req_duration.values["p(95)"] * 10) / 10,
    errorRate: data.metrics.http_req_failed.values.rate,
    seconds,
    vus: VUS,
  };
  const lines = rows.map(
    (r) => `${r.endpoint.padEnd(34)} ${String(r.requests).padStart(7)} req ${String(r.rps).padStart(7)} req/s  p50 ${String(r.p50).padStart(8)} ms  p95 ${String(r.p95).padStart(8)} ms  errors ${(r.errorRate * 100).toFixed(2)}%`
  );
  lines.push(`${"all requests".padEnd(34)} ${String(total.requests).padStart(7)} req ${String(total.rps).padStart(7)} req/s  p50 ${String(total.p50).padStart(8)} ms  p95 ${String(total.p95).padStart(8)} ms  errors ${(total.errorRate * 100).toFixed(2)}%`);
  return {
    stdout: lines.join("\n") + "\n",
    [out]: JSON.stringify({ measuredAt: new Date().toISOString(), baseUrl: BASE, total, endpoints: rows }, null, 2) + "\n",
  };
}
