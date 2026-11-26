# YPGym

YPGym is a gym-management system for a chain of gyms. Members buy and renew memberships, check in with a rotating QR code, book classes and log workouts. Staff run the front desk, managers run their branch, and the owner sees the whole chain.

The system has four clients that share one backend:

| Client | Folder | Who uses it |
|---|---|---|
| Web app (React, installable as a PWA) | `frontend/` | Members, staff, personal trainers, managers, owner |
| Member mobile app (Expo / React Native) | `mobile/` | Members only |
| Entrance scanner app (Expo / React Native) | `scanner-mobile/` | A phone mounted at the gym door, signed in as a device |
| IoT scanner simulator (Python) | `iot-simulator/` | Development and demos, in place of real door hardware |

All of them talk to one FastAPI backend (`backend/`) that stores data in PostgreSQL, uses Redis for short-lived state, and runs background jobs with Celery.

> Quick links: [RUN_GUIDE.md](RUN_GUIDE.md) (full Windows setup, phone/emulator setup, every demo login) · [docs/HANDOFF.md](docs/HANDOFF.md) (latest development state) · Swagger at `http://localhost:8001/docs` once running.

---

## Contents

1. [What the app does](#what-the-app-does)
2. [Roles and what each can do](#roles-and-what-each-can-do)
3. [Multi-gym model](#multi-gym-model)
4. [Architecture](#architecture)
5. [Tech stack](#tech-stack)
6. [Repository layout](#repository-layout)
7. [Getting started](#getting-started)
8. [Demo accounts](#demo-accounts)
9. [Ports and URLs](#ports-and-urls)
10. [Testing and verification](#testing-and-verification)
11. [Web routes](#web-routes)
12. [Background jobs](#background-jobs)
13. [Payments](#payments)
14. [Email in development](#email-in-development)
15. [Documentation map](#documentation-map)
16. [Project history](#project-history)
17. [Known limitations](#known-limitations)

---

## What the app does

### Accounts and sign-in
- Register with email and password. A verification email carries a short code you can type on a phone; the link in the email is optional.
- Sign in with Google or Facebook, and link a social login to an existing account.
- Password reset by one-time, hashed email token. Signed JWT access tokens with expiry.
- New members fill in a short onboarding questionnaire. YPGym suggests a gym and quiet hours from the answers, and the owner sees the answers in aggregate.

### Memberships
- Six membership plans across three tiers (Normal, Advance, VIP), priced in VND.
- Choose a home gym when buying. The membership is tied to that gym only after the payment is verified.
- Full lifecycle: pending verification → active → expiring soon → expired, plus frozen, cancelled and revoked. Rules live in a central state machine (`backend/app/services/state_transitions.py`).
- Members request a freeze or cancellation; managers approve or reject.
- Expired members are asked to renew or move to another gym.
- **Attendance renewal benefit:** a member who visited on 80% or more of the days in the previous month gets 10% off the next renewal. The better of this and the plan discount applies; they do not stack.

### Attendance and occupancy
- Each member has a rotating, signed QR code. A new code supersedes the old one, and replayed or expired codes are refused.
- The door scanner (scanner app or simulator) authenticates with a per-device ID and API key, and only scans for its own gym.
- Live occupancy per gym, labelled Low / Moderate / Busy / Very Crowded.
- Sessions that are never checked out are closed automatically after a timeout. Staff can close a session by hand with a reason, which is audited.
- Realtime updates over an authenticated WebSocket (Redis Pub/Sub), so dashboards refresh when someone checks in.
- Traffic analytics: busiest and quietest two-hour windows and a weekday heatmap from the previous month.

### Classes and bookings
- Admins schedule classes per gym with a trainer, capacity and an optional price.
- Members book, cancel and join waitlists. Capacity changes lock the class row in PostgreSQL, so two people cannot take the last seat.
- When a seat frees up, the earliest eligible person on the waitlist is promoted and notified.
- Paid classes can be bought on their own, without a membership. Cancelling a paid booking goes to a manual refund review.
- Classes complete automatically after their end time, or when the assigned trainer confirms them.

### YPTrain (workout tracking)
- Shared exercise catalogue with muscle tags, managed by managers and admins.
- Members log workouts linked to their gym visits, see history and comparisons, and a weekly muscle-exposure map.
- A weekly summary is calculated by fixed rules. It is labelled "Rule-based summary · not AI".

### Billing
- payOS VietQR checkout for memberships and paid classes. Only the signed payOS webhook confirms a payment; the browser return page just waits for it.
- Immutable invoices as PDFs, with an in-page viewer and download.
- Staff can register a walk-in member at the desk and take payment by payOS QR or cash.
- Admin billing view with revenue, pending payments and refund exceptions.

### Staff and workforce
- Managers and the owner create staff and PT accounts. A one-time temporary password must be changed at first sign-in.
- Staff and PTs clock in and out. Staff cannot use the attendance desk until they are clocked in at their own gym.
- Shift reports with filters by name, role, status and date.

### Communication and administration
- In-app and email notifications with member preferences, including membership expiry reminders (7, 3 and 1 day) and class reminders.
- Broadcasts to the whole chain (owner) or one gym (manager).
- Member CRM with detail pages, manual enrollment, revocation, deletion and audited CSV export.
- Audit log for sensitive actions, written in the same transaction as the change.
- Operational settings (for example the attendance timeout) stored in PostgreSQL, validated, cached and invalidated on change.
- Email delivery log for managers and the owner.

### Security
- Role checks and gym-scope checks are enforced on the backend for every protected endpoint; the web app only hides controls.
- Redis rate limits on login, password-reset requests and scanner calls. They fail closed if Redis is unavailable.
- Security headers, production configuration safeguards, and no tokens, passwords or QR material in logs.

---

## Roles and what each can do

In code there are five roles: `member`, `staff`, `pt`, `manager`, `admin`. The business calls the `admin` role the **owner**.

| Role | Gym scope | Main access |
|---|---|---|
| Member | Their membership's home gym | Dashboard, QR, attendance, classes and bookings, YPTrain, billing, notifications, profile, freeze/cancel requests |
| Staff | One assigned gym | Staff workspace, attendance desk (after clock-in), manual session closure, walk-in registration, time clock |
| Personal trainer | One assigned gym | PT dashboard with own profile and classes, class completion, time clock |
| Manager | One assigned gym | Attendance and analytics, approvals, broadcasts, members, trainer profiles, exercises, staff accounts and shifts, email deliveries, audit, settings |
| Admin (owner) | All gyms | Everything a manager can do, plus billing, class scheduling, CSV export, revocation and branches |

The full endpoint and route matrix is in [docs/policies/roles.md](docs/policies/roles.md).

---

## Multi-gym model

YPGym runs several branches. The seed creates two: **District 1** (`district-1`) and **District 11** (`district-11`).

- Managers, staff and PTs have exactly one active gym assignment (`workforce_gym_assignments`).
- Members belong to the gym on their membership (`user_memberships.home_gym_id`).
- Attendance, occupancy, classes, payments, broadcasts and analytics are all scoped to a gym.
- The backend decides the gym through `GymScopeService`. Asking for another gym's data returns `403`; an unknown gym returns `404`.
- The owner can switch gyms on the Attendance and Branches pages, and edit branches at `/admin/branches`.

See [docs/architecture/multigym-flows.md](docs/architecture/multigym-flows.md) and [docs/api/gym-scoped-services.md](docs/api/gym-scoped-services.md).

---

## Architecture

```text
Web app, member app -----------------------> FastAPI  /api/v1
Scanner app, IoT simulator -- device key --> Attendance API

FastAPI endpoint -> service -> repository -> SQLAlchemy model -> PostgreSQL
                       |--------------------------------------> Redis

Redis Pub/Sub -> attendance WebSocket -> clients refetch over REST
Celery beat -> Celery worker -> PostgreSQL + Redis + email
Billing service -> invoice PDF files
payOS webhook -> payment settlement -> membership or class entitlement
```

**Layering.** Endpoints parse requests and check roles. Services hold business rules, state transitions, audit records and transactions. Repositories hold queries, locks and pagination.

**Where the truth lives.**
- PostgreSQL is the source of truth for everything durable, including attendance.
- Redis holds things that can be rebuilt: QR token state, a 30-second occupancy snapshot, a 5-minute configuration cache, a 60-second analytics cache, rate-limit counters, Celery messages and realtime events.
- Occupancy in Redis is reconciled from PostgreSQL after every check-in, check-out, timeout or manual close.

More detail: [docs/architecture/system-architecture.md](docs/architecture/system-architecture.md), [docs/architecture/state-transitions.md](docs/architecture/state-transitions.md), [docs/architecture/oop-and-design-patterns.md](docs/architecture/oop-and-design-patterns.md), and the database diagram in [docs/database/erd.md](docs/database/erd.md).

---

## Tech stack

| Area | Technology |
|---|---|
| Web frontend | React 19, Vite, TypeScript, Tailwind CSS, TanStack Query and Table, React Hook Form, Zod, PWA service worker |
| Mobile apps | Expo SDK 58, React Native, TypeScript, SecureStore |
| Backend | FastAPI, async SQLAlchemy, Pydantic, Alembic |
| Database | PostgreSQL 16 |
| Cache and messaging | Redis |
| Background jobs | Celery worker and Celery beat |
| Payments | payOS (VietQR) |
| Sign-in | Email and password, Google and Facebook OAuth |
| Local runtime | Docker Compose |
| Production web | Static build served by Nginx (see [docs/runbooks/frontend-production.md](docs/runbooks/frontend-production.md)) |

---

## Repository layout

```text
backend/
  app/
    api/v1/endpoints/   HTTP endpoints (auth, memberships, attendance, classes, billing, payments, staff, gyms, training, admin, ...)
    services/           Business rules, state transitions, payments, analytics, realtime
    repositories/       Database queries
    models/             SQLAlchemy models
    schemas/            Pydantic request and response models
    core/               Settings, dependencies, errors, rate limits, security headers
    workers/            Celery app and scheduled tasks
    db/seed.py          Repeatable development seed
    cli/                Scanner device provisioning commands
    tests/              Pytest suite (unit and real PostgreSQL/Redis integration)
  alembic/versions/     Database migrations
  scripts/              Helper scripts such as the occupancy simulator
frontend/
  src/app/              Router, routes, navigation, providers
  src/features/         Screens by feature (auth, member, memberships, attendance, classes, training, billing, staff, operations, admin, onboarding)
  src/components/       Shared UI components
  src/hooks/, lib/, types/   Shared hooks, API client, types
mobile/                 Expo member app
scanner-mobile/         Expo entrance scanner app
iot-simulator/          Python scanner simulator
scripts/                start-ypgym.ps1, start-mobile.ps1, release packager
docs/                   API, architecture, database, design, policies, release and runbook docs
YPGym vault/            Obsidian notes: requirements, decisions, package specs, daily log
specs/                  Spec files for the multi-gym packages
compose.test.yml        Isolated integration test stack
compose.demo.yml        Isolated examiner demo stack
docker-compose.yml      Normal development stack
```

---

## Getting started

You need Docker Desktop. Node.js and npm are needed only for host builds and the Expo apps. Backend commands run inside Docker, so you do not need Python on the host.

### One-command start (Windows)

After the one-time setup in [RUN_GUIDE.md](RUN_GUIDE.md):

```powershell
.\scripts\start-ypgym.ps1
```

This builds the images, starts the stack, applies migrations, seeds data if the multi-gym demo accounts are missing, checks the public API tunnel and opens the two Expo terminals. Use `-NoBuild` for a quick restart and `-Seed` to run the seed on demand. It never resets stored data.

### Manual start

```powershell
Copy-Item backend/.env.example backend/.env
Copy-Item frontend/.env.example frontend/.env
docker compose --env-file backend/.env --profile app up -d --build
docker compose --env-file backend/.env exec -T backend-api alembic upgrade head
docker compose --env-file backend/.env exec -T backend-api python -m app.db.seed
```

`--env-file backend/.env` makes Compose load the SMTP, OAuth and payOS settings. Without it those integrations stay off.

The seed is repeatable. It keeps existing passwords and history and never deletes data.

### Mobile apps

See [mobile/README.md](mobile/README.md) and section 5 of [RUN_GUIDE.md](RUN_GUIDE.md) for the member app, and [docs/runbooks/scanner-mobile.md](docs/runbooks/scanner-mobile.md) for the scanner app. The scanner needs its own provisioned device key; never put that key in an Expo environment variable.

### Simulating a busy gym

```powershell
docker compose --env-file backend/.env exec -T backend-api python -m scripts.simulate_occupancy --gym district-1 --level busy
docker compose --env-file backend/.env exec -T backend-api python -m scripts.simulate_occupancy --clear
```

Levels are `low`, `medium`, `busy` and `high`. You can also pass `--percent` or `--count`. Run `--clear` before demos and screenshots.

### Scanner simulator

```powershell
cd iot-simulator
python -m app.main --help
```

The scanner contract is in [docs/api/iot-scanner.md](docs/api/iot-scanner.md).

---

## Demo accounts

These are local development accounts only. The password for all of them is `YPGymDemo123!` unless you changed it.

| Role | Email | Gym |
|---|---|---|
| Owner (admin) | `owner@ypgym.dev` | All |
| Admin | `admin@ypgym.dev` | All |
| Manager | `managerdist1@ypgym.dev` / `managerdist11@ypgym.dev` | District 1 / District 11 |
| Manager | `manager@ypgym.dev` | District 1 |
| Staff | `staffdist1@ypgym.dev` / `staffdist11@ypgym.dev` | District 1 / District 11 |
| Staff | `staff@ypgym.dev` | District 1 |
| Personal trainer | `pt@ypgym.dev` | District 1 |
| Member | `memberdist1@ypgym.dev` / `memberdist11@ypgym.dev` | District 1 / District 11 |
| Member | `member@ypgym.dev` | District 1 |

The mobile member app accepts member accounts only. Extra members in specific states (frozen, expired, revoked, cancelled, no membership, on a waitlist) are listed in [RUN_GUIDE.md](RUN_GUIDE.md).

---

## Ports and URLs

| Service | Address |
|---|---|
| Web app | http://localhost:5174 |
| API | http://localhost:8001/api/v1 |
| Swagger | http://localhost:8001/docs |
| Health | http://localhost:8001/api/v1/health |
| Database and cache health | http://localhost:8001/api/v1/health/dependencies |
| PostgreSQL | `127.0.0.1:5433` |
| Redis | `127.0.0.1:6380` |
| Member Expo dev server | port `8081` |
| Scanner Expo dev server | port `8082` |
| Demo stack (`compose.demo.yml`) | web `55174`, API `58001` |

---

## Testing and verification

### Backend

```powershell
docker compose config
docker compose exec -T backend-api alembic current
docker compose exec -T backend-api alembic check
docker compose exec -T backend-api pytest -q
```

The normal `pytest` run skips the real-storage integration tests. Run them in their own isolated stack (dedicated PostgreSQL and Redis, no host ports, temporary storage):

```powershell
docker compose -p ypgym-tests -f compose.test.yml up --build --abort-on-container-exit --exit-code-from test-runner --attach test-runner
```

Never combine `compose.test.yml` with the normal Compose file. The integration fixtures refuse to run against any other database.

### Web

```powershell
cd frontend
npm run test
npm run lint
npm run build
```

`npm run build` runs TypeScript compilation and then the Vite production build. `npm run format` runs Prettier.

### Mobile apps

From `mobile/` or `scanner-mobile/`:

```powershell
npm run test
npm run lint
```

### Release packaging

```powershell
python -m unittest discover -s scripts -p 'test_*.py' -v
python scripts/package_release.py --output C:\path\outside\repo\ypgym-release.zip
```

The ZIP includes tracked files and reviewed untracked files, so check `git status` first. See [docs/release/archive-inventory.md](docs/release/archive-inventory.md).

---

## Web routes

Route constants live in `frontend/src/app/routes.ts`.

**Public:** `/`, `/register`, `/login`, `/forgot-password`, `/reset-password`, `/verify-email`, `/memberships`, `/memberships/buy/:planId`, `/policies/membership`, `/oauth/callback`, `/auth/link-account`, `/change-password`.

**Member:** `/app/dashboard`, `/app/onboarding`, `/app/profile`, `/app/security`, `/app/qr`, `/app/attendance`, `/app/classes`, `/app/bookings`, `/app/train`, `/app/train/:id`, `/app/billing`, `/app/payments/result`, `/app/membership-requests`, `/app/notifications`, `/app/notifications/preferences`. payOS returns to `/payment/payos/success` and `/payment/payos/cancel`.

**Operations (`/admin`):** `attendance`, `approvals`, `broadcasts`, `members`, `members/:id`, `staff`, `pt-assignments`, `exercises`, `audit`, `settings`, `billing`, `classes`, `branches`, `email-deliveries`. Which ones appear depends on the role.

**Workforce:** `/staff/time-clock` for staff and PTs, `/pt/dashboard` for PTs.

Screen-by-screen detail: [docs/design/route-screen-map.md](docs/design/route-screen-map.md) and [docs/design/multigym-routes.md](docs/design/multigym-routes.md).

---

## Background jobs

Celery beat schedules these tasks (`backend/app/workers/celery_app.py`):

| Task | When | What it does |
|---|---|---|
| `synchronize_memberships` | Hourly | Moves memberships between active, expiring soon and expired |
| `send_expiry_reminders` | Daily 08:00 | Sends 7, 3 and 1-day expiry reminders |
| `close_timed_out_attendance` | Every 5 minutes | Closes sessions past the attendance timeout (180 minutes by default) |
| `send_class_reminders` | Every minute | Reminds members of upcoming classes |
| `complete_finished_classes` | Every minute | Marks classes completed after their end time |
| `expire_payos_payments` | Every minute | Expires unpaid payOS links and releases held class seats |
| `send_welcome_emails`, `send_membership_emails`, `send_oauth_link_emails` | Every 30–60 seconds | Sends queued emails |

---

## Payments

payOS is the payment provider for memberships and paid classes. The old VNPay integration has been removed; historical VNPay rows stay in the database for audit.

- The backend creates the payOS link with credentials that never reach the client.
- Only the signed webhook settles a payment. Repeated webhooks are idempotent.
- A payment that arrives late is marked `paid_review` instead of creating a second entitlement.
- payOS has no sandbox. Automated tests mock it. Any real low-value test needs the owner's approval, and the webhook URL must be public HTTPS.
- Refunds are handled by hand: the admin completes the refund with the provider, then marks it resolved in `/admin/billing` with a reason.

Details: [docs/api/payos-payments.md](docs/api/payos-payments.md), [docs/api/paid-class-bookings.md](docs/api/paid-class-bookings.md), [docs/api/staff-in-person-registration.md](docs/api/staff-in-person-registration.md).

---

## Email in development

With no SMTP configured, registration, verification and password-reset emails are written to `backend/storage/mail/new/` (a local Maildir, ignored by Git). Open the newest file to get the code or link. `DEVELOPMENT_MAIL_DIR` moves this folder.

To send real email, set the SMTP values in `backend/.env` and register with a mailbox you control. Addresses at `example.com` bounce. See [docs/api/email-delivery.md](docs/api/email-delivery.md).

---

## Documentation map

| Topic | Where |
|---|---|
| Run guide (Windows, phones, emulator, all logins) | [RUN_GUIDE.md](RUN_GUIDE.md) |
| Scanner run guide | [scanner_runguide.md](scanner_runguide.md) |
| Current state and history of changes | [docs/HANDOFF.md](docs/HANDOFF.md) |
| Architecture | [docs/architecture/](docs/architecture/) |
| Database and migrations | [docs/database/erd.md](docs/database/erd.md), [docs/database/multigym-migrations.md](docs/database/multigym-migrations.md) |
| API contracts by feature | [docs/api/](docs/api/) |
| Roles, business rules, security | [docs/policies/](docs/policies/) |
| Screens and routes | [docs/design/route-screen-map.md](docs/design/route-screen-map.md) |
| Diagrams (draw.io and Mermaid) | [docs/diagrams/README.md](docs/diagrams/README.md) |
| Demo script | [docs/demo/demo-script.md](docs/demo/demo-script.md) |
| Release reports, UAT, traceability | [docs/release/](docs/release/) |
| Production web, PWA, scanner, OAuth | [docs/runbooks/](docs/runbooks/), [docs/oauth-production-checklist.md](docs/oauth-production-checklist.md) |
| Decisions, package specs, daily notes | `YPGym vault/` (start at `00 Home/Home.md`) |

---

## Project history

| Phase | What was added |
|---|---|
| Days 1–38 | Foundation: auth, memberships, billing, attendance with rotating QR, occupancy, CRM, notifications, audit, settings, IoT simulator |
| Days 39–42 | Trainer profiles, class scheduling, bookings and waitlists, member dashboard |
| Days 43–60 | Expo member app, manager analytics, security hardening, release gates (`v0.60.0`) |
| After Day 60 | YPTrain workout tracking (replacing the cancelled YPFood idea), social sign-in, paid classes, attendance renewal benefit, staff accounts and time clock, PWA, production web image, class completion, dedicated scanner app, realtime attendance, payOS replacing VNPay |
| Packages 1–4 | Multi-gym foundation: gym-scoped attendance, realtime, traffic analytics, memberships, payments, classes and broadcasts |
| Packages 5–10 | Member dashboard, gym-scoped management workspaces, form fixes, documentation, gym-aware scanner, gym choice in the member app |
| Packages 11–16 | Email verification codes, onboarding questionnaire, expired-member renew or change-gym, dashboard tweaks, invoice viewer, staff workspace with walk-in registration |
| Package 17 | Dashboard changes from lecturer feedback (in progress) |

Package notes are in `YPGym vault/03 Specs/`. The YPTrain checkpoint is [docs/release/yptrain-release-checkpoint.md](docs/release/yptrain-release-checkpoint.md).

---

## Known limitations

- payOS refunds are manual. There is no automatic refund call.
- Google and Facebook sign-in for production needs the owner to publish the apps and register callbacks ([checklist](docs/oauth-production-checklist.md)).
- The weekly training summary is rule-based. No AI provider is connected.
- Physical two-phone acceptance for the scanner app, and iOS testing, are still owner-run checks.
- Door hardware firmware and advanced PT features (programs, payroll) are out of scope.
- Workforce sign-ins use the `STAFF_ACCOUNT_EMAIL_DOMAIN` namespace, which is not a real mailbox domain.
