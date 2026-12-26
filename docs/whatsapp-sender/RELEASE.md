# WhatsApp Sender: how it went live (historical)

> **Updated 2026-12-26:** this was the release plan written before launch. WhatsApp Sender went live on 2026-12-21 (merge `493cd50`) and is described in the
> README. What follows is kept as a record of the order, the rollback and the checks; "nothing below has been done" is no longer true.

Branch `claude/whatsapp-sender` (worktree `C:\Users\abhis\code\mailflow-whatsapp`). Every step marked **needs your yes** needed it.

## What changes for people who do not use WhatsApp

Nothing. Mail and Sign look and behave as before. The only edits to existing code are small and additive: the product list gets a third entry that is hidden
unless a Super Admin switched it on for that person (`lib/products.ts`, sidebar, top bar, shortcuts, chooser, landing redirect), one extra switch column on
Admin → Users, and one call at the end of the every-minute recruiter-send job (`app/api/cron/recruiter-send/route.ts`, after its own work, never throws).
The migration only adds eight tables, no change or drop of anything that exists.

## Order of release (needs your yes for each)

1. **Commit and PR** on the branch (the app can do it; nothing is pushed yet).
2. **Migration `20261221100000_whatsapp_sender`** is additive (8 CREATE TABLE + 3 foreign keys + row-level security switched on, as on the other tables). Because it is a
   schema change, the hot-deploy refuses it and a full restart (about 5 to 6.5 minutes) is needed. You already said yes to that restart ("q13c - Oka do it").
   - Check `role.json` and ping first. **Never restart the active server.**
   - Apply and restart the **Oracle standby first** (no downtime), let it catch up (the new tables join the replication list by themselves).
   - Then the **laptop at a quiet time, plugged in, with no recruiter send in SENDING**. I announce the exact time right before, and report the real downtime afterwards.
3. **App-only follow-up deploys** (any later fix) go through `laptop-server/hot-deploy.mjs` (about 7 seconds) as usual.
4. **Setup by you, in the app** (nothing is typed by me; the key never passes through chat):
   1. Switch yourself to WhatsApp Sender (the third tab appears for Super Admins at once).
   2. Setup → paste the AiSensy key → "Check key (sends nothing)". Recommended: make a **new key in AiSensy** first, because the current one has been pasted into a chat and a script.
   3. Campaigns → "Add the 3 approved campaigns" → open each → **Send test message** to your own number. One accepted test turns it from "Not tested yet" to "Ready".
   4. Admin → Users → switch WhatsApp Sender on for the people who should have it.
   5. The first real send: a short list (3 to 5 rows), named, and you watch the send page.
   6. Optional: Setup → "Make a new address" for delivery results, paste it into AiSensy, send one test, and tell me; the payload is only captured until its format is known.

## What was checked (22 Dec 2026, in a throwaway copy, never against the real database or AiSensy)

All of it ran against a scratch Postgres on this laptop (port 5515, own data folder) and a pretend AiSensy ("mock provider"); the real AiSensy was never contacted and no
real message exists. The scratch world held a made-up company with three made-up users.

- **Tests:** 2,115 unit tests pass across the whole project (216 test files, including 107 new WhatsApp ones). Two older test files cannot load in this worktree because
  their `laptop-server` dependency `pg` is not installed there (`failoverEngine`, `hotDeploy`); they do not touch anything of this work.
  34 real-database tests for the send engine pass (duplicates, opt-outs, cancel, pause on key/wallet problems, uncertain outcomes, restart safety, two sends at once,
  a 5,000-row sheet checked, created and started in about 5 seconds).
- **In a browser (headless Chrome, scratch server):** added the 3 campaigns in one click; sent a test (the app asks "send one real message to +91…?" first) and the campaign
  became Ready; pasted a sheet with good, bad, short, duplicate and missing-value rows, saw each row's reason, named the send, confirmed, watched it finish; send page, CSV
  export, number lookup, opt-out list, saving a made-up key (only its last 4 characters come back, the key is nowhere in the page), "Check key", making the webhook address
  (shown once); Users page switch; Operator without the switch (told it is not switched on, no WhatsApp tab, API answers 403), Admin with the switch (no Setup, write
  calls 403), Operator after the Super Admin flipped the switch. Light and dark theme and a phone-sized screen (no sideways scrolling). No console errors.
- **HTTP smoke test** (`scripts/smoke-test-products-http.ts`, 37 checks) passes against the scratch server.

Not checked, because it needs the real thing: that AiSensy accepts the three campaign names and templates as written, the real answers AiSensy gives for each error
(the table in DESIGN.md comes from its documentation), delivery/read tracking, and speed against the real provider (the engine sends at most about 10 a second).

## Rolling back

Switch people off on the Users page (one click each), or revert the commit. The eight tables hold only WhatsApp data and can stay unused with no effect on the rest.

## What is not in this release

- Delivered / Read status. AiSensy confirms only that WhatsApp accepted the message. The webhook receiver stores what AiSensy sends; reading it needs one real sample payload.
- STOP replies adding numbers to the opted-out list automatically (same reason). Numbers AiSensy refuses as opted out are added by the sender, and anyone can add one by hand.
- A Slack summary of WhatsApp sends. A send that pauses (key, wallet, campaign) already sends you a private DM.
