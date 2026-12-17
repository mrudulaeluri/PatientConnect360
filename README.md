# PatientConnect360

[![CI](https://github.com/mrudulaeluri29/PatientConnect360/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/mrudulaeluri29/PatientConnect360/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![React 19](https://img.shields.io/badge/React_19-20232A?logo=react&logoColor=61DAFB)
![Express 5](https://img.shields.io/badge/Express_5-000000?logo=express&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-2D3748?logo=prisma&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL_16-4169E1?logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker_Compose-2496ED?logo=docker&logoColor=white)

**A patient portal for home health care: "MyChart for home health."**

When a patient leaves the hospital and continues care at home, they usually lose the digital visibility a hospital portal gave them. Schedules change by phone call, care plans live on paper, and families are left out of the loop. PatientConnect360 gives patients, their families, clinicians and the home-health agency one shared, secure place for visit schedules, care plans, recovery progress, documents and messages.

---

## At a glance

| | |
|---|---|
| **What it is** | A full-stack, multi-role web application: React 19 web app, Express 5 REST API, PostgreSQL via Prisma |
| **Users** | Four roles: patients, family caregivers (MPOA), clinicians and agency administrators |
| **Size** | 130 API routes · 37 database models · 24 migrations · 30 pages and 33 shared components |
| **Quality** | 1,091 automated tests in 26 suites, 70.47% line coverage, run on every push by GitHub Actions |
| **Security** | Every route checked against every role, plus 240 cross-patient access (IDOR) tests |
| **Performance** | Benchmarked on 3,000 patients and 60,000 visits; slowest admin endpoint went from 863 ms to 17 ms (p50) |
| **Run it** | `docker compose up --build`; no API keys needed |

---

## Contents

- [Features](#features)
- [Quick start](#quick-start)
- [Architecture](#architecture)
- [Roles and access control](#roles-and-access-control)
- [Security](#security)
- [Testing and CI](#testing-and-ci)
- [Performance](#performance)
- [Third-party integrations](#third-party-integrations)
- [Project structure](#project-structure)
- [Developer reference](#developer-reference)
- [Known limitations](#known-limitations)
- [Product background](#product-background)

---

## Features

**For patients**
- Dashboard with upcoming visits, active medications and latest vitals
- Calendar of visits with prep tasks ("have your medication list ready"), plus requests to book, reschedule or cancel
- Care plan with problems, goals and interventions; patients record their own progress and check-ins
- Home exercise program with completion tracking, and a therapy progress view
- Medical documents, secure messaging with the care team, and in-app notifications
- Privacy controls that decide what family caregivers can see

**For family caregivers**
- Join through an invitation code from the patient
- Overview, schedule, alerts and progress for each linked patient, limited by that patient's privacy settings

**For clinicians**
- Worklist and schedule of assigned patients; availability submitted for admin approval
- Vitals, medications, care plans, exercise assignments and documents for their patients
- Visit documentation, with completion blocked until notes meet a minimum standard

**For agency administrators**
- KPI dashboard: visits per week, cancellation and reschedule rates, daily active users, family feedback
- User management, patient–clinician assignments, visit request review and availability approval
- Invitation-based onboarding, searchable and exportable audit log, agency branding and settings

**Platform**
- Signup verified with one-time codes, password reset, account lockout and rate limiting
- Visit reminders by email and SMS from a background scheduler
- Audit logging of sensitive actions

---

## Quick start

Requires [Docker](https://docs.docker.com/get-docker/). From a fresh clone:

```bash
docker compose up --build
```

Then open **http://localhost:8080**. The API runs at http://localhost:4000.

Compose starts PostgreSQL, applies every migration, seeds one account per role, and starts the API and the web app. Sign in with any of these accounts (local only):

| Role | Username | Password |
|---|---|---|
| Admin | `fx_admin` | `Fixture!Pass2026` |
| Clinician | `fx_clinician` | `Fixture!Pass2026` |
| Patient | `fx_patient` | `Fixture!Pass2026` |
| Caregiver (linked to `fx_patient`) | `fx_caregiver` | `Fixture!Pass2026` |

To explore with realistic volume, load the benchmark dataset: `SEED_SCALE=0.1 docker compose up --build` (10%) or `SEED_SCALE=1` (full size).

No external API keys are needed. Signup codes use the fixed development code `246810`, emails are skipped, and document upload reports that storage is not configured. See [Third-party integrations](#third-party-integrations) to turn them on.

<details>
<summary><b>Run without Docker</b></summary>

Requires Node.js 22 and PostgreSQL.

```bash
npm run setup                       # installs Server and Client/web dependencies
cp Server/.env.example Server/.env  # set DATABASE_URL and JWT_SECRET (32+ characters)
cd Server && npx prisma migrate deploy && npm run seed:fixtures
cd .. && npm run dev                # API on :4000, web app on :5173
```
</details>

---

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    W["Client/web<br/>React 19 + Vite + TypeScript"]
  end
  subgraph Server["Server (Express 5 + TypeScript)"]
    MW["Middleware<br/>CORS allow-list, body limits,<br/>rate limits, requireAuth / requireRole"]
    R["Route modules<br/>(130 routes)"]
    ACC["lib/patientAccess<br/>SELF · CAREGIVER · CLINICIAN · ADMIN · NONE"]
    SCH["Reminder scheduler"]
  end
  DB[("PostgreSQL<br/>Prisma 6, 37 models")]
  TW["Twilio Verify<br/>(signup codes, SMS)"]
  SG["SendGrid<br/>(email)"]
  AZ["Azure Blob Storage<br/>(patient documents)"]

  W -- "HTTP(S), httpOnly JWT cookie" --> MW --> R
  R --> ACC --> DB
  R --> DB
  SCH --> DB
  R -. optional .-> TW
  R -. optional .-> SG
  SCH -. optional .-> SG
  R -. "optional, SAS download URLs" .-> AZ
```

| Layer | Technology |
|---|---|
| Web app | React 19, TypeScript, Vite, React Router, Axios, Recharts |
| API | Node.js 22, Express 5, TypeScript, express-rate-limit, Multer |
| Data | PostgreSQL 16, Prisma ORM 6 |
| Auth | JWT in httpOnly cookies, bcrypt |
| Integrations | Twilio Verify, SendGrid, Azure Blob Storage (all optional) |
| Testing | Jest, ts-jest, Supertest, k6 |
| Delivery | Docker Compose, nginx, GitHub Actions |

**Design choices worth noting**

- **One place decides patient access.** Every patient-scoped route asks `lib/patientAccess.ts` for the caller's relationship to the patient instead of checking roles ad hoc.
- **Same-origin deployment.** nginx serves the web build and proxies `/api`, so the session cookie stays first-party.
- **Integrations degrade gracefully.** Each third-party service is optional, so the whole app runs locally and in CI without credentials.

---

## Roles and access control

| Role | Who | Can see |
|---|---|---|
| Patient | The person receiving care | Their own visits, care plan, medications, vitals, documents and messages |
| Caregiver / MPOA | Family member linked by the patient's invitation code | Patients they are linked to. Documents and care plan only if the patient allows it. |
| Clinician | Nurse or therapist | Patients an admin has assigned to them |
| Admin | Agency staff | The whole agency: users, assignments, visit requests, audit log, settings |

Every patient-scoped request resolves to one access level: `SELF`, `CAREGIVER`, `CLINICIAN`, `ADMIN` or `NONE`. `NONE` is always refused.

**Example:** `GET /api/records/overview?patientId=P`

- Patient P gets their overview.
- P's linked caregiver gets it, minus the care plan and documents if P has turned those off.
- P's assigned clinician gets everything, including documents hidden from the patient.
- Any other patient, any unlinked caregiver, and any clinician not assigned to P gets `403 Forbidden`.

The rules for all 130 routes are declared in one file, [`accessMatrix.ts`](Server/src/__tests__/authz/accessMatrix.ts), and enforced by tests. Adding a route without declaring who may call it fails the build.

### A refused request, on purpose

An unlinked caregiver signs in and asks for another patient's records:

```bash
curl -s -c jar -H 'Content-Type: application/json' \
  -d '{"emailOrUsername":"fx_caregiver_unlinked","password":"Fixture!Pass2026"}' \
  http://localhost:8080/api/auth/login

curl -s -b jar http://localhost:8080/api/vitals/latest/<fx_patient's id>
# {"error":"Forbidden"}   (HTTP 403)
```

`fx_patient`'s id can be read with `docker compose exec db psql -U postgres -d pc360 -c "select id from \"User\" where username='fx_patient'"`.

The security audit found that this exact request used to return the patient's vitals; commit `ca1b90f` fixed it. The test that now guards it, along with similar cases, runs with:

```bash
cd Server && npx jest src/__tests__/authz/crossPatient.test.ts -t "latest vitals"
```

---

## Security

| Area | Implementation |
|---|---|
| Sessions | JWT signed with HS256 only, in an `httpOnly` cookie. `SameSite=Lax` locally; `Secure` and `SameSite=None` in production. 7 days, or 30 with "remember me". |
| Secrets | The server refuses to start if `JWT_SECRET` is missing or shorter than 32 characters. There is no fallback secret, and one helper ([`authToken.ts`](Server/src/lib/authToken.ts)) does all signing and verification. |
| Passwords | bcrypt hashing. At least 10 characters with upper case, lower case and a symbol, enforced on the server. Accounts lock for 15 minutes after 5 failed logins. |
| Rate limiting | Login: 10 failed attempts per account and 100 requests per IP, each per 15 minutes. Code sends: 5 per 15 min. Code checks: 10 per 15 min. Signups: 20 per hour. Invitation-code lookups: 30 per 15 min. Signup codes lock after 3 wrong tries, reset codes after 5. |
| Account privacy | Password reset gives the same response whether or not the email exists. Reset codes are single-use. |
| Onboarding | Clinician and admin signups require an invitation code. The direct register endpoint is disabled in production and never creates admins. |
| File uploads | 15 MB limit. The file extension, declared type and actual file contents must agree. Allowed: PDF, JPEG, PNG, GIF, WebP and plain text. |
| CORS | Explicit allow-list (`CORS_ORIGINS`); localhost is allowed only in development. Other origins get `403`. |
| Error handling | Database and library errors are logged on the server only. Clients receive generic messages (`404`, `413`, `500 Server error`). |

---

## Testing and CI

| Measure | Value |
|---|---|
| Test suites / tests | 26 / 1,091, all passing |
| Line coverage | 70.47% |
| Statement / branch / function coverage | 69.79% / 53.32% / 82.26% |
| Access-control matrix | 130 routes × 5 roles (signed out, patient, caregiver, clinician, admin) |
| Cross-patient (IDOR) cases | 240 |

Coverage is measured over `Server/src`, excluding tests, scripts and seed data, and the figures are from the CI run of commit `0cded5b`. Reproduce them with `cd Server && npm run test:coverage`.

What the suites cover:

- **Access matrix:** every route as every role. Denied roles must get `401` or `403`; allowed roles must get through without an error.
- **Cross-patient access:** patients, caregivers and clinicians reaching for records they have no relationship to. Responses must not contain any of the target's data, and writes must leave the database unchanged.
- **Authentication:** cookie flags, expired, tampered, re-signed and unsigned tokens, role checks, startup secret validation, lockout and rate limits.
- **Signup codes and password reset:** password policy, attempt limits, single-use codes, no account enumeration.
- **Documents:** content checks (for example, an executable renamed to `.pdf`), size limits, who may upload, and caregiver consent.
- **Feature suites:** consent settings, care plans, records overview, therapy progress, scheduling, reminders, notifications, prep tasks and admin analytics.

The test run is self-contained: it creates a throwaway PostgreSQL database, applies all migrations, seeds a user for every role, and drops the database afterwards.

[GitHub Actions](.github/workflows/ci.yml) runs on every push and pull request:

- **Server:** build, then the full test suite with coverage, against a PostgreSQL 16 service.
- **Web app:** type check, lint and production build.

---

## Performance

All numbers below come from scripts in this repository. Raw results are in [`Server/perf/results`](Server/perf/results).

### Test dataset

Seeded with `npm run seed:scale` (sizes are configurable): 1 agency, 100 clinicians, 3,000 patients, 1,500 caregivers, 60,000 visits, 30,000 messages in 4,500 conversations, 10,000 document records, 60,000 vital signs, 12,000 medications, and 3,000 care plans with 12,000 items.

### Query optimization

I turned on Prisma query logging and profiled the dashboard and records endpoints. That surfaced N+1 query patterns and analytics that loaded tens of thousands of rows into memory just to count them. The fixes moved counting into SQL, batched the per-row queries, and added composite indexes.

| Endpoint | p50 before | p50 after | p95 before | p95 after | SQL queries |
|---|---:|---:|---:|---:|---:|
| Admin stats | 862.9 ms | **16.7 ms** | 1018.9 ms | **20.9 ms** | 14 → 23 |
| Admin analytics | 847.3 ms | **16.8 ms** | 1037.6 ms | **20.8 ms** | 14 → 23 |
| Clinician schedule | 141.9 ms | **21.4 ms** | 196.4 ms | **30.9 ms** | 108 → 6 |
| Records overview | 27.5 ms | **11.7 ms** | 49.9 ms | **27.1 ms** | 17 → 11 |
| Patient schedule | 12.2 ms | 8.7 ms | 16.5 ms | 14.2 ms | 6 → 6 |
| Latest vitals | 7.4 ms | 8.8 ms | 13.5 ms | 16.1 ms | 23 → 5 |
| Admin daily analytics | 104.9 ms | 86.4 ms | 137.4 ms | 145.9 ms | 3 → 3 |

How to read the table:

- **Admin stats and analytics** now run more queries, but each one is a small aggregate instead of a full table read. They are about 50× faster.
- **The clinician schedule** previously ran one query per visit.
- **Latest vitals** now uses a fifth of the queries, but its latency change is within run-to-run noise at this data size.
- **Daily analytics** improved only at p50; see [Known limitations](#known-limitations).

**How these were measured:** 100 sequential requests per endpoint after 5 warm-up requests. "Before" is commit `ed45da0` without the new indexes; "after" is commit `1200904`. Both ran back to back on the same database. Reproduce with `npm run seed:scale` followed by `npm run bench -- --iterations=100` (in `Server/`).

### Load test (k6)

The test uses 20 concurrent virtual users for 60 seconds. They browse patient dashboards, records, schedules and messages, the clinician worklist and admin KPIs, while 2 new users sign in every second.

| Endpoint | Requests | Req/s | p50 | p95 | Errors |
|---|---:|---:|---:|---:|---:|
| Login | 182 | 2.7 | 212.7 ms | 675.5 ms | 0.00% |
| Patient dashboard: visits | 1,476 | 22.1 | 199.2 ms | 442.9 ms | 0.00% |
| Patient dashboard: medications | 1,476 | 22.1 | 32.7 ms | 46.7 ms | 0.00% |
| Patient dashboard: latest vitals | 1,476 | 22.1 | 30.1 ms | 47.9 ms | 0.00% |
| Records overview | 1,476 | 22.1 | 54.2 ms | 87.2 ms | 0.00% |
| Schedule | 1,476 | 22.1 | 26.4 ms | 39 ms | 0.00% |
| Message list | 1,476 | 22.1 | 25.1 ms | 45.2 ms | 0.00% |
| Clinician worklist | 1,476 | 22.1 | 384.4 ms | 606.9 ms | 0.00% |
| Admin KPIs | 160 | 2.4 | 323.9 ms | 531.2 ms | 0.00% |
| **All requests** | **10,674** | **159.6** | **39.3 ms** | **477.8 ms** | **0.00%** |

The script is [`Server/perf/k6/load.js`](Server/perf/k6/load.js), run through the `grafana/k6` Docker image. Full instructions are in [Developer reference](#developer-reference).

**Test environment:** one laptop (Intel Core Ultra 7 155H, 15 GB RAM, Windows 11, Node 22, PostgreSQL 16 in Docker), with the load generator, API and database on the same machine. These figures show relative improvement and rough capacity, not production capacity.

---

## Third-party integrations

All integrations are optional, and the app runs fully without them.

| Service | Purpose | Without credentials |
|---|---|---|
| **Twilio Verify** | One-time codes at signup; SMS visit reminders | A fixed development code is accepted (outside production only) |
| **SendGrid** | Visit reminders, invitation emails, password-reset codes | Emails are skipped and a warning is logged |
| **Azure Blob Storage** | Stores patient documents; issues short-lived signed download links | Upload and download return `503`; listing still works |

The environment variables are documented in [`Server/.env.example`](Server/.env.example).

---

## Project structure

```text
PatientConnect360/
├── Client/
│   ├── web/                  # React 19 + Vite web app (the product)
│   │   └── src/
│   │       ├── pages/        # Role dashboards, login, signup flows
│   │       ├── components/   # Shared UI: calendar, care plan, documents, admin panels
│   │       ├── api/          # Typed API clients
│   │       └── auth/, branding/, contexts/   # Session, agency branding and toast providers
│   └── mobile/               # Early React Native prototype (see Known limitations)
├── Server/
│   ├── prisma/               # Schema and 24 migrations
│   ├── src/
│   │   ├── routes/           # REST route modules
│   │   ├── lib/              # Access control, scheduling, KPIs, file checks, tokens
│   │   ├── middleware/       # Auth, roles, rate limits
│   │   └── __tests__/        # Jest suites (authz, focused, feature)
│   ├── scripts/              # Seeding, benchmarking, route inventory
│   └── perf/                 # k6 load test and recorded results
├── .github/workflows/ci.yml  # CI pipeline
├── docker-compose.yml        # One-command local environment
└── Feature*_ImplementationPlan.md   # Design plans for the five feature areas
```

---

## Developer reference

| Command (in `Server/`) | Purpose |
|---|---|
| `npm run dev` | API with auto-reload |
| `npm run build` | Generate the Prisma client and compile TypeScript |
| `npm run test:coverage` | All test suites with coverage (needs PostgreSQL; set `TEST_DATABASE_URL` if it is not on `localhost:5432`) |
| `npm run routes` | Print every API route |
| `npm run seed:fixtures` | One known account per role |
| `npm run seed:scale -- --scale=0.1` | Synthetic dataset at any size; `--reset` replaces an earlier one |
| `npm run bench` | Endpoint p50/p95 and SQL queries per request |
| `PRISMA_LOG_QUERIES=1 npm run dev` | Log every SQL statement (`PRISMA_SLOW_QUERY_MS=50` logs only slow ones) |

| Command (in `Client/web/`) | Purpose |
|---|---|
| `npm run dev` | Web app on port 5173, proxying `/api` to port 4000 |
| `npm run typecheck` / `npm run lint` / `npm run build` | The same checks CI runs |

<details>
<summary><b>Running the k6 load test</b></summary>

```bash
# Terminal 1: build and start the API against the scale database.
# Rate limits are raised because every virtual user shares one IP.
cd Server && npm run build
DATABASE_URL=postgresql://... JWT_SECRET=<32+ chars> RATE_LIMIT_MULTIPLIER=1000 \
  DISABLE_REMINDER_SCHEDULER=true NODE_ENV=production PORT=4100 node dist/index.js

# Terminal 2: run k6 from Docker.
cd Server
docker run --rm -v "$PWD/perf:/perf" -e BASE_URL=http://host.docker.internal:4100 \
  grafana/k6 run /perf/k6/load.js
```
</details>

---

## Known limitations

- **Old credentials remain in git history.** Earlier commits contain a hosted database connection string (added and removed on 2026-03-03), test-mail credentials and a test login. The files are gone, but history was not rewritten, so those credentials should be treated as exposed and rotated.
- **The clinician worklist loads the full visit history** in one response: 745 KB for 600 visits at benchmark scale. It is the slowest call under load. Fixing it needs paging or a date range in both the API and the web app.
- **Admin daily analytics still scans visits by date** (p95 about 140 ms at 60,000 visits).
- **Rate limits are kept in memory per process.** Running several API instances would need a shared store such as Redis.
- **Document upload, email and SMS are not tested end to end without real credentials.** The tests cover validation and access checks up to the external call.
- **Performance numbers come from one laptop**, not a deployed environment.
- **`Client/mobile` is an early prototype.** It is not built, tested or kept in step with the API.
- **The Docker Compose setup is for local use only.** Its JWT secret is a public placeholder, and development-mode signup codes are enabled.
- **Web lint passes with 4 warnings** (`react-hooks/exhaustive-deps`).

---

## Product background

<details>
<summary><b>The problem and the original concept</b></summary>

PatientConnect360 began as **"MyChart for Home Health"**, a patient- and family-facing portal that carries hospital-style transparency into the home after discharge.

Portals such as MyChart and Healow give patients access to records, appointments and provider messaging in clinical settings, but that visibility usually stops once care moves into the home. Home-health agencies fall back on fragmented systems, phone calls, paper instructions and manual updates. PatientConnect360 is meant to be the continuity-of-care bridge between hospital discharge and care at home.

**Who it serves**
- **Primary:** home-health patients, their families and MPOAs, and caregivers who need timely updates and reliable communication.
- **Secondary:** nurses, therapists and aides who need a structured, secure channel to patients.
- **Tertiary:** agencies, administrators and physicians who need visibility into communication, satisfaction, compliance and coordination.

**Market thesis:** the U.S. home-health market spans thousands of agencies and millions of patients each year, demand grows with an aging population, and no portal has become the MyChart of home health for patients and families.

**Product pillars**
- **Care plan access:** goals, interventions and medication information for patients and families.
- **Visit schedule transparency:** immediate updates for reschedules, cancellations and delays.
- **Therapy progress tracking:** patient-friendly recovery milestones.
- **Secure messaging** between families and the care team.
- **Role-based access** for caregivers and MPOAs.
- **Web first**, with mobile access as a longer-term goal.
- **White-label / SDK architecture** for future integration with agency and EMR systems.

**Onboarding design**
- **Patients:** invitation code → account → one-time code verification → consent → communication preferences → dashboard.
- **Clinicians:** invitation code → employment and personal details → verification → consent → preferences.
- **Administrators:** invitation code → two-factor verification → organization setup → security defaults → consent → preferences.

Detailed plans for each feature area are in the `Feature*_ImplementationPlan.md` files at the repository root.
</details>
