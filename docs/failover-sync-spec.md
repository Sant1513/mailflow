# MailFlow: automatic failover and failback with change-only sync

Status: spec, 2026-12-13. Written from the owner's request: "do the switch when the laptop is off, move to the server, and when the laptop is back, come back to it; make sure nothing is missed and sync is there; memory is saved, queries are optimised, only what is needed is fetched or synced, only changes are synced and updated."

## 1. Problem (product view)

MailFlow runs on the owner's Windows laptop (the *laptop*, L). When the laptop is off, the team is blocked and queued sends wait. A second, always-on server (the *server*, S: Oracle Always Free, Ubuntu arm64, Mumbai) now exists and is installed, with a verified copy of the data. What is missing is the behaviour between the two.

Who is hurt by what:

| Event | Impact |
| --- | --- |
| Laptop off (sleep, update, power, travel) | Team cannot use MailFlow; replies and bounces are not read; sends wait |
| Both servers send the same mail | Duplicate emails to recruiters and students (reputation damage). Worse than an outage |
| Lost writes on a switch | Missing sends, replies, signatures, suppressions (a suppressed address mailed again) |
| A full database copy on every sync | 492 MB moved, minutes of load, wasted memory and bandwidth for a few hundred changed rows |

## 2. Goals and measurable targets

| # | Target | How it is checked |
| --- | --- | --- |
| G1 | **Never two active servers.** If unsure, pause rather than risk a duplicate. | Drill: cut every link between L and S; at most one of them runs jobs at any moment (log + `SystemState` audit) |
| G2 | **Failover** within 5 minutes of the laptop going silent: S serves the site and runs every job. | Drill with timestamps |
| G3 | **Nothing missed**: after a clean laptop shutdown S has every committed row; after a hard stop it is missing at most the last replication lag (normally under a second). Half-sent mail is checked against the Gmail Sent folder (already built), never re-sent. | Drill with writes right before the stop; per-table fingerprint compare afterwards |
| G4 | **Failback** when the laptop is back: it catches up first, then takes over again with at most 60 seconds of "switching servers", nothing lost, S becomes standby again. | Drill; fingerprint equality after |
| G5 | **Change-only sync**: after the first seed, only inserted, updated and deleted rows travel (bytes proportional to changes). No full-table reads for sync, no 30-minute full copies. | Bytes per hour measured on both sides; compare with 492 MB per copy today |
| G6 | **Memory and queries**: no unbounded result sets on hot paths; sync adds under 100 MB; the app keeps a Node heap cap; steady memory stays near 400 MB and a send wave stays well under 1.5 GB. | Sampling during a send wave (before and after) |
| G7 | **Visible**: Settings → Server shows role, lag in seconds, last switch and why; Slack message on failover, failback and when sync stops for 10 minutes. | Manual check |

Non-goals: two servers writing at once (multi-master); replicating `_prisma_migrations` and `SystemState` (each server keeps its own); automatic schema conflict resolution; any new paid service.

## 3. Design decisions (principal engineer view)

Each decision is mine on the owner's behalf; change any of them.

