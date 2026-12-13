# Data corrections (dashboard audit, package C): runbook

**Status: APPLIED to production on 14 Dec 2026 (owner approved "Approve, backup first" in the session), after a whole-database backup and the row-level backups. Dry-runs matched the expected numbers below exactly; the results are in "What happened on 14 Dec" at the end. Do not run `apply` again** (a new dry-run shows 0 / 0 / 0). The text below is kept as the record of how it was done and how to roll it back.

(Roadmap items 1.11 and 1.12, both marked 🔒: they write to existing rows.)

| Item | What it does to production | Rows |
|---|---|---|
| **1.11** `scanner-backfill.ts` | (A) runs the current scanner rule (`lib/email/botDetect.ts`, the same function the write path uses) over every stored Campaign / Quick Send open and sets `automated = true` (+ the reason) on machine opens it recognises. Only ever flags; never un-flags; re-running finds nothing. (B) sets the new flag `RecruiterBlast.opensEstimated = true` on every Recruiter send with a message whose first open was recorded before 4 Dec 2026 10:09:28 UTC (15:39 IST), when per-hit records began. The stored Recruiter counters are **not** rewritten (the pages re-derive the number, `lib/recruiterSend/opens.ts`). | about 2,520 events + 57 sends |
| **1.12** `restore-signed.ts` | Sets the one signing request that was flipped SIGNED → EXPIRED by an old link visit (ADM-04) back to SIGNED (`status`, `updatedAt` only). Signature, signed PDF, signedAt and audit event were never lost. | 1 |

Both also write one `AuditLog` row per organisation/kind (`DATA_CORRECTION_*`), so Admin → Audit shows what was done and when (`--no-audit` skips them). Nothing else is touched.

## How it is made safe

