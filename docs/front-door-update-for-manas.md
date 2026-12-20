# Front door update for Manas's Vercel (two files, then one setting)

The copy of the repo in Manas's GitHub account (the one his Vercel project deploys) needs **two files** from `Sant1513/mailflow` master, and then **one environment variable** changes. Two stages, in this order. The site does not stop at any point.

Files: `middleware.ts` and `lib/system/frontDoor.ts` (commit `2191c4e` brought the first stage-1 change, the commit that adds the fast address brought the rest; take both files from the latest master).

## What it does

**Stage 1 (code, no setting changes, safe on its own):**
1. **Faster after a pause.** The door used to wait for a fresh look at both servers (a new connection to each, 1.5 s or more) whenever its 15-second memory had run out, which is on almost every click of someone clicking at a normal pace. Now a page or data read is answered from a look up to 2 minutes old while a fresh look is taken in the background. Writes, the servers' own `?watchdog=` pings (their take-over proof) and a picture that says "nobody is active" still wait for a fresh look; if the old picture points at a server that no longer answers, the door looks again at once and uses the active one.
2. **In-page navigation header.** When the door forwards a read that carries `Next-Url` it adds `rsc: 1` (Next removes the RSC header from what a middleware sees). The servers do the same on their side already.
3. **Several addresses per server.** `MAILFLOW_UPSTREAMS` can now say `laptop=<fast address>|<Funnel address>`: the door uses the first address that answers and the other one is the way round it. With the current value (one address per server) nothing changes.

**Stage 2 (one environment variable):** a fast road through the Oracle server in Mumbai (see `docs/oracle-entry-point.md`): about 0.15 s instead of 1.5 s for every new connection from Vercel to a server. It is already running and checked.

## Stage 1 steps (about 5 minutes)

1. On GitHub open the copy of `mailflow` in Manas's account. If it is a fork: **Sync fork > Update branch**. If it is a plain copy: replace `middleware.ts` and `lib/system/frontDoor.ts` with the ones from `https://github.com/Sant1513/mailflow/tree/master` and commit to the branch Vercel deploys.
2. Vercel builds it by itself. Wait for **Ready**.
3. Check, the answer must be `200` and `"ok":true`:

   ```
   curl https://mailflowbymasai.vercel.app/api/ping
   ```

## Stage 2 steps (only after stage 1 is Ready and the check above passed)

> **Order matters.** The old code reads `a|b` as one broken address and the site would say "paused". Never set the new value before stage 1 is live.

1. Vercel > the project > **Settings > Environment Variables** > `MAILFLOW_UPSTREAMS` (Production) > edit, paste this one line (no spaces, the `|` is part of it), save:

   ```
   laptop=https://laptop.130-210-122-32.sslip.io|https://abhishesh.tail66d6e3.ts.net,server=https://server.130-210-122-32.sslip.io|https://mailflow-server.tail66d6e3.ts.net
   ```

   The old value was `laptop=https://abhishesh.tail66d6e3.ts.net,server=https://mailflow-server.tail66d6e3.ts.net`; keep it somewhere, it is the way back.
2. **Redeploy** (Deployments > the latest > ... > Redeploy; a changed variable only applies to a new deployment). Wait for **Ready**.
3. Check: `curl https://mailflowbymasai.vercel.app/api/ping` must still say `"ok":true`, and the speed: ask for a page twice with a pause of a few seconds; the `Server-Timing: laptop;dur=...` header of a page read should be about 100-300 (milliseconds), it was about 1400-1600 before:

   ```
   curl -s -o NUL -D - https://mailflowbymasai.vercel.app/login | findstr /i server-timing
   ```

## Way back

- Stage 2: put `MAILFLOW_UPSTREAMS` back to the old value above and redeploy. That alone returns to the old road.
- Stage 1 (or anything else): Vercel > the project > **Deployments** > the previous deployment > **...** > **Promote to Production**.
