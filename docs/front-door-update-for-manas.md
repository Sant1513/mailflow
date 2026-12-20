# Front door update for Manas's Vercel (one file changes)

Commit `2191c4e` on `Sant1513/mailflow` master changes **one front-door file: `middleware.ts`**. The copy of the repo in Manas's GitHub account (the one his Vercel project deploys) has to get that file. Nothing else changes: no environment variable, no setting, no new package.

## What it does

1. **Faster after a pause.** The door used to wait for a fresh look at both servers (a new connection to each, 1.5 s or more) whenever its 15-second memory had run out, which is on almost every click of someone clicking at a normal pace. Now a page or data read is answered from a look up to 2 minutes old while a fresh look is taken in the background. Writes, the servers' own `?watchdog=` pings (their take-over proof) and a picture that says "nobody is active" still wait for a fresh look, and if the old picture points at a server that no longer answers the door looks again at once and uses the active one.
2. **In-page navigation header.** When the door forwards a read that carries `Next-Url`, it adds `rsc: 1` (Next removes the RSC header from what a middleware sees). The servers already do the same on their side since the same commit, so this part is only a second safety.

## Steps (about 5 minutes)

1. On GitHub open the copy of `mailflow` in Manas's account. If it is a fork: **Sync fork > Update branch**. If it is a plain copy: replace `middleware.ts` with the one from `https://github.com/Sant1513/mailflow/blob/master/middleware.ts` (commit `2191c4e` or later) and commit to the branch Vercel deploys.
2. Vercel builds it by itself (the ignore rule builds when an app file changes). Wait for **Ready**.
3. Check (Windows PowerShell or any shell), the answer must be `200` and `"ok":true`:

   ```
   curl https://mailflowbymasai.vercel.app/api/ping
   ```
4. Check the speed gain: ask for a page, wait 30 seconds, ask again. Before the update the second answer takes about 3 seconds, after it about 1.5 (the first byte, `ttfb`):

   ```
   curl -s -o NUL -w "%{time_starttransfer}\n" https://mailflowbymasai.vercel.app/login
   ```

## Way back

Vercel > the project > **Deployments** > the previous deployment > **...** > **Promote to Production**. The site does not stop at any point of this.