- **dry-run** (default thinking: always start here) opens the database `READ ONLY`, one snapshot. The database itself refuses a write. It prints counts and before/after.
- **backup** writes full rows (checksummed, one `.ndjson.gz` per table) of exactly the rows `apply` will change, from the same snapshot as the plan. `pg_dump` is not installed on this machine, so this is the row-level equivalent; `full-backup.mjs` adds a whole-database backup (same format as the nightly one).
- **apply** is ONE transaction. It re-plans inside the transaction, refuses if the data no longer matches the backup (plan hash), locks exactly the rows it will change, checks the row count of every write (`UPDATE` must touch exactly the planned number, else everything is rolled back), then re-reads and checks the result. It needs `--confirm=<database name>` (typed by you, so you know where it writes) and the backup folder. `--expect-events` / `--expect-blasts` / `--expect-rows` pin it to the counts you approved at the dry-run.
- **rollback** is ONE transaction too: puts back only the columns apply changed, only on rows still in the state apply left them in (if someone changed one since, it stops; `--force` overrides), and deletes the audit/history rows apply added.
- Idempotent: after a successful apply, a new dry-run shows 0 / 0 / 0, and a new backup + apply says "Nothing to do". A second apply on the same backup is refused.
- Nothing prints a password or an email address. The backup folder **does** contain full rows (emails; the signature image and signed PDF for 1.12): keep it on this laptop, never in git or the cloud.
- The database comes only from `--db-json=` (the laptop's `db.json`, host 127.0.0.1 port 5433) or `DC_DATABASE_URL`. The scripts never use `DATABASE_URL` from `.env` (Prisma loads that file by itself; the scripts always override it).

## Expected numbers on production (read-only measurements, 14 Dec 2026 about 03:00 IST)

If the dry-run shows other numbers, stop and look: data may have moved (new opens arrive) or the rule changed. Small drift in 1.11 A is normal until the apply; the plan hash and `--expect-*` flags make apply refuse a drift.

**1.11 A, Campaign / Quick Send opens** (`EmailTrackingEvent`)

| | expected |
|---|---|
| events looked at (OPEN + CLICK) | 5,200 (OPEN 4,940, CLICK 260) |
| already flagged as machine (kept) | 442 (rule agrees with all of them) |
| **would be flagged now** (OPEN only) | **2,520** = 1,202 "opened within a minute of sending" + 1,121 Apple Mail Privacy Protection + 197 Microsoft Defender scanner |
| CLICK events the rule would flag (not touched; `--include-clicks`) | 6 |
| events counted as people | 4,498 → **1,978** |
| distinct sends opened by a person | 2,809 → **1,242** |
| distinct recipients who opened | 2,270 → **1,050** |
| by month (UTC) | Sep 6 → 2; Oct 1,656 → 634; Nov 2,009 → 782; Dec 827 → 560 |

**1.11 B, Recruiter sends** (`RecruiterBlast.opensEstimated`)

| | expected |
|---|---|
| column `opensEstimated` | MISSING until migration `20261214100000_recruiter_opens_estimated` is deployed (dry-run still works) |
| first hit kept whole in `RecruiterBlastOpenEvent` | 2026-12-04 10:09:28.448 (UTC), equals the cut-off (no WARNING line) |
| sends / with messages / with any counted open | 87 / 76 / 71 |
| **would be marked estimated** | **57** = 37 with only pre-cut-off opens + 20 that also have exact opens after it |
| left alone (all opens recorded exactly) | 14 |
| messages with a pre-cut-off first open (counters stay as they are) | 42,050, stored counter 56,796 |

**1.12, signed request** (`SigningRequest`)

| | expected |
|---|---|
| candidates (EXPIRED but signedAt set) | 1, RESTORABLE (id starts `cmuf90eh`; signed 2026-09-24 08:10:37, last modified 2026-10-05 12:43:33 UTC) |
| group / batch | group COMPLETED 3/3, members after = SIGNED ×3; batch counter 3 = signed rows after 3: consistent |
| SIGNED rows | 10 → **11**; EXPIRED rows 3 → 2 |
| SIGNING_REQUEST_SIGNED audit events | 11 (unchanged) → signed rows = audit events: **YES** (11 = 11) |
| **Data row** | **none linked** (the request's field values carry no `__recordId`), so there is nothing to re-sync. The roadmap said "re-sync its Data row": this particular request was not sent from a Data sheet. The re-sync code exists, is rehearsed, and only runs for a linked request. |

## Runbook (from `C:\Users\abhis\code\mailflow`, after the branch is merged)

Every command below reads or writes only through the guards above. `<db>` is the database name printed by the dry-run (`127.0.0.1:5433/<db>`). Each step is stop-on-surprise: a message starting `STOPPED:` means nothing was written.

**0. Decide and prepare (owner)**

Approve running 1.11 and 1.12 on production after a backup. Pick a quiet minute (a running Recruiter send only holds a row lock for milliseconds; a lock wait over 10 s aborts safely).

```powershell
cd C:\Users\abhis\code\mailflow
```

**1. Deploy the additive migration (needed only for 1.11 B)**

`20261214100000_recruiter_opens_estimated` adds one column with a constant default (no rewrite; pre-approved class). Per the failover spec (D8) apply it on the standby (Oracle) first, then on the laptop (logical replication carries no DDL: a follower that lacks a column stalls on the first changed row of that table). Until it is there `dry-run` works and `backup` / `apply` refuse with "opensEstimated is missing". (1.12 does not need it.)

Done with `apply-column-migration.cjs` (needs only `pg`; `NODE_PATH=<mailflow>\laptop-server\node_modules`): adds the column in one transaction (`lock_timeout` 5 s) and writes the `_prisma_migrations` row the way `prisma migrate deploy` would, so a later deploy from the merged branch finds it applied and does nothing. `--dry-run` only reads; a live run needs `--confirm=<db name>`; re-running says "Nothing to do". `--line-endings=crlf` on the laptop (Windows checkout, the checksum Prisma computes there) and `lf` on Oracle. `_prisma_migrations` is not replicated, so each server gets its own record.

**2. Dry-run both and compare with the expected numbers (writes nothing)**

```powershell
npx tsx scripts/data-corrections/run.ts 1.11 dry-run --db-json=C:\Users\abhis\mailflow-data\db.json
```

```powershell
npx tsx scripts/data-corrections/run.ts 1.12 dry-run --db-json=C:\Users\abhis\mailflow-data\db.json
```

If 1.12 unexpectedly lists a Data row, add `--app-url=<NEXTAUTH_URL from app.env>` to every 1.12 command.

**3. Backup**

Whole database (about 45 MB, a minute; skip if tonight's nightly backup under `C:\Users\abhis\mailflow-data\backups\<date>` is today's):

```powershell
node scripts/data-corrections/full-backup.mjs --db-json=C:\Users\abhis\mailflow-data\db.json --out=C:\Users\abhis\mailflow-data\backups\pre-data-corrections-2026-12-XX
```

The rows each correction will change (replace `2026-12-XX` with today's date; each folder must not exist yet):

```powershell
npx tsx scripts/data-corrections/run.ts 1.11 backup --db-json=C:\Users\abhis\mailflow-data\db.json --out=C:\Users\abhis\mailflow-data\backups\data-corrections\2026-12-XX-1.11
```

```powershell
npx tsx scripts/data-corrections/run.ts 1.12 backup --db-json=C:\Users\abhis\mailflow-data\db.json --out=C:\Users\abhis\mailflow-data\backups\data-corrections\2026-12-XX-1.12
```

**4. Apply** (1.12 first, it is one row; then 1.11). Use the counts the dry-run printed:

```powershell
npx tsx scripts/data-corrections/run.ts 1.12 apply --db-json=C:\Users\abhis\mailflow-data\db.json --backup=C:\Users\abhis\mailflow-data\backups\data-corrections\2026-12-XX-1.12 --confirm=<db> --expect-rows=1
```

```powershell
npx tsx scripts/data-corrections/run.ts 1.11 apply --db-json=C:\Users\abhis\mailflow-data\db.json --backup=C:\Users\abhis\mailflow-data\backups\data-corrections\2026-12-XX-1.11 --confirm=<db> --expect-events=2520 --expect-blasts=57
```

**5. Verify (read only)**

The audit's own query for ADM-04: first result must be empty, then `signed_rows` 11, `signed_audit_events` 11.

```powershell
node docs\dashboard-audit\tools\ro.cjs -f docs\dashboard-audit\queries\P0-ADM-04-signed-then-expired.sql
```

Events: people-opens 1,978 and nothing left to flag; sends marked 57.

```powershell
node docs\dashboard-audit\tools\ro.cjs "SELECT (SELECT count(*) FROM \"EmailTrackingEvent\" WHERE type = 'OPEN' AND NOT automated)::int AS people_opens, (SELECT count(*) FROM \"RecruiterBlast\" WHERE \"opensEstimated\")::int AS sends_estimated"
```

Then run step 2 again: both dry-runs must show 0 to flag / 0 to mark / 0 restorable (idempotent).

**6. Rollback (only if something looks wrong)**

Either correction, from the same backup folder it used (undoes exactly that apply and removes its audit rows):

```powershell
npx tsx scripts/data-corrections/rollback.ts --db-json=C:\Users\abhis\mailflow-data\db.json --backup=C:\Users\abhis\mailflow-data\backups\data-corrections\2026-12-XX-1.11 --confirm=<db>
```

```powershell
npx tsx scripts/data-corrections/rollback.ts --db-json=C:\Users\abhis\mailflow-data\db.json --backup=C:\Users\abhis\mailflow-data\backups\data-corrections\2026-12-XX-1.12 --confirm=<db>
```

Last resort only (replaces the whole database with the whole-database backup, everything written since is lost): `node laptop-server\restore-backup.mjs <folder>` with the server started passive (see its header).

## What happened on 14 Dec 2026

Sequence: whole-database backup (`backups\pre-data-corrections-2026-12-14`, 63 tables, 573,477 rows, 45 MB) → column added on Oracle, then on the laptop (replication stayed streaming, lag 0) → both dry-runs (identical to the expected numbers; plan hashes `61b144bb1c184c17` and `62788e916c3f46a7`) → row-level backups (`backups\data-corrections\2026-12-14-1.11` and `…-1.12`) → apply 1.12 (1 request back to SIGNED, 0 Data rows, 1 audit row) → apply 1.11 (2,520 events flagged, 57 sends marked estimated, 2 audit rows).

Verified afterwards (read only, laptop and the Oracle follower give the same figures): people-opens 1,978; flagged events 2,962 (442 + 2,520); sends marked estimated 57; SIGNED 11, EXPIRED 2, SIGNING_REQUEST_SIGNED audit events 11; the audit's ADM-04 query returns no row and `signed_rows` 11 = `signed_audit_events` 11; three `DATA_CORRECTION_*` audit rows; re-run dry-runs show 0 to flag, 0 to mark, 0 to restore (sends opened 1,242, recipients 1,050 unchanged). To undo, use the rollback commands above with those two backup folders.

## What changes for people, and what does not

- Dashboard, Campaign analytics, Reports and Deliverability read `automated = false`, so Campaign / Quick Send open figures fall as soon as 1.11 A is applied (4,498 → 1,978 people-opens all time). Show a dated "definition changed" note with it (package B owns the dashboard copy).
- Nothing reads `RecruiterBlast.opensEstimated` yet: the "estimated" badge (REC-10) is a separate UI change that uses it. Recruiter open figures do not move.
- The signing list, analytics and the sign rate show 11 signed instead of 10 as soon as 1.12 is applied.
- The Oracle follower picks the changes up through replication within seconds.

## Files

| File | Purpose |
|---|---|
| `run.ts` | entry point: `run.ts <1.11\|1.12> <dry-run\|backup\|apply\|rollback>` |
| `scanner-backfill.ts`, `restore-signed.ts` | the two corrections |
| `rollback.ts` | rollback for either, picked from the backup folder |
| `common.ts` | connection, read-only / write transactions, guards, backup files |
| `full-backup.mjs` | whole-database backup (pg_dump is not installed here); from a worktree add `--laptop-server=<mailflow>\laptop-server` |
| `apply-column-migration.cjs` | adds `RecruiterBlast.opensEstimated` on one server and records the migration (standby first, then the laptop) |
| `scratch-seed.ts`, `verify-scratch.ts` | the rehearsal on a scratch database (synthetic data shaped like production) |
| `tests/data-corrections/` | unit tests; the scratch rehearsal runs as an integration test when `DC_SCRATCH_DATABASE_URL` is set |

Rehearsal (scratch Postgres on 127.0.0.1:5513, database `mf_dc`, schema from `prisma db push --skip-generate`, never production; it refuses any other target):

```powershell
$env:DC_SCRATCH_DATABASE_URL = 'postgresql://scratch@127.0.0.1:5513/mf_dc'; npx tsx scripts/data-corrections/verify-scratch.ts
```
