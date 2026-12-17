# PatientConnect360

[![CI](https://github.com/mrudulaeluri29/PatientConnect360/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/mrudulaeluri29/PatientConnect360/actions/workflows/ci.yml)

PatientConnect360 is a healthcare portal monorepo centered on a **web application** and a shared **Node/Express backend** for home-health style workflows. It supports four primary roles:

- **Patient**
- **Caregiver / MPOA**
- **Clinician**
- **Administrator**

> **Current repo reality:** the active product surface is **`Client/web` + `Server`**. `Client/mobile` is an early prototype.

---

## Original Product Concept and Positioning

PatientConnect360 was originally conceived as **“MyChart for Home Health”**: a patient- and family-facing portal that extends hospital-style transparency into the post-discharge home-health setting.

The founding concept is that patients often lose digital visibility once care transitions from hospitals and clinics into home health. Traditional portals such as MyChart and Healow provide access to records, appointments, and provider messaging in clinical settings, but that transparency usually stops once care moves into the home. Home-health agencies then fall back on fragmented systems, phone calls, paper instructions, and manual updates.

PatientConnect360 is intended to close that gap by giving patients, families, caregivers, clinicians, and agencies a shared digital surface for:

- care plan visibility
- visit schedule transparency
- therapy and recovery progress visibility
- secure communication
- role-based family/caregiver participation

At the concept level, the platform is meant to act as a **continuity-of-care bridge** between hospital discharge and in-home care delivery.

---

## Target Users and Market Context

The original concept materials describe a layered audience:

### Primary users
- Home-health patients
- Families / MPOAs
- Caregivers who need real-time updates and reliable communication

### Secondary users
- Home-health clinicians such as nurses, therapists, and aides who benefit from a secure, structured patient-facing communication channel

### Tertiary stakeholders
- Home-health agencies and administrators
- Physicians and oversight stakeholders who need visibility into communication, satisfaction, compliance, and care coordination

### Market thesis from the concept docs
- The U.S. home-health market includes thousands of agencies and millions of patients annually.
- The aging population will continue increasing demand for home-health support.
- The core business thesis is that there is no dominant home-health equivalent of **MyChart / Healow** for patients and families today.

## Concept Feature Pillars

The original concept overview emphasized these major product pillars:

- **Care Plan Access** — patient/family visibility into care plans, goals, and medication-related information
- **Visit Schedule Transparency** — real-time schedule visibility with immediate updates for reschedules, cancellations, and delays
- **Therapy Progress Tracking** — patient-friendly progress indicators and milestone-style recovery visibility
- **Secure Messaging** — HIPAA-aligned two-way communication between patients/families and care teams
- **Role-Based Access Controls** — especially for caregivers and MPOAs
- **Mobile + Web Access** — conceptually designed for patient-friendly access across devices, even though the current authoritative implementation is web-first
- **SDK / White-Label Architecture** — long-term ability to integrate with or be embedded into agency/EMR ecosystems


---

## Concept-Driven Onboarding Intent

The original registration-flow materials are especially important because they explain why Feature 1 is structured the way it is.

### Patient onboarding intent
The concept docs describe patient registration as:

1. invitation or redemption code
2. account creation
3. OTP verification
4. consent capture
5. communication preference selection
6. access to the patient dashboard

### Clinician onboarding intent
The concept docs describe clinician registration as invitation-driven and more structured than ordinary self-signup, including:

- invitation / redemption code
- employment details
- personal details
- OTP verification
- consent capture
- communication preferences

### Admin onboarding intent
The concept docs describe admin onboarding as invitation-driven, including:

- invitation code
- OTP / 2FA verification
- organization setup details
- role/security defaults
- consent capture
- communication preferences

---

## Run it with one command

Requires Docker. From a fresh clone:

```bash
docker compose up --build
```

- Web app: http://localhost:8080
- API: http://localhost:4000

Compose starts Postgres, applies every migration, seeds one account per role, then starts the API and the web app. nginx serves the web build and proxies `/api`, so the session cookie stays on one origin.

| Role | Username | Password |
|---|---|---|
| Admin | `fx_admin` | `Fixture!Pass2026` |
| Clinician | `fx_clinician` | `Fixture!Pass2026` |
| Patient | `fx_patient` | `Fixture!Pass2026` |
| Caregiver (linked to `fx_patient`) | `fx_caregiver` | `Fixture!Pass2026` |

These accounts exist only in your local database. To also load the benchmark dataset, use `SEED_SCALE=0.1 docker compose up --build` (10%) or `SEED_SCALE=1` (full size).

No real keys are needed. Without them:

- **Signup codes** use a fixed dev code, `246810`.
- **Emails** (reminders, invitations, password reset) are skipped.
- **Document upload and download** returns `503 storage is not configured`; the document list still works.

To enable an integration, set its variables in the environment you run `docker compose` from (see [Integrations](#integrations)).

### Without Docker

```bash
npm run setup                      # installs Server and Client/web
cp Server/.env.example Server/.env # set DATABASE_URL and JWT_SECRET (32+ characters)
cd Server && npx prisma migrate deploy && npm run seed:fixtures
cd .. && npm run dev               # API on :4000, web on :5173
```

---

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    W["Client/web<br/>React 19 + Vite + TypeScript"]
  end
  subgraph Server["Server (Express 5 + TypeScript)"]
    MW["Middleware<br/>CORS allow-list, JSON 1 MB limit,<br/>rate limits, requireAuth / requireRole"]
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

| Part | Where | Notes |
|---|---|---|
| Web app | `Client/web` | 30 page files and 33 component files (`.tsx`) |
| API | `Server/src` | 130 routes (`npm run routes --prefix Server` prints them) |
| Database schema | `Server/prisma/schema.prisma` | 37 models, 24 migrations |
| Mobile | `Client/mobile` | **Early prototype.** React Native + Expo. It is not kept in step with the API or covered by tests or CI. |

---

## Roles and the access model

| Role | Who | Can see |
|---|---|---|
| Patient | The person receiving care | Their own visits, care plan, medications, vitals, documents and messages |
| Caregiver / MPOA | Family member linked by the patient's invitation code | Patients they are linked to. Documents and care plan only if the patient allows it in privacy settings. |
| Clinician | Nurse or therapist | Patients an admin has assigned to them |
| Admin | Agency staff | Everything in the agency: users, assignments, visit requests, audit log, settings |

Every patient-scoped route resolves the caller's relationship to the patient in `Server/src/lib/patientAccess.ts`. The result is `SELF`, `CAREGIVER`, `CLINICIAN`, `ADMIN` or `NONE`, and `NONE` is always refused.

**Example:** `GET /api/records/overview?patientId=P`
- Patient P gets their overview.
- P's linked caregiver gets it, minus the care plan and documents if P turned those off.
- P's assigned clinician gets everything, including documents hidden from the patient.
- Any other patient, any unlinked caregiver and any clinician not assigned to P gets `403`.

The full rule set is declared in one place: [`Server/src/__tests__/authz/accessMatrix.ts`](Server/src/__tests__/authz/accessMatrix.ts) lists all 130 routes and which of `anon`, `patient`, `caregiver`, `clinician` and `admin` may call each one. The test suite fails if a route is added to the server without an entry there.

---

## Security model

| Area | What the code does |
|---|---|
| Sessions | JWT (HS256 only) in an `httpOnly` cookie named `auth`. `SameSite=Lax` locally; `Secure` + `SameSite=None` in production. 7 days, or 30 days with "remember me". |
| Secret | The server refuses to start if `JWT_SECRET` is missing or shorter than 32 characters. There is no fallback secret. Signing and verification live in one helper, `Server/src/lib/authToken.ts`. |
| Passwords | bcrypt. At least 10 characters with upper case, lower case and a symbol, enforced on the server for signup and reset. Accounts lock for 15 minutes after 5 failed logins. |
| Rate limits | Per IP and account. Login: 10 failed attempts per 15 min, 100 per IP per 15 min. Signup code send: 5 per 15 min. Code verify: 10 per 15 min. Signup: 20 per hour. Invitation-code lookups: 30 per 15 min. Signup codes lock after 3 wrong tries, reset codes after 5. |
| Password reset | Same response whether or not the email exists. Single-use codes. |
| Self-registration | Clinician and admin signups need an invitation code. The direct `/api/auth/register` endpoint is disabled in production and never creates admins. |
| Uploads | 15 MB limit. Extension, declared MIME type and file signature must all agree. Allowed: PDF, JPEG, PNG, GIF, WebP and plain text. |
| CORS | Explicit allow-list (`CORS_ORIGINS`, comma-separated). `localhost` origins are allowed only outside production. Rejected origins get `403`. |
| Errors | Database and library errors are logged on the server. Clients get a generic message: missing records `404`, oversized bodies `413`, anything unexpected `500 Server error`. |
| Secrets in git | Credentials files are git-ignored, and `Server/.env.example` documents the variables. See [Known limitations](#known-limitations) about history. |

---

## Measured results

Every number below comes from a script in this repository and can be rerun with the command shown. Raw output is in [`Server/perf/results`](Server/perf/results).

### Tests and coverage

| Measure | Value | Command |
|---|---|---|
| Test suites | 26 | `cd Server && npm run test:coverage` |
| Tests | 1,091 (all passing) | same |
| Line coverage (`Server/src`, excluding tests, scripts and seed data) | 70.47% | same |
| Statement / branch / function coverage | 69.79% / 53.32% / 82.26% | same |
| Access matrix: routes × roles checked | 130 routes × 5 roles | `npx jest src/__tests__/authz/accessMatrix.test.ts` |
| Cross-patient (IDOR) cases | 240 | `npx jest src/__tests__/authz/crossPatient.test.ts` |

The tests need a reachable Postgres. They create a throwaway database, migrate it, seed every role and drop it afterwards. Set `TEST_DATABASE_URL` if yours is not `postgresql://postgres:postgres@localhost:5432/postgres`. The coverage figures are from the CI run of commit `0cded5b`.

### Dataset

`npm run seed:scale --prefix Server` (defaults). Counts are read back from the database at the end of the run:

| Rows | Count |
|---|---:|
| Agencies | 1 |
| Clinicians | 100 |
| Patients | 3,000 |
| Caregivers (each linked to 2 patients) | 1,500 |
| Visits (150 days back to 30 days ahead) | 60,000 |
| Messages (in 4,500 conversations) | 30,000 |
| Documents (metadata only) | 10,000 |
| Vital signs | 60,000 |
| Medications | 12,000 |
| Care plans / care plan items | 3,000 / 12,000 |

### Endpoint latency before and after the query fixes

```bash
cd Server
DATABASE_URL=postgresql://... npm run seed:scale
DATABASE_URL=postgresql://... npm run bench -- --iterations=100 --out=perf/results/bench-after.json
```

- "Before" is commit `ed45da0`, run without the indexes added in migration `20261216010000_dashboard_query_indexes`. "After" is commit `1200904`.
- Both ran back to back on the same database: 100 sequential requests per endpoint after 5 warm-up requests, one request in flight at a time.
- The app runs in-process and is called over local HTTP, so the timings are server latency, not browser timings.
- Machine: Intel Core Ultra 7 155H (22 threads), 15 GB RAM, Windows 11, Node 22.20, Postgres 16 in Docker.

Endpoints whose code or queries changed:

| Endpoint | Route | p50 before | p95 before | p50 after | p95 after | SQL queries before → after |
|---|---|---:|---:|---:|---:|---:|
| Admin stats | `/api/admin/stats` | 862.9 ms | 1018.9 ms | 16.7 ms | 20.9 ms | 14 → 23 |
| Admin analytics KPIs | `/api/admin/analytics` | 847.3 ms | 1037.6 ms | 16.8 ms | 20.8 ms | 14 → 23 |
| Clinician schedule (4 weeks, with prep tasks) | `/api/schedule` | 141.9 ms | 196.4 ms | 21.4 ms | 30.9 ms | 108 → 6 |
| Patient schedule (4 weeks, with prep tasks) | `/api/schedule` | 12.2 ms | 16.5 ms | 8.7 ms | 14.2 ms | 6 → 6 |
| Records overview | `/api/records/overview` | 27.5 ms | 49.9 ms | 11.7 ms | 27.1 ms | 17 → 11 |
| Latest vitals | `/api/vitals/latest/:patientId` | 7.4 ms | 13.5 ms | 8.8 ms | 16.1 ms | 23 → 5 |
| Admin daily analytics | `/api/admin/daily-analytics` | 104.9 ms | 137.4 ms | 86.4 ms | 145.9 ms | 3 → 3 |

How to read these:

- **Admin stats and analytics** used to load every visit and message from the last 90 days into memory to count them. They now count in the database. That takes more queries, but each one is small.
- **The schedule** ran one prep-task query per visit.
- **Latest vitals** now uses a fifth of the queries, but its latency did not measurably change at this data size. The difference is within run-to-run noise.
- **Daily analytics** still scans visits by date. Its p50 improved and its p95 did not.

The remaining endpoints were not changed; their numbers are in [`bench-after.json`](Server/perf/results/bench-after.json). Sending a message (`POST /api/simple-messages/send`) was also changed, to stop loading every conversation the sender has, but it is not benchmarked.

### Load test (k6)

```bash
# terminal 1: API against the scale database, with rate limits raised (all virtual users share one IP)
cd Server && npm run build
DATABASE_URL=postgresql://... JWT_SECRET=<32+ chars> RATE_LIMIT_MULTIPLIER=1000 \
  DISABLE_REMINDER_SCHEDULER=true NODE_ENV=production PORT=4100 node dist/index.js

# terminal 2: k6 from Docker
cd Server
docker run --rm -v "$PWD/perf:/perf" -e BASE_URL=http://host.docker.internal:4100 grafana/k6 run /perf/k6/load.js
```

The script is [`Server/perf/k6/load.js`](Server/perf/k6/load.js). Each iteration of a virtual user:

- loads a patient dashboard (visits, active medications, latest vitals), the records overview, a four-week schedule and the message inbox as one of 50 patients;
- loads the worklist as one of 10 clinicians;
- loads admin KPIs on every 10th iteration.

Alongside, a separate scenario signs in 2 new users per second.

The run used 20 virtual users for 60 seconds, with k6 and the API on the same laptop as above:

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

Results are in [`k6-summary.json`](Server/perf/results/k6-summary.json). The clinician worklist calls `GET /api/visits`, which returns a clinician's full visit history: 745 KB for 600 visits at this scale. Under load it is the slowest call, and because Node serializes the response on its single thread, it probably also delays the requests queued behind it. This is listed under known limitations.

---

## A refused request, on purpose

An unlinked caregiver signs in and asks for another patient's vitals and records:

```bash
curl -s -c jar -H 'Content-Type: application/json' \
  -d '{"emailOrUsername":"fx_caregiver_unlinked","password":"Fixture!Pass2026"}' \
  http://localhost:8080/api/auth/login
curl -s -b jar http://localhost:8080/api/vitals/latest/<fx_patient's id>
# {"error":"Forbidden"}   (HTTP 403)
curl -s -b jar "http://localhost:8080/api/records/overview?patientId=<fx_patient's id>"
# {"error":"Forbidden"}   (HTTP 403)
```

`fx_caregiver_unlinked` is seeded by Compose. `fx_patient`'s id can be read with `docker compose exec db psql -U postgres -d pc360 -c "select id from \"User\" where username='fx_patient'"`.

This exact request returned the patient's vitals before the fix in commit `ca1b90f`.

The test that guards it is in [`Server/src/__tests__/authz/crossPatient.test.ts`](Server/src/__tests__/authz/crossPatient.test.ts) (case `latest vitals for patient`). It sends patient A, A's caregiver, A's clinician and an unlinked caregiver after records they have no relationship to. A read must not contain any of the target's ids or name. A write must be refused and leave the row unchanged.

```bash
cd Server && npx jest src/__tests__/authz/crossPatient.test.ts -t "latest vitals"
```

---

## Integrations

| Integration | Used for | Variables | Without keys |
|---|---|---|---|
| Twilio Verify | One-time codes during signup; SMS visit reminders | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SERVICE_SID` | `OTP_DEV_MODE=true` accepts `OTP_DEV_CODE` (outside production only); otherwise code endpoints return `503` |
| SendGrid | Visit reminder emails, invitation emails, password-reset codes | `SENDGRID_API_KEY`, `SENDGRID_FROM_EMAIL` | Emails are skipped and a warning is logged |
| Azure Blob Storage | Storing patient documents; short-lived SAS download links | `AZURE_STORAGE_CONNECTION_STRING`, `AZURE_STORAGE_CONTAINER`, `AZURE_BLOB_SAS_MINUTES` | Upload and download return `503`; listing still works |

All variables are listed in [`Server/.env.example`](Server/.env.example).

---

## Continuous integration

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on every push to `main` and on pull requests:

- **Server:** with a Postgres 16 service, `npm ci`, then `npm run build`, then `npm run test:coverage`. The coverage report is uploaded as an artifact.
- **Web:** `npm ci`, then `npm run typecheck`, `npm run lint` and `npm run build`.

---

## Useful scripts

| Command (in `Server/`) | Purpose |
|---|---|
| `npm run test:coverage` | All Jest suites with coverage (self-contained; needs Postgres) |
| `npm run routes` | Print every API route |
| `npm run seed:fixtures` | One known account per role |
| `npm run seed:scale -- --scale=0.1` | Synthetic dataset; `--reset` replaces an earlier one |
| `npm run bench` | Endpoint p50/p95 and SQL queries per request |
| `PRISMA_LOG_QUERIES=1 npm run dev` | Log every SQL statement (`PRISMA_SLOW_QUERY_MS=50` logs only slow ones) |

---

## Known limitations

- **Old credentials remain in git history.** Removed files and earlier commits still contain:
  - a hosted Postgres connection string (added and blanked in `scripts/set_env.ps1` on 2026-03-03);
  - Ethereal test-mail credentials;
  - a hard-coded test login.

  History was not rewritten. Those credentials should be treated as exposed and rotated.
- **The clinician worklist loads the clinician's entire visit history** (`GET /api/visits` without a date range). That is 745 KB at 600 visits, and it is the slowest call under load. Fixing it needs paging or a date range in the API and the web app.
- **Admin daily analytics still scans visits by date** (p95 about 140 ms at 60,000 visits).
- **The performance numbers come from one laptop**, with k6, the API and Postgres on the same machine. They show relative change and rough capacity, not production capacity. No deployed environment was measured.
- **Rate limits are kept in memory per process.** Running several API instances would need a shared store.
- **Document upload, email and SMS are not exercised end to end without real keys.** The tests cover validation and access checks up to the storage call.
- **Lint passes with 4 warnings** (`react-hooks/exhaustive-deps`) that were already there.
- **`Client/mobile` is an early prototype** and is not built, tested or kept in step with the API.
- **The Docker Compose setup is for local use only.** Its JWT secret is a public placeholder, it runs with `NODE_ENV=development`, and OTP dev codes are on.
