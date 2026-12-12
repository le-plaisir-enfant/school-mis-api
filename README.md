# École Le Plaisir d'Enfant — MIS API

NestJS + TypeORM + PostgreSQL backend for the school MIS. The MIS frontend (`school-mis-frontend`) and the public website (`school-website`) both talk to it.

## Run it

```bash
npm install
cp .env.example .env      # then fill in DB_PASSWORD, JWT_SECRET, SUPER_ADMIN_PASSWORD
npm run start:dev
```

The API listens on http://localhost:4000 under `/api`. It needs a PostgreSQL database named `mis_db` (see `.env`). On first start it creates the tables, the default roles, the first Super Admin, the class levels, subjects and the current academic year.

## Test accounts

**For local development and staging only. Never enable these on the production server.**

Sign in on the MIS login page with either the email or the username.

### Super Admin

Created on first start from `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD` in `.env`.

| Role | Email | Username | Password |
| --- | --- | --- | --- |
| Super Admin | `superadmin@leplaisir.local` | `superadmin` | `Lpe-CYRWMJJp7` |

The password above is the one used on the current development machine. A new installation gets whatever you put in its own `.env`.

### One account per role

Created on start when `SEED_TEST_USERS=true` is set in `.env`. They all share one password: **`Test@12345`**

| Role | Email | Username |
| --- | --- | --- |
| Admin | `admin@leplaisir.local` | `admin` |
| School Director | `director@leplaisir.local` | `director` |
| Head Teacher | `headteacher@leplaisir.local` | `headteacher` |
| Academic Administrator (whole school) | `academic.admin@leplaisir.local` | `academic.admin` |
| Academic Administrator (Lower Primary) | `lower.admin@leplaisir.local` | `lower.admin` |
| Academic Administrator (Upper Primary) | `upper.admin@leplaisir.local` | `upper.admin` |
| Teacher | `teacher@leplaisir.local` | `teacher` |
| Accountant | `accountant@leplaisir.local` | `accountant` |
| Secretary | `secretary@leplaisir.local` | `secretary` |
| Other Staff | `staff@leplaisir.local` | `staff` |

Notes:

- Existing accounts are never overwritten. If you change a test account's password in the MIS, it keeps the new one.
- Five wrong passwords lock an account for 15 minutes. Wait, or reset the password, to get back in.
- The `@leplaisir.local` addresses are not real mailboxes. Without SMTP settings, emails (invitations, reset codes) are printed in the server log instead of being sent.
- Marks and report cards go through these hands: `teacher` enters the mid-term test and the exam and submits them → `lower.admin` or `upper.admin` verifies them (`academic.admin` for nursery and baby care) → `academic.admin` generates the report cards and submits them → `headteacher` approves → `academic.admin` sends the cards to the parents.
- Only the Super Admin manages the public website (Website/CMS). Only the Super Admin and `admin` assign teachers to classes and subjects.
- Messages to parents with the report card link are not really sent yet: they are saved under Parent Messages with the status `SIMULATED` until an SMS/WhatsApp service is connected (see `send` in `src/academics/marks.controllers.ts`).
- To remove the test accounts, set `SEED_TEST_USERS=false` and delete them from **Users** in the MIS.

## Test data

**For local development and staging only.** With the backend running and `SEED_TEST_USERS=true`:

```bash
npm run seed:test
```

It fills every part of the MIS through the API, signed in as the test accounts:

- 12 teachers (`teacher`, `teacher2` … `teacher12`, password `Test@12345`), one class teacher per class who teaches every lesson of the class's report booklet, and a full timetable. `teacher` has P4 A.
- 8 pupils per class with their parents, 8 website applications (approved, follow up, rejected, new).
- Term fees charged to every pupil, payments (paid, instalments, partly paid, unpaid, one voided), expenses and budgets.
- Mid-term and exam marks for the current term in every state, and report cards: Baby Care, Nursery 1, Nursery 3 and P2 approved; P4 approved and sent to the parents; P1 waiting for the Head Teacher; P5 ready to generate; P3 and P6 still with marks to verify; Nursery 2 in draft. Attendance for pupils and teachers.
- Staff files, notices, tasks, calendar events, messages to parents and documents. Website items (drafts) are added only when the Super Admin's sign-in is given: `SUPER_ADMIN_LOGIN=email:password npm run seed:test`.

It does nothing when 20 or more students already exist (`npm run seed:test -- --force` adds another set). `npm run seed:test -- --marks` only adds teacher assignments, marks and report cards for the pupils already there. To start again from nothing, empty the database and restart the backend.

## Report cards

The lessons and maximum marks of each class come from the school's report booklets 2026-2027, written down in `src/academics/report-templates.ts` (Crèche, Nursery 1-2, Nursery 3, P1, P2-P3, P4-P6). Each level points at its booklet under **Academics → Levels**. A term has two assessments, the mid-term test and the exam; nursery lessons and the "other subjects" are marked once a term. The annual figures on a card are the sum of the terms.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `PORT` | API port (default 4000) |
| `FRONTEND_URL` | Address of the MIS frontend, allowed by CORS |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | PostgreSQL connection |
| `DB_SYNC` | `true` lets TypeORM create and update tables on start |
| `JWT_SECRET` | Signs the session cookie; use a long random value |
| `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_PASSWORD` | First account, created only when there are no users |
| `SEED_TEST_USERS` | `true` creates the test accounts above |
| `SMTP_*` | Optional email sending |

## Scripts

```bash
npm run start:dev    # watch mode
npm run build        # compile to dist/
npm run start:prod   # run the compiled build
npm run seed:test    # load test data (see above)
npm test             # unit tests
```