**D1 Sync engine: PostgreSQL logical replication** (one publication, one subscription, one direction at a time). It ships only committed changes, including deletes, in commit order, and survives the other side being off (the sender keeps the log until the receiver is back). It works between Windows x64 and Linux arm64, which physical replication does not. Needs `wal_level=logical` (one restart of the laptop's database). Every table has a primary key except `VerificationToken`, which gets `REPLICA IDENTITY USING INDEX` on its unique key. Not replicated: `_prisma_migrations`, `SystemState`. The publication lists tables explicitly and is reconciled on every start, so a new table from an additive migration joins automatically. Sequences are not used (ids are cuid text).

**D2 Transport: a restricted SSH tunnel started by the laptop** (outbound only). Both databases keep listening on 127.0.0.1 only. The laptop opens one tunnel to S carrying both directions (S reaches L's database through a reverse port, L reaches S's through a forward port). A separate tunnel-only key (no shell, forwarding to two fixed loopback ports only) sits in S's `authorized_keys`; the existing full-access key never leaves the owner's machine. The supervisor restarts the tunnel with backoff.

**D3 One writer: epoch plus self-fencing.** Each node keeps a role (`active` or `standby`) and an `epoch` that goes up by one at every promotion. A node is active only while it believes it is allowed to be:
- L is active while its own public address check (Vercel → Funnel → L, already built) passes. After 3 minutes of failing it stops the app and jobs (fences itself) and becomes standby.
- S promotes itself only after L has been silent for 5 minutes on **both** signals: the replication keep-alive from L and a probe of L's public address made from S over the internet. Both must fail, so a broken tunnel alone never causes a takeover.
- 3 minutes of self-fencing against 5 minutes of silence leaves a margin; a laptop that is only paused (sleeping) does not run anything while paused.
- On a doubt (cannot read its own state, clocks off) a node stays standby.

**D4 Failover steps (S):** stop consuming from L, disable the subscription (keep it for the tail check), raise the epoch, start the app and jobs, tell Vercel (D6) by answering as active, Slack message. Half-sent mail is handled by the existing Sent-folder check.

**D5 Failback steps:** L starts as standby, re-subscribes to S (change-only catch-up, however long it was off, bounded by `max_slot_wal_keep_size`; if S dropped the slot, a one-time re-seed with the verified `move-data.mjs`). When lag is under 2 seconds and no recruiter send is mid-wave (or after 30 minutes), S shows "switching servers" (at most 60 s), drains, L takes over with epoch+1, replication flips direction, S is standby again. Turning automatic failback off leaves it on a button in Settings → Server.

**D6 Routing:** Vercel's front door gets two upstreams, laptop first and server second. `/api/ping` answers with its role and epoch; the door forwards to whichever answers `active` with the higher epoch, remembers it for 15 seconds, and shows "paused for now" when neither does. Writes are forwarded once, never retried (as today).

**D7 The hard case, the unreplicated tail.** A hard power cut can lose the last transactions that had not yet reached S (the replication lag, normally well under a second). When L returns it must not silently throw them away: L reports whether the slot still holds undelivered changes, lists the affected tables and keeps them for review (Slack message), and the Sent-folder check covers the one change that matters most (a claimed send). A synchronous-commit option for the "claim before send" step is the follow-up if the risk is judged too high.

**D8 Schema changes:** apply a new migration on the standby first, then on the active server (additive only; the standby's subscription waits and resumes by itself). Documented in the README deploy section.

## 4. Memory and query efficiency

- Audit every hot path for `findMany` without `take` or `select`, whole-table reads, large `include`s and JS-side counting; fix by selecting columns, keyset pagination, SQL aggregates and streaming (results of the audit: see the session notes and the pull request).
- Add indexes for the hot filters that lack one; measure each with `EXPLAIN (ANALYZE, BUFFERS)` before and after on the real database (read-only).
- Heap cap for the app (`--max-old-space-size`), a systemd memory limit on the server, and swap on the server so a spike restarts the app instead of freezing the machine.
- Sync code never reads whole tables: it only reads the replication stream and a few counters.

## 5. Delivery plan (PM view)

| Phase | What the owner gets | Risk | Needs the owner |
| --- | --- | --- | --- |
| P1 | S always has every change within seconds, lag visible, backups possible from S. No role change. | Low. One restart of the laptop's database (about 2 minutes of "paused") | OK for that restart |
| P2 | Automatic failover and failback, Vercel routing, drills on throwaway servers first | Medium; proven on two throwaway servers before the real ones | OK before the live drill |
| P3 | Query and memory fixes, heap caps, send-wave measurement | Low to medium (behaviour-preserving, each measured) | Nothing |
| P4 | Alerts, Oracle upgrade decision (idle reclaim), delete the OCI API key, nightly backup pull to the laptop | Low | Decisions |

## 6. Acceptance drills (done on throwaway servers, then once live)

1. Seed S, make changes on L, see them on S within seconds; fingerprints equal.
2. Stop L cleanly after a write → S has it; S promotes within 5 minutes; site answers from S.
3. Hard-kill L right after a write → S missing at most the lag; report lists any tail.
4. Cut the tunnel only (L still up and reachable): S must **not** promote.
5. Cut L's internet only: L fences itself within 3 minutes; S promotes after 5; never both active.
6. Bring L back: catches up, fails back with under 60 s of switching page, fingerprints equal, S standby.
7. Add a column through an additive migration on standby then active: replication continues.
8. Measure bytes synced per hour and memory during a send wave against the targets.

## 6b. Implementation status (13 Dec 2026)

Built and tested on a throwaway pair (real MailFlow schema, seeded from a copy of the live data; laptop side Windows x64, server side Linux arm64 through the restricted SSH key):

| Check | Result |
| --- | --- |
| Seed, 61 tables, 573k rows | 171 to 532 s once; every table identical afterwards |
| 2,000 inserts / updates / deletes | all on the other side in about 1 s; single row about 80 ms |
| Cost of ~5,100 changes | 1.3 MB of log (a full copy is 492 MB) |
| Tunnel cut | the follower stays still, the leader keeps the changes, 5 s to catch up after reconnect |
| Clean stop right after a write | the follower has it; resumes by itself in 3 s |
| Failover then failback with nothing undelivered | no data movement, direction flips in under 2 s |
| Hard kill with 300 undelivered changes | the tail check finds all 300; the follower really lacks them; re-seed makes both sides identical (61 tables, 577,827 rows) |

Found on the way: on Windows the Postgres package stops the database with `taskkill /f` (a crash stop), so the follower would miss the last changes; `start.mjs` now stops it with `pg_ctl stop -m fast` first.

Code: `laptop-server/replication.mjs` (SQL), `laptop-server/pair.mjs` (tunnel and ticks), hooked into `start.mjs` behind `PAIR_ROLE` in `app.env` (nothing runs without it). Phase 2 (automatic role switch, Vercel routing) is not built.

Query findings, measured on the real data with `EXPLAIN (ANALYZE, BUFFERS)` (read-only): the audit's "missing index" claims do not hold at today's size. `RecruiterBlastGroup` has 184k rows (58 MB); the reply lookup takes 3 ms, the next-pending query 16 ms, last-sent 7 ms, pending-per-mailbox 6 ms. No index was added (each one costs writes and sync). The real memory risk was many large emails being built at once: `lib/recruiterSend/memoryBudget.ts` now caps the bytes in flight (default 400 MB, `MAILFLOW_MIME_BUDGET_MB`), the video cache is a 48 MB LRU instead of growing forever, and the app has a heap cap (default 3 GB, `MAILFLOW_HEAP_MB`).

## 6c. Go-live findings (13 Dec 2026, laptop to Oracle, 18:00 IST onwards)

Phase 1 went live: laptop restarted once (5.5 minutes paused: rebuild plus `wal_level=logical`), the Oracle server followed. Real data exposed four things the throwaway drills could not:

1. **Row-level security hid every row.** All 63 live tables have RLS on with no policies (a leftover of the old Supabase database). The first copy of a table is an ordinary SELECT, so the replication role saw nothing, copied 61 empty tables in 30 seconds and still reported "seeded". The laptop's data was never touched. Fixed: the role is created `BYPASSRLS` (`replication.mjs`), and after every start the follower now compares its row counts with the leader's and warns if a table is short (`checkSeed` in `pair.mjs`). The drills used a fresh schema without RLS; the end-to-end test now switches RLS on for every table first.
2. **The laptop's upload is slow.** It sits on Wi-Fi with a 12 Mbps transmit rate; the uncompressed copy ran at 0.04 MB/s and slowed the public site (5 to 10 s per request). With SSH compression it ran at 1.6 MB/s and the copy finished 4 minutes after it was switched on (18:14:55 to 18:18:56). The tunnel now compresses.
3. **A dropped tunnel could not come back.** After a Wi-Fi blip the server's sshd kept the dead session and its port 55433 (no keepalive), so every reconnect failed at once ("remote port forwarding failed") although the laptop retried every minute. The server now drops a silent session after 45 s (`/etc/ssh/sshd_config.d/50-mailflow-keepalive.conf`, also in `install-linux.sh`).
4. **Row hashes differ when column order differs.** 11 tables have the same columns and types but a different physical order (the laptop's grew through migrations, the server's was created from the schema). Compare content with `to_jsonb(row)`, not `row::text`. Logical replication maps columns by name, so this is harmless.

Verified after the second copy: 61 tables, 573,379 rows on both sides, 12 core tables identical by order-independent hash, laptop slot 0 bytes behind.

## 7. Assumptions to confirm (not blocking)

- "Memory is saved" is read as *memory use*: the app and the sync must not hold more data than needed. If it meant data durability (backups), P4 covers it.
- Laptop is the preferred server; the server is the standby that steps in.
- Failover after 5 minutes, failback automatic once caught up.
