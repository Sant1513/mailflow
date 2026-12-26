# WhatsApp sender for MailFlow: research and design (Phase 1)

Written 2026-12-21. **Status (updated 2026-12-26): this is the Phase 1 design as written; WhatsApp Sender has since been built and is live** (released 2026-12-21,
see the README's WhatsApp Sender section). Read this file for the research and the reasons behind the design, not for what is built. Delivery / read tracking
was designed here and later dropped on purpose.

How to read the labels in this file:

- **[OFFICIAL]** read today on the provider's or Meta's own page (URL and date in section 13).
- **[SECONDARY]** reported by a third party (blog, competitor, forum). Good enough to plan with, to be checked before money depends on it.
- **[NOT FOUND]** I looked and could not find it. I say so instead of guessing, and the design works around it.

---

> **Words (updated 2026-12-21, after the owner's review of the demo).** A **WhatsApp Campaign** is a saved, reusable setup of one message (the owner will keep 5 to 6, used daily or now and then). A **Send** is one named run of a campaign. Sections 1 to 6 were written before this and use "campaign" for a run and "template" for the setup; read them as Send and Campaign. Section 7.2 and the models in 8.1 use the final words. **WhatsApp Sender is a separate product, the third tab beside Mail and Sign** (not a menu group inside Mail), with its own sidebar. The clickable demo `docs/whatsapp-sender/demo.html` (built from MailFlow's own stylesheet) is the agreed picture of the screens.

## 0. The short version

1. **Stay on AiSensy for now, but put it behind a small adapter** so the provider can be swapped later (section 5). The three templates are already approved there and the number is already registered; moving costs more than it saves at this volume.
2. **One marketing message costs about Rs 1.09, a utility message about Rs 0.145** at AiSensy (ex GST, from 1 Oct 2026, official). 5,000 "Opt in" messages are about Rs 5,450 + 18% GST = **Rs 6,431**. 5,000 "Prep Call" or "Interview scheduled" messages are about **Rs 855 with GST** (section 4).
3. **UI:** paste rows straight from the Sheet (same columns as today, with the template as a column or one template for the whole paste), see **every row as the final WhatsApp message** with a green tick or a red reason, confirm on one screen with count + cost + "send a test to my number", then a live campaign page (waiting / handed over / delivered / read / failed) with **Retry failed** and **Export** (section 7).
4. **Safety:** phone numbers are cleaned to international format, the same person never gets the same template twice in a campaign, a "sent recently" warning covers other campaigns, an opt-out list shared by the whole company is checked before every message, and a send that is cut off by a server take-over is never repeated automatically (section 8, reusing the Recruiter Bulk Send design).
5. **The key stays on the server.** The owner types it once in Settings, it is stored encrypted, only "connected, ends in ...1a2b" is ever shown. Rotate the key in AiSensy after moving, because it lived in a sheet script (section 9).
6. **Two things I could not verify and will not guess:** AiSensy's **webhook payload** (the delivered/read/failed events) and the **exact approved text of the templates**. The design captures a real webhook first, and every status except "handed over" is shown only once real events arrive (section 6.4).

---

## 1. The improved brief (what we are really building)

The owner's request, tightened into something that can be built and tested:

> Inside MailFlow, let an admin send the three fixed WhatsApp templates ("Opt in", "Prep Call", "Interview scheduled") to a list of people. Replace the Google Sheet + Apps Script. For every campaign keep: who it was for, which template, what the final message looked like, the cost, and what happened to every single message (handed over, delivered, read, failed, replied). Never send to a wrong or duplicate number, never send to someone who opted out, never send twice because a server restarted, never show or log the API key.

Success means: a person who used the sheet can send a campaign without help, the owner can answer "who got what, did it arrive, what did it cost" from one page a month later, and a failed or half-finished send can always be resumed or retried without guessing.

Out of scope for the MVP (listed as options in section 10): free-form chat, chatbots, WhatsApp inbox, creating or editing templates from inside MailFlow, importing live from a Google Sheet.

---

## 2. What the old script did, and how each flaw is designed away

Behaviour to keep: one request per person, template chosen per row, required fields per template, "Messages to send: N / Skipped: M, continue?" before sending, a Success/Failed result per row, rows already successful are skipped.

| Flaw in the script | What MailFlow does instead |
|---|---|
| Phone used as typed (no country code, spaces, dashes, floats such as `9000000001.0`) | Every phone is cleaned to international format (`+919000000001`) with a visible result per row; bad ones are rejected with a reason, never guessed (section 6.2). |
| AiSensy treats a number it cannot place as **India** (+91) (official doc) | We always send the full `+91...` form ourselves, so a malformed number can never be silently turned into a different Indian number. |
| "Link" was checked twice and "Location" never, for "Opt in" | Required fields are data on the template (section 6.1) and tested, one line per template. |
| Same person could get the same template twice | Unique key per campaign + template + phone, plus a "sent in the last N days" warning across campaigns (section 8.4). |
| HTTP 200 = "Success" | A 200 only means **accepted and queued** by AiSensy (official doc). MailFlow says "Handed to WhatsApp" and shows delivered/read/failed only from real status events (section 6.4). |
| No history, no audit | Every campaign, row, status event and cost is stored; every action is in the audit log (section 8). |
| Sequential loop that hits Apps Script's 6-minute limit | A background worker on the MailFlow server, resumable, a few messages in parallel, no time limit (section 8). |
| No retry rules | Documented per error: retry only what AiSensy says is safe, pause the whole campaign on key/wallet/template problems, never auto-retry something that may already have gone out (section 6.3). |
| No opt-out handling | Company-wide opt-out list checked before every message, filled from STOP replies, AiSensy's "opted-out" refusal, manual entry and CSV (section 8.5). |
| Key in plain text in the script | Encrypted server-side setting, shown as last 4 characters only (section 9). |
| `userName` fixed to "Hire From Us" for everyone | Probably makes every contact in AiSensy appear under that name. **Question 8**; default proposal: send the person's real name. |
| Status written into column J of the sheet | MailFlow is the record. "Export results" gives a CSV with the same Success/Failed idea and more. |

---

## 3. WhatsApp platform rules that decide the design

### 3.1 Categories, and which category each template really is

Meta bills and polices by category [OFFICIAL, template categorization page, read 2026-12-21]:

- **Marketing**: the default and most flexible. Anything promotional, and anything unclear. A template that mixes utility and marketing content is marketing.
- **Utility**: must be non-promotional **and** either specific to something the user asked for/did, or essential to them (order update, appointment, confirmation).
- **Authentication**: one-time codes only.
- Meta can **re-categorise** a template automatically (utility to marketing with 1 day notice; for a business already warned, instantly since 16 Apr 2025). Repeated misuse can rate-limit or restrict utility templates (error 131064).

| Template (AiSensy campaign) | Parameters | My expectation | Why | To confirm |
|---|---|---|---|---|
| **Opt in** ("Opt in") | Name, "New Opportunity from - Company", Role, Location, Link | **Marketing** | A job opportunity pushed to a candidate is promotional | Category shown in AiSensy for this template |
| **Prep Call** ("prepcall_1") | Name, Company, Date, Time, Link | **Utility** if it only confirms a call the person booked; **Marketing** if it also pitches | Specific to the person, time-bound | Category shown in AiSensy |
| **Interview scheduled** ("interviewschedueled_2") | Name, Company, Date, Time | **Utility** | A confirmation of an event specific to the person | Category shown in AiSensy |

MailFlow stores the category per template and uses it for the cost estimate and for the sending-hours rule. It is a setting, so a wrong guess is a one-minute fix, but **the owner must confirm it** (question 1).

### 3.2 Opt-in, opt-out and consent

- Meta's policy (last updated 2026-09-23) [OFFICIAL]: you may contact people only if they gave you their number **and** opted in to receive messages from you on WhatsApp, and you must respect every request to stop. The opt-in must clearly say it is for WhatsApp communication and name the business [OFFICIAL, "getting opt-in" page].
- The "Opt in" template looks like a first message to people who left a number on a landing page (the script's `source` is "new-landing-page form"). That is exactly the case Meta cares about: **the form itself must carry the WhatsApp consent wording.** I cannot check that from here. **Question 2.**
- MailFlow keeps, per row, where the consent came from (a free-text "consent source" column, defaulted per template, for example "Landing page form") and the date. It costs nothing and answers an audit question.
- India's data law (DPDP Act): the Rules were notified 14 Nov 2025; the notice and consent rules (Rules 3 and 5) apply from **about May 2027** (sources differ by a day: 12, 13 or 14 May) [SECONDARY: PIB, Taxmann, AZB, Mondaq]. Nothing is mandatory for WhatsApp today beyond Meta's own policy, but the consent-source column and a retention rule (section 8.6) make the later switch easy.

### 3.3 The 24-hour window

A business may send a **free-form** message only within 24 hours after the person last wrote to it. Outside that window only **approved templates** can be sent [OFFICIAL, send-messages page]. All three MailFlow templates are templates, so the window does not block anything. It matters for later features (replying to a person who answered: section 10).

### 3.4 Limits and quality

- **Messaging limit** [OFFICIAL, messaging-limits page, read today]: the number of **unique people** a business can start a conversation with in a moving 24 hours, set **per business portfolio** (shared by all numbers in it): 250 for a new portfolio, then 2,000, 10,000, 100,000, unlimited, moving up automatically when quality is good.
  Consequence: **a campaign bigger than the daily limit cannot all go in one day.** MailFlow asks for the current tier in Settings, shows a warning ("your limit is 2,000 people per day, this campaign has 5,000"), and the worker spreads the rest over the next day if the owner chooses to (daily cap setting, section 8.3). **Question 3.**
- **Quality rating** comes from how people reacted in the last 7 days (blocks, reports, mutes). Too many blocks can lower the limit or restrict the number. The worker must therefore never resend, and the send window rule (3.6) keeps marketing out of the night.
- **Per-person marketing cap** [OFFICIAL error list + [SECONDARY] explainers]: Meta limits how many marketing templates one person receives from all businesses; an over-limit marketing message is refused with error **131049** ("not delivered to maintain healthy ecosystem engagement"); the guidance is to wait at least 24 hours and not to count on delivery. The cap is adaptive; no fixed number is published. MailFlow shows 131049 as "WhatsApp held this back (this person has had many marketing messages). Try again after a day", not as a bug.

### 3.5 Phone numbers, and numbers not on WhatsApp

- WhatsApp numbers are international (E.164: `+` country code number). AiSensy's doc [OFFICIAL] says `destination` takes the dial code form (`+919000000001`); Indian numbers may skip the code, and **an unresolvable number is treated as India**.
- A number that is not on WhatsApp usually passes AiSensy's check (the request is accepted) and then fails at delivery with Meta error **131026** ("recipient is not a WhatsApp phone number") [OFFICIAL error list]. That is a normal, common outcome in a candidate list, not an error of ours. MailFlow shows it as "Not on WhatsApp", does not retry it, and reports the share per campaign. **It is not charged**: Meta charges only on delivery [OFFICIAL, pricing page].
- Other errors worth naming in plain words: 131050 (person stopped marketing from us: do not retry, add to the opt-out list), 130403 (we blocked them: do not retry), 132000/132012 (parameter count or format wrong: our bug or a template change), 132015/132016 (template paused or disabled for quality: pause the campaign).

### 3.6 Templates: approval, edits, and the parameter rules

- A template is approved by Meta once; **editing the text means a new approval**. MailFlow therefore stores a **version** of the approved body text and warns when AiSensy reports a different template status (section 6.3). MailFlow cannot read the approved text from AiSensy (no template-list API is documented [NOT FOUND]); **the owner supplies the exact text** (question 1) and the preview is only as true as that text.
- Parameters: `{{1}} {{2}}` are positional (AiSensy fills them in the order of `templateParams`). Meta requires every variable to have a value, a body of at most 1,024 characters [OFFICIAL, components page], a variable not at the very start or end of the body, and a sensible ratio of variables to text (errors 2388293, 2388299).
- A variable value must not contain **new lines, tabs or more than 4 consecutive spaces** [SECONDARY: Twilio's and WATI's template guidance; not on the Meta pages I could read]. MailFlow fixes this itself before sending (a new line becomes a space, runs of spaces become one) and shows a small "cleaned" note on the row. It never rejects a row for this.
- **Marketing sending hours.** Meta has no hour rule, but a night-time marketing message gets more blocks and blocks hurt the limit. Proposed default: marketing 09:00 to 20:00 IST, utility any time. **Question 7.**

---

## 4. Cost model (INR, India)

### 4.1 The rates

| | Marketing | Utility | Authentication | Service (replies) |
|---|---|---|---|---|
| **AiSensy, India, from 1 Oct 2026** [OFFICIAL: aisensy.com/pricing + 2 help-centre articles dated 1 Oct 2026; they agree] | **Rs 1.09** | **Rs 0.145** | Rs 0.145 | first 1,000 per number per month free, then Rs 0.145 |
| Meta's own India list rate [SECONDARY: 5+ blogs in Dec 2026 agree; Meta's rate-card file itself could not be read] | Rs 0.8631 | Rs 0.115 | Rs 0.115 | same as utility after the free 1,000 |
| AiSensy's implied add-on | about Rs 0.227 (26%) | about Rs 0.03 (26%) | about Rs 0.03 | |

- Charged **only for delivered messages**, per category, by the recipient's country [OFFICIAL, Meta pricing page, which says it reflects changes effective 1 Oct 2026]. Messages that fail or go to numbers not on WhatsApp cost nothing.
- **GST:** AiSensy's calculator states amounts exclude GST and 18% is added for Indian customers [OFFICIAL calculator page]; the rate pages do not say it themselves, so check once on a top-up invoice. If the company is GST-registered the 18% is claimable as input credit.
- **Next Meta change:** 1 Jan 2027. For India in INR: "no change to rates" [OFFICIAL]. (Meta changes rates only on 1 Jan, 1 Apr, 1 Jul, 1 Oct, with at least one month's notice.)
- **Meta's INR billing deadline:** accounts must be moved to INR by 31 Dec 2026 or Meta stops delivering from 1 Jan 2027 [OFFICIAL, Meta pricing page]. That page speaks of "Solution Providers and directly integrated businesses". AiSensy is the provider here, so this is **their** job, but it is worth one question to them (question 3), because the date is 10 days away.

### 4.2 What a run costs (what the owner asked)

Per run, AiSensy rates, **upper bound** (every message delivered), Rs:

| Messages | Marketing ("Opt in") ex GST | + 18% GST | Utility ("Prep Call", "Interview scheduled") ex GST | + 18% GST |
|---|---|---|---|---|
| 100 | 109.00 | **128.62** | 14.50 | **17.11** |
| 500 | 545.00 | **643.10** | 72.50 | **85.55** |
| 5,000 | 5,450.00 | **6,431.00** | 725.00 | **855.50** |

For comparison, the same runs at Meta's list rate (what a direct, no-reseller setup would pay, plus its own costs): marketing 86.31 / 431.55 / 4,315.50; utility 11.50 / 57.50 / 575.00, before GST.

Fixed cost on top: the AiSensy plan, **Rs 1,500 a month (Basic) or Rs 3,200 (Pro)** ex GST, billed monthly (10% off yearly, 5% off quarterly) [OFFICIAL]. Free Forever has **no** template API, so the owner's current plan must be Basic or higher (question 3). API access itself is free; there is no per-contact fee [OFFICIAL].

### 4.3 Wallet behaviour [OFFICIAL]

- Prepaid only ("WhatsApp Conversation Credits"). Below **Rs 10** AiSensy refuses new messages and API campaigns. The API answers **402 "Insufficient WhatsApp Conversation Credits (WCC)!"**.
- Credits, plan fees and add-ons are non-refundable; no refund policy for failed messages is stated. Wallet expiry is not stated [NOT FOUND].
- **There is no documented API to read the wallet balance** [NOT FOUND]. MailFlow cannot show "balance Rs X". It does the next best thing: the campaign pauses on the first 402 with a clear banner and a private Slack message to the owner ("top up the AiSensy wallet, N messages are waiting"); nothing is lost and "Resume" continues.

### 4.4 What MailFlow shows and keeps

- **Before sending:** `ready messages x rate of each message's category` = "about Rs 545 + GST Rs 98 = Rs 643", per template when a campaign mixes templates, with the words "at most: you pay only for delivered messages". A line below it: "Your AiSensy rate is Rs 1.09 (Settings)". The rates and the GST percentage are **settings, not code**, so a rate change on 1 Jan or 1 Apr is a two-minute edit.
- **Kept in the data:** each message stores the rate that applied when it was sent (ex GST). A campaign stores `estimatedCost` (at confirm time) and `actualCost` = sum of rates of messages that reached **delivered or read** (computed, labelled "estimated from deliveries; the AiSensy invoice is the truth"). A monthly cost view (by template, by campaign, by person who sent) is a cheap add-on (section 10).

---

## 5. Market comparison, and the provider decision

All checked 2026-12-21 on each provider's own pages; where a number was not on the page it says so.

| Provider | Monthly fee | Per-message extra over Meta | Webhooks for delivered/read | Notes |
|---|---|---|---|---|
| **AiSensy** (current) | Rs 1,500 Basic, Rs 3,200 Pro [OFFICIAL] | about Rs 0.227 marketing, Rs 0.03 utility [implied, SECONDARY] | Yes ("Webhook APIs", dashboard; payload doc not readable) | Number and 3 templates already live. API returns `submitted_message_id`. No documented template-list, status-pull or wallet API. |
| **Interakt** | Rs 2,499 (WhatsApp Sales CRM) to Rs 3,799 [OFFICIAL] | marketing Rs 0.949-0.970, utility Rs 0.140-0.160 (markup about Rs 0.09 marketing) | Template delivery status webhook; incoming-message webhook only on higher plans | Cheaper per marketing message, dearer per month. Public APIs include Template Send and Create Template. |
| **WATI** | Rs 2,699 Growth (quarterly) [OFFICIAL] | not readable (rate-card PDF unreadable) | **None on Growth** ("No webhooks"), limited on Pro | Worse fit: the cheapest plan has no webhooks. |
| **360dialog** | EUR 49 per number [OFFICIAL] | "no markup on Meta fees" | Yes, plain Cloud API webhooks | Cheapest at volume, developer-style, onboarding by us. |
| **Meta Cloud API, direct** | Rs 0 platform fee | none, Meta fees only | Yes, Meta's own signed webhooks | Needs our own Meta app, business verification, a system-user token that expires every 60 days (or permanent system token), our own template management. A number registered with a BSP must be migrated (BSP migration steps not found on pages I read). |
| **Twilio** | none shown | USD 0.005 per message (every message) | Yes | A flat dollar fee per message makes it the dearest here. |
| **Bird (MessageBird)** | none (pay as you go) | USD 0.005 per message | Delivery/read yes; incoming not listed | India rates not shown on the page. |
| **Gupshup** | page returned 404 | [NOT FOUND] | | Pricing not found. |
| **Kaleyra (Tata Communications)** | sales contact only | [NOT FOUND] | | No public price. |

Honest reading of the numbers: at 5,000 marketing messages a month, AiSensy costs about Rs 1,135 more in per-message markup than Meta's own rate (5,000 x Rs 0.227) plus Rs 1,500 plan; going direct would save roughly Rs 2,600 a month **but** adds work: our own Meta app and verification, a token that must be refreshed, template management, and migrating the live number off AiSensy (during which sending stops). At the current volume (a few hundred to a few thousand a month), **that is not worth doing now.**

**Recommendation:** stay on AiSensy; write the code against a tiny interface so the move is a new adapter file and a Settings switch, not a rewrite:

```ts
// lib/whatsapp/provider.ts  (the only file the sender talks to)
export interface WhatsAppProvider {
  readonly id: 'aisensy';                      // later: 'meta-cloud', 'interakt', ...
  send(msg: OutboundMessage): Promise<SendOutcome>;   // template campaign, ordered params, E.164 destination
  parseWebhook(headers: Headers, rawBody: string): ParsedEvent[];  // statuses + replies, provider-specific
  checkKey(): Promise<'valid' | 'invalid' | 'unknown'>;            // free check, see 9.3
}
// SendOutcome: { kind: 'accepted', providerMessageId } | { kind: 'rejected', code, retry: 'never'|'later'|'pause', plain: string } | { kind: 'uncertain' }
```

Mock providers for every automated test implement the same interface; **tests never call the real endpoint.**

---

## 6. How AiSensy's campaign API behaves, and what that means for us

### 6.1 The request (as documented, wiki.aisensy.com "API Reference Docs", search index shows last update 2026-12-07)

`POST` JSON. The docs give `https://backend.aisensy.com/campaign/t1/api/v2`; the owner's script uses `https://backend.api-wa.co/campaign/serri-india/api/v2` (a project-specific path on the older host). Both are AiSensy; **the endpoint URL is a Settings value** (default: the one from the script, which is not a secret), so a host change never needs a deploy.

| Field | Required | Meaning | What MailFlow sends |
|---|---|---|---|
| `apiKey` | yes | project key, **in the body, not a header** | decrypted from the encrypted setting, never logged |
| `campaignName` | yes | the **API campaign** in AiSensy (must be **Live**) | the template's `providerCampaignName` ("Opt in", "prepcall_1", "interviewschedueled_2") |
| `destination` | yes | phone with country code | normalised `+91...` |
| `userName` | yes | recipient name | the person's name (question 8; the script sent a fixed "Hire From Us") |
| `templateParams` | no | array of strings, **one per placeholder, in order** | the template's ordered parameter list (below) |
| `source` | no | lead source, builds segments | per-template default (the script used "new-landing-page form") |
| `media`, `buttons`, `carouselCards`, `location`, `attributes`, `tags` | no | extra template parts | empty, as the script did (media needs a public URL) |
| `paramsFallbackValue` | seen in the doc's example, not in its field table | used when a param is empty | `{FirstName: name}` as the script did; MailFlow never sends an empty param (it blocks the row) |

Fixed parameter orders (from the script, **unchanged**):

- Opt in: `[Name, "New Opportunity from - " + Company, Role, Location, Link]`, required: Name, Phone, Company, Role, **Location**, Link
- Prep Call: `[Name, Company, Date, Time, Link]`, required: Name, Phone, Company, Date, Time, Link
- Interview scheduled: `[Name, Company, Date, Time]`, required: Name, Phone, Company, Date, Time

`Date` and `Time` stay **text exactly as typed** ("21-12-2026", "6:45 PM - 7:30 PM"); MailFlow never reinterprets them (a Sheet's "21-12-2026" read as a date would break).

### 6.2 Phone cleaning (a pure function with a table of tests)

| Typed or pasted | Result | Note |
|---|---|---|
| `9000000001` | `+919000000001` | default country +91 (setting) |
| `9000000001.0`, `9.000000001E9` | `+919000000001` | Sheets/Excel float and scientific forms |
| `+91 90000-00001`, `(90000) 00001`, `91-9000000001`, `0919000000001`, `09000000001`, `p:+919000000001` | `+919000000001` | spaces, dashes, brackets, `00`/`0` prefixes, lead-form `p:` |
| `5000000001` | rejected: "Indian mobile numbers start with 6, 7, 8 or 9" | |
| `90000 0001` (9 digits) / 11 digits without a country code | rejected: "too short / too long" | |
| `9000000001 / 9000000002` | rejected: "two numbers in one cell" | |
| `0000000000`, `9999999999`, `1234567890` | rejected: "not a real number" | |
| `+971501234567` | kept | other countries validated by the `libphonenumber-js` rules (small, MIT); India has its own strict rule |

The Sheet screenshot has a row named "tEST": a test row can be pasted like any other; test rows are a campaign flag (section 7.4), not a name convention.

### 6.3 Responses, and our rule for each (retry, pause, skip, fail)

`200` is `{"success":"true","submitted_message_id":"<uuid>"}` and means **accepted and queued, not delivered** [OFFICIAL]. Delivery failures "appear in the campaign report and webhooks, not in this response" [OFFICIAL].

| AiSensy answer [OFFICIAL list] | Plain meaning | MailFlow does |
|---|---|---|
| 200 | accepted | row = **Handed over**, store `submitted_message_id` |
| 400 Invalid Number, Invalid userName | this person's data is wrong | row = **Failed**, reason in plain words, never retried |
| 400 "This Contact is Opted-out" | AiSensy knows they opted out | row = **Skipped (opted out)** + added to the company opt-out list |
| 400 "Template params does not match the campaign", "Your template status is ..." (PENDING, REJECTED, PAUSED, FLAGGED, ...), 406 "Campaign doesn't exist", 406 "Campaign is Not Live" | the template or its AiSensy campaign is wrong | **pause the whole campaign**, rows stay waiting, banner "AiSensy says: ...", private Slack alert. Not one row's fault, so never fail every row |
| 401 Unauthorized | key wrong or rotated | **pause**, banner "The AiSensy key was refused: update it in Settings" |
| 402 Insufficient WCC | wallet empty | **pause**, banner + alert "top up AiSensy" |
| 403 "Marketing messaging is disabled", 400 "No Plan active", "WABA is not verified", "Project services are suspended" | account-level problem | **pause**, banner with AiSensy's words |
| 500 "Some error ocurred" | AiSensy's own error, documented as **safe to retry with backoff** | retry up to 3 times (2 s, 10 s, 60 s), then row = **Failed** |
| connection reset, timeout, 502/503/504, anything without a clean AiSensy answer | **we cannot know whether it was queued** | row = **Check needed** (UNCERTAIN), **never auto-retried** (no idempotency key exists, see 6.5) |
| anything else | unknown | row = **Failed**, raw message kept (key redacted) |

### 6.4 Delivery, read, failed, replies: webhooks (the part I could not verify)

- AiSensy has a dashboard feature "Webhook APIs" ("receive incoming data from AiSensy to your backend"), documented on a Stoplight page (`aisensy.stoplight.io/.../project-webhook`) that renders by script, so **I could not read the topics, the payload fields, the signature scheme or the retry behaviour** [NOT FOUND]. AiSensy's own blog (Dec 2025) only names the event kinds: message received, delivered, read, failed. Whether an event carries `submitted_message_id` is **not documented** either.
- **Design that is safe despite that:**
  1. Phase 2 starts with the **receiver only**: `POST /api/webhooks/whatsapp?token=...` that checks a shared secret, **stores the raw body untouched** in `WhatsAppEvent`, and answers 200. No status logic yet.
  2. The owner pastes that URL in AiSensy's webhook settings and we send **one test message** (to a number the owner names); the real payload appears in the event table. Only then is the parser written and tested against that **real** sample. (The interface above keeps it in one function.)
  3. Matching an event to a row: first by message id if the payload carries it, else by **phone + campaign name + time window**, else it is stored unmatched and shown in an "Unmatched events" list. Nothing is ever dropped.
  4. Until step 2 is done, rows stay at **Handed over** and the campaign page says "Delivery tracking is off", with no fake "delivered".
  5. A **fallback that always works:** "Import AiSensy report" (CSV from AiSensy's campaign report) fills delivered/read/failed per phone. This also repairs gaps after a webhook outage.
- Routing: AiSensy calls the public address, which is the **Vercel front door** (`mailflowbymasai.vercel.app`). The door forwards every POST once, unchanged, to whichever server is active (see `middleware.ts`, "Writes are forwarded once"). The Gmail push webhook already works that way, so no new routing is needed. Caveat: if no server is reachable the door answers 503 and AiSensy's retry behaviour is unknown, so a few events could be lost. The CSV import and a once-a-day "events missing?" check cover it.
- **Security of the receiver:** a long random token in the URL (compared in constant time, stored hashed, same approach as the Gmail webhook), a body size limit, JSON only, idempotent inserts (dedupe key), no side effect other than writing events. If AiSensy can send a custom header or a signature, the receiver uses that as well (decided after step 2).
- Event handling rules (written now, because they are provider-independent): statuses only move forward (waiting, handed over, delivered, read), a late "delivered" never lowers "read", a failed event after "handed over" is shown with its reason, events carry their own timestamp (arrival order is not trusted), and a reply text that matches an opt-out word (`STOP`, `UNSUBSCRIBE`, `BAND`, `NO MORE`, ...) adds the number to the opt-out list.

### 6.5 What AiSensy does **not** give us

- No idempotency key and no duplicate rule documented: a repeat request sends a second message. Everything in section 8 follows from that.
- No documented rate limit ("AiSensy does not apply a per-request rate limit"); Meta's tier and throughput apply, and over-limit requests are accepted then fail at delivery [OFFICIAL]. We pace ourselves (default at most 5 in flight, about 10 a second, a setting).
- No template list, no message-status pull, no wallet balance [NOT FOUND]. So template text is entered by the owner, status comes by webhook or CSV, and the wallet shows only through 402.

### 6.6 The three approved templates (from the owner's AiSensy screenshots, 2026-12-21)

Read from the AiSensy template screens. Placeholders are positional; the text is shown as approved. These become the seed of the WhatsApp Campaigns list, and the owner can correct any word there.

**Opt in** (AiSensy campaign "Opt in", Meta template `optin_8`, created 3 Oct 2025). One quick-reply button: `Sure ! will Check`.

```
Hello {{1}},

There’s a notification regarding {{2}}.

Role: {{3}}
Location(s): {{4}}

Review your email for details.

To proceed, confirm here: {{5}}

– Masai Placements
```

**Prep Call** (campaign `prepcall_1`, API campaign, LIVE, created 2 Oct 2025). Header (bold): `Mandatory Prep call`. Footer: `Masai Placements`. One quick-reply button: `Okay! i will Join on Time`.

```
Hi {{1}},
We have scheduled a mandatory preparation call.

Company: {{2}}
Date: {{3}}
Time: {{4}}
Zoom Link: {{5}}

Your participation is important. Please join on time.
```

**Interview scheduled** (campaign `interviewschedueled_2`, API campaign, LIVE, created 2 Oct 2025). No header. Footer: `Masai Placements`. One quick-reply button: `Okay! i will Join on Time`.

```
Hi {{1}},
Your interview with {{2}} has been scheduled.

Date: {{3}}
Time: {{4}}

Please check your calendar or email for the official invitation.

Your presence is important to complete the interview process. Kindly be on time.
```

What these screens add to the design:

- **The category is still not shown** on these screens. "Opt in" is written like a notification ("There's a notification regarding ...") and is on its eighth version (`optin_8`), which usually means Meta kept re-judging it. Until the owner reads the category from the AiSensy template list, MailFlow defaults **Opt in = Marketing** (the higher, safe estimate) and the other two = Utility, editable in the campaign editor.
- **AiSensy's own numbers for the last campaigns** (their dashboards): Opt in 1,939 people, 74% sent, 73% delivered; Prep Call 1,485 people, 97% sent, 96% delivered, 88% read; Interview scheduled 1,476 people, 96% sent, 95% delivered, 79% read. So **about a quarter of "Opt in" never arrives** (numbers not on WhatsApp, or WhatsApp holding marketing back), while the other two almost always do. The cost estimate therefore says "at most" and adds, from MailFlow's own history once it exists, "in your past campaigns about 73% were delivered".
- **Quick-reply buttons:** a tap on "Okay! i will Join on Time" or "Sure ! will Check" comes back as an incoming message, so with the webhook MailFlow can show a **"Tapped" / confirmed** count (the funnel in the demo shows it) and it also opens WhatsApp's 24-hour reply window for that person. The text of the tap is a reply, not an opt-out, and never matches the STOP words.
- **Opt in's last line** ("– Masai Placements") is part of the body on the screenshot (the other two show a grey footer); the campaign editor keeps whichever the owner confirms.

---

## 7. The UI

### 7.1 Which format, and why

The owner's own format is **a sheet: one row per person, a template column, a status column.** I keep exactly that mental model and remove what hurt:

- **Input = paste from the Sheet (Ctrl+V) or upload a CSV**, with the **same columns as today**: `Template` (optional), `Name`, `Phone`, `Company`, `Role`, `Location`, `Date`, `Time`, `Link`. Column names are matched loosely (like Recruiter Bulk Send's `{{Column}}` matching) so the existing sheet header pastes as it is. If there is no `Template` column the user picks **one template for the whole paste** (the common case, and the safest). If there is one, each row uses its own (the sheet's behaviour), and the table shows a count per template.
- **Why paste and not "import from a Google Sheet" for the MVP:** copying a range from Sheets is two clicks; it needs no Google permission, no sheet id, no sync schedule, and the status never has to be written back into a sheet (the source of the old script's problems). MailFlow already has a two-way Sheets sync (`lib/sheets`, the `sheets-sync` job), but that is designed for datasets that live in a sheet; a send is a one-off list. A "Import from a Google Sheet link" button can be added later on the same pipeline (option in section 10, small effort).
- **Match Recruiter Bulk Send:** same page frame, "card" sections, status badges, list pager, `ListPager`, `ResponsiveTable`, and the `RecruiterListPreview` pattern (inline edit of a bad cell, then re-check). Same festive-theme tokens (no hard-coded colours; the WhatsApp bubble colours are the one local style and get dark-mode variants).

### 7.2 Pages (final version; `docs/whatsapp-sender/demo.html` is the clickable picture of all of it)

**Words, the owner's own.** A **WhatsApp Campaign** is a saved, reusable setup of one message (the owner will have 5 to 6, used daily or now and then). A **Send** is one named run of a campaign (or of a mixed sheet). "Campaign" in the older sections of this document means what is now called a Send, and "template" means what is now called a Campaign.

**Look.** The pages are built from MailFlow's own parts, so nothing looks new: the floating glass sidebar with the sliding pill, the top bar, `PageHeader` (eyebrow, title, description, actions), `panel` cards, `badge-*` status chips, the plain bordered table (`rounded-lg border bg-card`, small grey header row), `btn-primary` / `btn-secondary` pills, `.fld`-style inputs, light and dark from the same tokens, festive looks included. The demo embeds the live app's compiled stylesheet and the Outfit font, so what you see in it is the real look; the build reuses the demo's markup nearly as it is. The one local style is the WhatsApp bubble (with a dark variant).

**A separate product: WhatsApp Sender** (the owner's decision, 2026-12-21: "like MailFlow and Signer"). MailFlow already ships two products behind one sign-in, **Mail** and **Sign**, chosen with the switcher at the top of the sidebar; WhatsApp Sender becomes the **third tab** (Mail | Sign | WhatsApp). Each product has its own sidebar, its own home page and its own pages; the shared groups (Admin, Account, Super Admin) stay under every product. Nothing is added to the Mail menu.

- **Switcher:** three tabs instead of two (`grid-cols-3`), icon above the word so three fit in the 248 px sidebar. The WhatsApp tab (and `/choose`) is shown only to people with access (7.5).
- **Sidebar of the WhatsApp Sender product** (one group named after the product, like Sign's):

| Menu item | Route | Who | What it is |
|---|---|---|---|
| New send | `/whatsapp/send` | access | name a send, pick the campaign, add people, check, send |
| Sends (the product's home) | `/whatsapp` | access | every send under its name, search, person look-up |
| Campaigns | `/whatsapp/campaigns` and `/[id]` | access | the 5 to 6 saved setups and the editor (7.2.1) |
| Setup | `/whatsapp/setup` | Super Admin | AiSensy key, rates, defaults, webhook, opted-out list |

  The label "Setup" (not "Settings") avoids a second "Settings" next to the shared Account > Settings. Page titles are "New WhatsApp send", "WhatsApp Sends", "WhatsApp Campaigns", "WhatsApp Setup".
- **Code touched** (all small, none changes Mail or Sign): `lib/products.ts` (`Product` gains `'whatsapp'`, `PRODUCTS.whatsapp = { name: 'WhatsApp Sender', home: '/whatsapp', tagline }`, `WHATSAPP_NAV`, `PRODUCT_NAV`, `productForPath` for the `/whatsapp` prefix, `isProduct`), `components/nav/ProductSwitcher.tsx` (third tab, stacked icon and label, hidden without access), `components/nav/TopBar.tsx` and `KeyboardShortcuts.tsx` (page finder and shortcuts list the new product), `app/choose/*` and `app/page.tsx` (start-product choice and redirect), `lib/system/offlineFallback.ts`, `tests/products.test.ts` (new cases) and `scripts/smoke-test-products-http.ts`. The public landing page is not changed (it does not advertise this product).
- The **Users** page (Super Admin) gets one column, **WhatsApp** on / off per person (7.5).

#### 7.2.1 WhatsApp Campaigns: the list and the editor (where key, campaign and payload are set)

**List.** One row per campaign: name, the AiSensy campaign name, the **slots it fills** as chips (`{{1}} Name`, `{{2}} Company` ...), category and rate, number of sends and last used, status (**Ready** / **Not tested yet** / Archived), and the buttons **Send** (opens New send with it chosen), **Edit**, **Copy**. **Add campaign** opens an empty editor. Used campaigns are archived, never deleted, so old sends keep their meaning.

**Editor.** Four panels on the left, a sticky column on the right that updates on every keystroke:

1. **Name, AiSensy campaign and key**
   - *Campaign name* (what the team sees) and *Name in the Template column* (the value of the sheet's Template column that selects this campaign when one sheet mixes campaigns, not case sensitive).
   - *AiSensy campaign name*, exactly as in AiSensy (capital letters count; it must be Live). AiSensy has no list we can read, so the **first test message is what proves the name works**.
   - *WhatsApp template name* (reference only), *Category* (Marketing / Utility / Authentication; decides the rate; the owner reads it next to the template in AiSensy), *Sender name* sent as `userName` (empty = the default from Setup, "Hire From Us").
   - **Key:** either *the AiSensy key saved in Setup* (the normal choice, saved once in Setup: one account key, nothing to paste here, shows "Connected, ends in x7q2") or *a different key for this campaign* (for a second AiSensy project or number): a write-only box, stored encrypted like the main key, only its last 4 characters shown, with an optional endpoint.
2. **The approved text:** the body pasted from AiSensy with `{{1}}`, `{{2}}` ..., plus optional header, footer and button text (these only change the preview; WhatsApp adds them itself). The placeholders found are listed under the box; numbering must run 1, 2, 3 with no gap (WhatsApp's rule).
3. **What fills each `{{n}}` (the payload).** One block per placeholder, created and removed automatically as the text changes:
   - *Column in your sheet* (the key) and *also accept these names* (aliases, for example "Full name"),
   - *Shown as* (the label used in the check table and in "Missing Time"),
   - *Format:* as typed, Title Case, UPPER CASE, or Link (must start with http),
   - *Text before the value* (for example `New Opportunity from - ` in front of Company, which the old script did in code),
   - *If the cell is empty:* **skip the person** (recommended, the row is blocked with "Missing X") or send a fixed text instead (for example "open"),
   - *Example* (used only for the preview, the JSON and the sample CSV).
   - `Phone` is always read from a column called Phone (also Mobile, WhatsApp, Number) and is not a slot.
   - Order of work per value: pick the column, replace new lines/tabs/4+ spaces by one space, apply the format, if empty then skip-or-fallback, otherwise add the prefix. An empty value is **never** sent (Meta rejects it, and the old script sent "New Opportunity from - " with nothing after it).
4. **Extras and safety rules:** *source* label sent to AiSensy (the old script used "new-landing-page form"); *same person got this campaign recently with different details* (do not warn / 3 / 7 / 14 days; a person who got the **exact same message** is always skipped, see 8.4); and *tag the contact in AiSensy with the send's name* (off by default because it adds a tag to every contact).

**Right column:** the **preview bubble** with the example values (yellow = from the sheet); **"What MailFlow sends to AiSensy"**, the real request body with the key masked (`apiKey`, `campaignName`, `destination`, `userName`, `source`, `templateParams`, `tags` when switched on), so the owner sees the payload before anything is sent; **"Your sheet needs these columns"** as chips plus a button that downloads a **sample CSV generated from this setup**; and **Test it** (type a number, see it cleaned, send one message; a test costs the normal rate).

**Rules that keep it safe.** A new campaign is *Not tested yet* and can only send tests until one test has been accepted by AiSensy. Changing the AiSensy campaign name, the key or the payload mapping sets it back to *Not tested yet* (a wrong mapping is exactly how a wrong message goes to 500 people); other edits keep it Ready. **Every save is kept** as a version (history panel), and every send remembers the version it used, so editing a campaign later never rewrites a past send. Only people with WhatsApp access can edit; saves are audited.

#### 7.2.2 New send: name it, choose, check, send

One page, four panels, the same autosaved-draft feel as Recruiter Send:

1. **Name this send.** Required, 3 to 80 characters, **unique in the company** (ignoring capitals); an exact repeat is refused with "Already used on 21 Dec by Asha. Pick another name, or add ', batch B'". Below the box, one-click ideas built from the campaign and today's date ("Prep call 21 Dec", ", batch A", ", batch B", ", morning"). Optional **Note** and **Who is on this list**. The name follows the send everywhere: the Sends list, each person's history, the exported file (`<name>-<date>.csv`), the daily Slack report, "sent recently" messages, and optionally the AiSensy contact tag. It can be renamed later; the rename is audited.
2. **Pick the campaign.** Cards for every non-archived campaign (name, AiSensy name, category and rate, the columns it needs, "Not tested yet: tests only" when relevant) and one card **Mixed sheet** for files with a Template column.
3. **Add your people.** Paste from Sheets (Ctrl+V) or upload a CSV (no Google Sheet link, by the owner's decision). A "Columns this campaign reads" strip is **generated from the campaign setup**: green tick for each column found, red cross for a missing one, and a note for columns nobody uses. Sample-file links per campaign.
4. **Check, then Review and send.** The check table (one row per person: tick / amber triangle / red cross, person, campaign, phone as cleaned, what will happen), filter chips All / Will send / Needs attention, a bubble preview of the selected row on the right (highlight toggle), then **Review and send**: send name, ready and skipped counts, cost lines by category, GST, **"At most Rs ..."**, a note that it sends when the button is pressed, **Send a test to my number...**, and **Send N messages**. The button stays off while the name is invalid, while nothing is ready, or while a chosen campaign is *Not tested yet*. Pressing it opens a confirmation ("Send 5 WhatsApp messages? ... A message already handed to WhatsApp cannot be taken back.").

#### 7.2.3 WhatsApp Sends and one send

- **List:** every send under its name (test sends carry a *Test* badge): name, campaign and file, status, people and failures, a delivered/read mini-bar, cost, who and when. **Search** by name, note or file name, **filter** by campaign and status. Below it, **Look up a person:** type a phone number and see every WhatsApp message ever sent to it, from which send, and what happened (uses the `[organizationId, phoneE164]` index).
- **One send** (live, polls like the recruiter progress): header with the name (pencil = rename), campaign, who, when, file and note; status badge; **Resume / Pause**, **Export results (CSV)**, **Same list, new send** (copies the rows and campaign and suggests "<name> (2)"); a banner when something needs a human (wallet, key, template, delivery tracking off); the **funnel** (Waiting, Handed to WhatsApp, Delivered, Read, "Tapped ..." for the quick-reply button) with Failed / Skipped / Check needed / Replied chips and the plain-words legend; **Cost** (estimate at confirm, so far, rate used) and **why some did not arrive** (not on WhatsApp, held back by WhatsApp, wrong number); the **People** table with **Retry failed** (only retryable rows) and **Send again to "Check needed"** (asks first: look in the AiSensy report, this may send a second message).

#### 7.2.4 Setup and Users

- **Setup (Super Admin):** AiSensy connection (provider, status, last good send, endpoint, default sender name), **replace the key** (write-only) and **Check key (sends nothing)**; rates and defaults (marketing, utility, authentication, GST, messaging limit **not set**, sending hours none, default country India); **delivery status (webhook)** status and the address to paste into AiSensy once; the **company-wide opted-out list** with *Add a number by hand*.
- **Users:** the existing table with a new **WhatsApp** column: Super Admin "Always on", Admin / Operator an on/off switch (Super Admin only, audited), Viewer "Never".

### 7.3 The template preview (how WhatsApp shows it)

Every row and the template picker render the **exact approved body text of the template** with the row's values filled in, inside a WhatsApp-style bubble (light green, rounded, time stamp, tail; header image/footer/buttons rendered when the template has them, for example a "Join Zoom" button). Rules:

- Variables are shown **highlighted** (soft yellow) so the person sees what came from the sheet; a toggle "show as the recipient sees it" removes the highlight.
- WhatsApp formatting is rendered: `*bold*`, `_italic_`, `~strike~`, `` `mono` ``, and links turn blue.
- Warnings on the row: **empty variable** (red, blocks the row), **cleaned** (new line, tab or 4+ spaces replaced; amber), **very long value** (over 200 characters, or the rendered body over 1,024; amber), **link without `https://`** (amber), **name all in capitals** (info).
- **The preview is only as true as the text the owner gives me.** Until then the bubbles show placeholders such as `[approved text of "Prep Call" goes here]`, and I will not invent wording.

### 7.4 Test send

"Send a test to my number" sends **one real message** from the first valid row (or a sample row) to **a number the person types in the test box** (the owner's choice, 2026-12-21; no fixed allow-list). The number is cleaned like any other, shown back in full (`+91 90000 00001`) with a confirm button, and remembered as a suggestion for next time. It still obeys the opt-out list: a number that has opted out is told so instead of messaged. It is a real send, it costs the normal rate, it is a send of its own marked **Test** (named "Test: <campaign name>"), and it is excluded from the "sent recently" check so it never blocks the real send. The first real send of this feature is a test to a number the owner names (as requested).

### 7.5 Who can use it

Owner's rule (2026-12-21): only allowed users, managed on the Users page "as for other features".

- Today the Users page (`/admin/users`) only manages **role** and **status**; there is no per-feature switch yet. I add one column to that table: **WhatsApp: on / off** per person, changeable by a **Super Admin** only (audited), backed by the new `WhatsAppAccess` table.
- Rule: a **Super Admin always has access**; **Admins and Operators only when switched on**; **Viewers never**. Off by default for everyone else, so nobody gets it by accident.
- Setting the **key, rates and webhook** stays Super Admin only. A person with access can create, send and see campaigns of their own workspace (a Super Admin sees the whole company, read-only when viewing as someone else), and the opt-out list is shared by all of them.
- The **WhatsApp tab of the product switcher**, the WhatsApp Sender sidebar and the `/choose` entry are hidden for people without access, and every page and API route checks the same rule on the server (a hidden tab is not protection).

---

## 8. Data model, send engine, and safety

### 8.1 Prisma models (additive only: eight new tables, no change to existing ones)

Conventions copied from the existing schema: `cuid()` ids, statuses as plain strings with a comment, `organizationId` + `workspaceId` on things people own, no enums so a new status needs no migration.

```prisma
/// One per organisation: how this company talks to its WhatsApp provider. The key is encrypted (lib/crypto/secretBox.ts).
model WhatsAppProvider {
  id               String   @id @default(cuid())
  organizationId   String   @unique
  provider         String   @default("AISENSY")          // the adapter in lib/whatsapp/
  endpoint         String                                 // project-specific URL, editable
  apiKeyEnc        String?                                // AES-256-GCM, never returned by any API
  apiKeyLast4      String?                                // the only part ever shown
  webhookTokenHash String?                                // sha-256 of the URL token (shown once)
  /// India rates in rupees, ex GST: { MARKETING: 1.09, UTILITY: 0.145, AUTHENTICATION: 0.145 }, and the GST percentage.
  ratesInr         Json     @default("{}")
  gstPercent       Decimal  @default(18) @db.Decimal(5, 2)
  defaultCountry   String   @default("IN")
  messagingTier    Int?                                   // unique people per 24 h (250, 2000, 10000, 100000)
  dailyCap         Int?                                   // our own cap, <= tier
  sendWindow       Json     @default("{}")                // { MARKETING: ["09:00","20:00"], UTILITY: null } IST
  testNumbers      String[] @default([])                  // E.164 numbers used for tests before, offered as suggestions (not a restriction)
  repeatDays       Int      @default(7)                   // "sent this template recently" warning window
  connectedAt      DateTime?
  lastOkAt         DateTime?
  lastError        String?
  updatedById      String?
  createdAt        DateTime @default(now())
  updatedAt        DateTime @updatedAt
}

/// A saved WhatsApp Campaign (the owner's word): the reusable setup of one message. There will be 5 to 6, edited on WhatsApp Campaigns.
/// Seeded with the three approved ones (Opt in, Prep call, Interview scheduled); the text comes from the owner's AiSensy screens, never guessed.
model WhatsAppCampaign {
  id                   String   @id @default(cuid())
  organizationId       String
  name                 String                               // "Prep call": what the team sees
  sheetName            String?                              // the Template-column value that picks this campaign ("Prep Call"), case-insensitive
  providerCampaignName String                               // AiSensy campaign name, exactly: "prepcall_1", "Opt in"
  providerTemplate     String?                              // WhatsApp template name, for reference only
  category             String                               // MARKETING | UTILITY | AUTHENTICATION: decides the rate
  /// DEFAULT = the organisation key in WhatsAppProvider; OWN = a key kept only for this campaign (another AiSensy project or number)
  keyMode              String   @default("DEFAULT")
  apiKeyEnc            String?                              // only with keyMode OWN, encrypted like the provider key (secretBox)
  apiKeyLast4          String?
  endpoint             String?                              // only with an own key; null = the provider's endpoint
  userName             String?                              // sender label sent to AiSensy; null = the provider default
  source               String?                              // optional `source` sent to AiSensy
  tagSend              Boolean  @default(false)             // also tag the contact in AiSensy with the send's name
  repeatDays           Int      @default(0)                 // notice if the same person got this campaign within N days with different details; 0 = off
  language             String   @default("en")
  bodyText             String   @db.Text                    // the approved text with {{1}}..{{n}}
  header               String?
  footer               String?
  buttonText           String?
  /// One entry per {{n}}: { n, col, alias, label, fmt: "asTyped"|"title"|"upper"|"url", prefix, onEmpty: "block"|"text", fallback, example }
  /// Opt in's {{2}} is { col:"Company", prefix:"New Opportunity from - ", onEmpty:"block" }.
  params               Json
  /// DRAFT (not tested yet: tests only) | READY | ARCHIVED. Changing the AiSensy name, the key or the mapping sets it back to DRAFT.
  status               String   @default("DRAFT")
  testedAt             DateTime?
  version              Int      @default(1)
  createdById          String?
  createdAt            DateTime @default(now())
  updatedAt            DateTime @updatedAt

  versions WhatsAppCampaignVersion[]
  sends    WhatsAppSend[]

  @@index([organizationId, status])
}

/// Every save of a campaign, as it was (the History panel). A send points at the version it used, so editing a campaign later never rewrites the past.
model WhatsAppCampaignVersion {
  id         String   @id @default(cuid())
  campaignId String
  version    Int
  snapshot   Json                                           // the campaign row at that save, never any key
  summary    String?                                        // one line: "Time now sent exactly as typed"
  savedById  String?
  createdAt  DateTime @default(now())

  campaign WhatsAppCampaign @relation(fields: [campaignId], references: [id], onDelete: Cascade)

  @@unique([campaignId, version])
}

/// A Send: one named run. One paste or upload, one campaign (or a mixed sheet), sent as a unit.
model WhatsAppSend {
  id              String    @id @default(cuid())
  organizationId  String
  workspaceId     String
  createdById     String
  name            String                                    // required, typed by the person: "Prep call 21 Dec, batch A"
  nameKey         String                                    // trimmed and lower case: no two sends of a company share a name
  note            String?                                   // free text, shown under the name
  listLabel       String?                                   // who is on the list: "December shortlist"
  fileName        String?                                   // the uploaded file's name; null for a paste
  /// null for a mixed sheet (every row carries its own campaign)
  campaignId      String?
  isTest          Boolean   @default(false)                 // tests are named "Test: <campaign>" and never count for "sent recently"
  /// DRAFT | SCHEDULED | SENDING | PAUSED | COMPLETED | CANCELLED
  status          String    @default("DRAFT")
  scheduledAt     DateTime?
  startedAt       DateTime?
  completedAt     DateTime?
  /// Why it is waiting, shown as a banner: wallet, key, campaign, outside hours, daily limit...
  banner          String?
  bannerKind      String?                                   // WALLET | KEY | CAMPAIGN | ACCOUNT | HOURS | CAP
  columns         String[]  @default([])                    // the pasted header, in order
  total           Int       @default(0)
  readyCount      Int       @default(0)
  skippedCount    Int       @default(0)
  estimatedCostInr Decimal? @db.Decimal(12, 4)              // ex GST, at confirm time
  actualCostInr   Decimal?  @db.Decimal(12, 4)              // delivered + read x the rate used; refreshed as events arrive
  deliveryTracking String   @default("OFF")                 // OFF until the first real webhook event for this send: ON
  runOn           String    @default("laptop")              // mirrors RecruiterBlast: which server sends it
  createdAt       DateTime  @default(now())
  updatedAt       DateTime  @updatedAt

  campaign   WhatsAppCampaign? @relation(fields: [campaignId], references: [id])
  recipients WhatsAppRecipient[]

  @@unique([organizationId, nameKey])
  @@index([organizationId, createdAt])
  @@index([status])
}

/// One person in one send. `data` keeps the pasted row exactly as typed.
model WhatsAppRecipient {
  id              String    @id @default(cuid())
  sendId          String
  organizationId  String                                    // copied so duplicate and opt-out checks need no join
  rowNo           Int                                       // the row's place in the paste (for "duplicate of row 4")
  campaignId      String                                    // the campaign this row used (a mixed sheet has one per row)
  campaignVersion Int       @default(1)                     // the version of that campaign it used
  phoneRaw        String?
  phoneE164       String?                                   // normalised; null when rejected
  name            String?
  data            Json                                      // original row values
  params          Json?                                     // the ordered strings that were/will be sent
  renderedText    String?   @db.Text                        // the final message, as it was previewed
  textHash        String?                                   // hash of phoneE164 + renderedText: "this exact message already went"
  consentSource   String?
  /// QUEUED | SENDING | ACCEPTED | DELIVERED | READ | FAILED | SKIPPED | UNCERTAIN
  status          String    @default("QUEUED")
  /// Why SKIPPED/FAILED, as a code (BAD_PHONE, MISSING_FIELD, DUPLICATE, OPTED_OUT, RECENT, NOT_ON_WHATSAPP, HELD_BACK, PROVIDER, ...) and in words.
  reasonCode      String?
  reason          String?
  /// Set only for rows that will be sent: (campaignId:phoneE164). Null for skipped rows. Unique per send = the duplicate guard.
  sendKey         String?
  sendAgain       Boolean   @default(false)                 // the admin accepted the "sent recently" warning
  attempts        Int       @default(0)
  claimedAt       DateTime?
  providerMessageId String?                                 // AiSensy submitted_message_id
  rateInr         Decimal?  @db.Decimal(8, 4)               // the rate that applied when it was handed over (ex GST)
  acceptedAt      DateTime?
  deliveredAt     DateTime?
  readAt          DateTime?
  failedAt        DateTime?
  repliedAt       DateTime?
  lastReplyText   String?   @db.Text
  createdAt       DateTime  @default(now())
  updatedAt       DateTime  @updatedAt

  send WhatsAppSend @relation(fields: [sendId], references: [id], onDelete: Cascade)

  @@unique([sendId, sendKey])
  @@index([sendId, status])
  @@index([organizationId, phoneE164, textHash])               // "this exact message already went"
  @@index([organizationId, phoneE164, campaignId, acceptedAt])  // the "also got this campaign on 12 Dec" notice and the person look-up
  @@index([providerMessageId])
}

/// Append-only log of everything the provider tells us (status changes, replies). Never edited, never deleted by the app.
model WhatsAppEvent {
  id              String   @id @default(cuid())
  organizationId  String
  recipientId     String?                                   // null = unmatched
  providerMessageId String?
  kind            String                                    // STATUS | REPLY | UNKNOWN
  status          String?                                   // delivered | read | failed | ...
  errorCode       String?
  occurredAt      DateTime?
  receivedAt      DateTime @default(now())
  dedupeKey       String   @unique                          // so a retried webhook is stored once
  raw             Json                                      // the body exactly as received (size-limited)

  @@index([recipientId, receivedAt])
  @@index([organizationId, receivedAt])
  @@index([providerMessageId])
}

/// One opt-out list for the whole company (not per workspace: no copies, see lib/suppressions/scope.ts).
model WhatsAppOptOut {
  id             String   @id @default(cuid())
  organizationId String
  phoneE164      String
  reason         String                                     // STOP_REPLY | PROVIDER | BLOCKED | MANUAL | IMPORTED
  detail         String?
  addedById      String?
  createdAt      DateTime @default(now())

  @@unique([organizationId, phoneE164])
}

/// Who may use WhatsApp sending. Switched on per person on the Users page by a Super Admin (a Super Admin always has access).
/// A separate table, not a new column on User: the busy User table stays untouched and replication is not affected by a column the standby lacks.
model WhatsAppAccess {
  id             String   @id @default(cuid())
  organizationId String
  userId         String   @unique
  grantedById    String?
  createdAt      DateTime @default(now())

  @@index([organizationId])
}
```

Notes:

- **Opt-outs are company-wide by design.** The email suppression list stores each unsubscribe per workspace and only bounces/complaints company-wide (`SHARED_REASONS`, with `scope.ts` finding the workspaces of one company). A WhatsApp opt-out is a statement about the **company's** number, so every row is company-wide from the start: one row per organisation, no per-workspace copies, no `scope.ts` look-up. Same intent as the email design, simpler form. (Provider opt-outs also live in AiSensy; ours is the one that is checked first and survives a provider change.)
- **No change to any existing table.** The migration only creates eight tables and their indexes, so it is the kind the owner pre-approved. Every public table replicates to the Oracle standby automatically (`replicatedTables` reads all tables), so nothing extra is needed for failover, and the encrypted key replicates because both servers use the same `ENCRYPTION_KEY` (to be re-checked before release).
- **Retention:** `phoneE164`/`data` are personal data. The owner's decision (2026-12-21): **keep everything**, nothing is blanked or deleted by the app. The data lives in the MailFlow database (laptop, replicated to Oracle, and the backups). A purge job can be added later if that changes.

### 8.2 Recipient status, and what each means to people

| Code | Shown as | Set when |
|---|---|---|
| QUEUED | Waiting | row is valid and in the campaign |
| SENDING | Sending | a worker claimed it and is calling AiSensy |
| ACCEPTED | Handed to WhatsApp | AiSensy answered 200 |
| DELIVERED | Delivered | event says delivered |
| READ | Read | event says read (implies delivered) |
| FAILED | Failed (+ reason) | permanent AiSensy 400, event "failed", or retries used up |
| SKIPPED | Skipped (+ reason) | invalid, duplicate, opted out, sent recently, cancelled |
| UNCERTAIN | Check needed | interrupted at the moment of sending (see 8.3) |

### 8.3 The send engine (copied from Recruiter Bulk Send on purpose)

Recruiter Bulk Send already solves "two servers, one send, no double sends" (`lib/recruiterSend/worker.ts`). I reuse each idea rather than invent one:

1. **Claim before you send.** `UPDATE ... SET status='SENDING', claimedAt=now(), attempts=attempts+1 WHERE id=? AND status='QUEUED' AND campaign status = 'SENDING'`. Only the run whose update changed one row may call AiSensy. Two runs (or the laptop and Oracle) can never both send the same row.
2. **After the answer, record it** (3 tries with a short wait, as `deliver()` does). The row is never put back to QUEUED once AiSensy may have it.
3. **Three states, like the email worker's SENDING / UNCERTAIN:** a row left SENDING for 10 minutes (crash, power cut, restart, take-over) is **never sent again by itself**. It becomes **UNCERTAIN** ("Check needed": look in the AiSensy report, then press *Send again* if it is not there). Same philosophy as "check the Sent folder" for email.
4. **Pace and fairness:** at most 5 calls in flight, about 10 per second (Settings), one campaign's turn at a time in rotation so a 5,000-row campaign does not starve a small "Interview scheduled" one. Prep/interview utility messages go first when both wait.
5. **Run shape:** a new endpoint `/api/cron/whatsapp-send` (same bearer-secret check `cronAuthorised`), runs for about two minutes on the laptop server, kicks itself while work remains, stops between messages when asked. **No new timer is needed**: the existing every-minute `recruiter-send` job also calls the WhatsApp runner at its end, so the supervisor's job list (`laptop-server/schedule.mjs`) does not change. (A supervisor change would force a full restart.)
6. **Gates checked before every message, not only at the start** (the email worker does the same, because a long send runs for hours): campaign still SENDING, number not in the opt-out list now, not already sent this template recently (unless "send again"), inside the sending window for its category, daily cap not reached, organisation not locked (`sendLockReasonOf`).
7. **Pause rules:** 401/402/403 and template-level answers pause the campaign with a banner and a **private Slack message** (`postAlertDm`, per the owner's rule that the group channel only gets the daily/weekly report). Resume re-checks the key with the free check (9.3).
8. **Scheduling:** `SCHEDULED` rows start when `scheduledAt` passes, like `RecruiterBlast`. Outside the window the campaign shows "Waiting for 9 AM".

**Take-over safety (two servers).** The database writer is the active server; the standby follows by replication. If the laptop dies mid-send the standby takes over after about 7 minutes. Rows the laptop had claimed and replicated as SENDING become UNCERTAIN after 10 minutes and are never auto-resent; QUEUED rows simply continue on the new server; the 200 answers already recorded are safe. **Residual risk, stated plainly:** if the laptop dies in the last fraction of a second after claiming a row and before that claim reached Oracle, Oracle will see the row as QUEUED and send it, so that person may get **one duplicate**. With at most 5 in flight and replication in well under a second, that is at most a few messages and only on a hard crash; the same window exists for email today (one real case on 2026-12-14). The campaign page shows "the server changed during this send" with the affected rows highlighted, so it is visible, not hidden.

### 8.4 Duplicates

Three different cases, with three different answers (changed on 2026-12-21 after the owner said some campaigns are used every day: a rule "same person, same campaign, within 7 days" would wrongly block tomorrow's prep call).

- **Inside one send:** `@@unique([sendId, sendKey])` with `sendKey = campaignId:phoneE164`. The database refuses a second row for the same person and campaign, even if two requests race. The check step shows the later copy as "Duplicate of row N" (kept as a visible SKIPPED row with `sendKey = null`).
- **The exact same message again, in an earlier send: always skipped.** At the check step, and again at send time, a row whose final text (`textHash`, a hash of `renderedText`) was already accepted for the same number in any earlier send (tests excluded) is skipped and says so in words: "Skipped: this exact message already went on 21 Dec 5:41 PM in 'Prep call 21 Dec, batch A (first try)'", with the earlier text under it (the owner asked for the send name and the content). The person pressing Send can tick "send again" for chosen rows. The send-time re-check works exactly as `dropRecentlyEmailed` does for email. The cause this catches is real: the same list pasted twice, or a second person sending the same list.
- **The same campaign, different details: a notice only.** If the campaign's `repeatDays` is above 0 and the person got that campaign within that many days, the row still sends and shows an amber note: "also got Opt in on 12 Dec ('Opt in - December shortlist, wave 1') with different details". Daily campaigns set `repeatDays = 0` and see nothing. The window is per campaign (the provider-level default only seeds new campaigns).
- **Same person, different spelling of the number** is one person, because the key and the hash both use the normalised number.

### 8.5 Opt-out

Checked at the check step, **again before every message**. The list fills from: a STOP-style reply (webhook), AiSensy answering "opted out" (400), WhatsApp error 131050/130403, a person clicking *Add* in the Opted-out page, and a CSV import. Removing a number is allowed (people can opt in again) and audited. AiSensy's own opt-out feature (up to 5 keywords such as STOP, "API Campaign Opt-out", in its Optin Management settings) should be **switched on** in AiSensy as well, so a STOP reply gets its confirmation message from them (question 10).

### 8.6 Audit

Every campaign create/start/pause/resume/cancel, retry, "send again", key change, rate change, opt-out change and import writes an `AuditLog` row through the existing `audit()` helper; the key's value is never in it.

---

## 9. Secret handling

1. **Where the key lives:** `WhatsAppProvider.apiKeyEnc`, encrypted with the existing `encryptSecret()` (AES-256-GCM). Fallback: an `AISENSY_API_KEY` line in `app.env` on the laptop and Oracle servers if the owner prefers to edit files themselves (the code reads the database first, then the environment).
2. **Who can set it:** Super Admin only (the key can spend money). Admins can send.
3. **What the screen shows:** "Connected, key ends in ...1a2b, last successful send 21 Dec 14:05" or "Not connected". The key is write-only: there is no endpoint that returns it, and the page never receives it.
4. **Free key check** (no message sent): call the API with the key and a campaign name that cannot exist. A wrong key answers 401; a right key answers 406 "Campaign doesn't exist!" [OFFICIAL list]; nothing is sent because no such campaign exists. This assumes AiSensy checks the key before the campaign, which the order of the documented errors suggests but which I will confirm with a harmless call **only with the owner's yes** in phase 2.
5. **Never logged:** the HTTP client redacts the body before any log; a unit test runs a send with a fake key and fails if the key string appears in any log line, audit row, error text or stored `raw` body. The key is never in a URL, a test, a fixture or a commit. Tests use a mock provider.
6. **Rotate after moving.** Because the key lived in a Sheet script (and was pasted into a chat), **the owner should regenerate it in AiSensy (Manage > API key) once MailFlow is live, then paste the new one into MailFlow Settings, and delete the old script.** The old key stops working the moment it is regenerated.
7. The **webhook URL token** is generated by MailFlow, shown once, stored only as a hash; "regenerate" invalidates the old one.

---

## 10. Features worth building (pick)

Effort: S = under a day, M = 1 to 3 days, L = more. Value is for this owner's use (candidate outreach and interview reminders). **Bold = in the MVP I propose.**

| # | Feature | Effort | Value | Note |
|---|---|---|---|---|
| 1 | **Paste/upload, per-row template, preview, per-row checks** | M | high | the core |
| 2 | **Cost estimate + cost per campaign** | S | high | rates are settings |
| 3 | **Test send to an allowed number** | S | high | first real send |
| 4 | **Campaign list + live funnel + Retry failed + Export CSV** | M | high | |
| 5 | **Duplicate guard + "sent recently" warning** | S | high | |
| 6 | **Opt-out list + STOP handling** | M | high | needs the webhook sample |
| 7 | **Delivery/read tracking by webhook** (+ CSV report import fallback) | M | high | blocked on the real payload |
| 8 | **Pause on wallet/key/template errors + private Slack alert** | S | high | |
| 9 | **Sending hours (no night marketing) + daily cap** | S | medium-high | protects the quality rating |
| 10 | **Schedule send** | S | medium | same as Recruiter Send |
| 11 | Replies list on the campaign page (webhook "reply") | S | medium | free once 7 works |
| 12 | Replies into the existing Inbox | L | medium | Inbox is email-thread based; separate small "WhatsApp replies" view first |
| 13 | Link a WhatsApp reminder to a **Recruiter Bulk Send / interview** ("also send the Prep Call on WhatsApp") | M | high | best use of both channels |
| 14 | Cost dashboard (per month, template, person) | S | medium | data is already kept |
| 15 | Import from a Google Sheet link | S-M | low-medium | paste is enough for now |
| 16 | Template library page that checks the approved text against AiSensy status | S | medium | status only by errors; no template API |
| 17 | Per-sender daily limits per team member | M | low-medium | only if several people send |
| 18 | Auto-retry of "held back" (131049) after 24 h | S | low | |
| 19 | Provider switch (Meta Cloud API adapter) | L | situational | only if volume grows 10x |
| 20 | Variable library ("Company line" builders) | S | low | |

What other tools show, for the record (WATI, Interakt, AiSensy, SleekFlow, respond.io, Gallabox docs): a campaign list with a delivery funnel (sent, delivered, read, replied, failed), per-recipient CSV export with failure reasons, retry of failed recipients, schedule, template preview, an opt-out/unsubscribe list and a shared inbox. The MVP covers all of these except the inbox.

---

## 11. Build and ship plan (for orientation; nothing starts without the owner's yes)

The agreed UI is `docs/whatsapp-sender/demo.html`; its source and build script are in `docs/whatsapp-sender/demo-src/`. The build reuses its markup (the Tailwind classes are the app's own) and its pure rules (phone cleaning, value building, row checks) as `lib/whatsapp/*` with tests, so the demo and the product cannot drift apart.

- **Phase 2, build:** pure libraries first (phone cleaning, template rendering, row checks, error classification, cost), then the six tables, then the routes (`/api/whatsapp/*`, `/api/cron/whatsapp-send`, `/api/webhooks/whatsapp`), the worker, then the pages and Settings, with tests next to each. First external action: **webhook capture, then the owner's chosen test number.**
- **Phase 3, verify and ship (only on the owner's yes):** clean-worktree tests then `tsc --noEmit` last, real-Postgres tests on a scratch port (5510-5519), HTTP and visual checks as a throwaway fixture admin (never the real account), a mock provider in every automated test (**never the real endpoint**).
- **Release cost, plainly:** the seven new tables are an additive migration, which `hot-deploy.mjs` refuses to ship, so this release needs a **full restart** (about 5 to 6.5 minutes on the laptop). The careful route: apply the migration to the Oracle standby and deploy it first, then do the laptop restart when no recruiter send is running, with the laptop plugged in (battery standby pauses the site about 7 minutes). I will ask before doing it, and report the real downtime afterwards. The Settings page and sending stay "off" until the owner enters the key, so releasing the code sends nothing by itself.
- A `libphonenumber-js` dependency is a package change (also needs the restart, which is happening anyway). If the owner prefers no new package, I can do India-only numbers plus a simple "+country" rule.

---

## 12. Questions for the owner

**Answered by the owner's Apps Script (pasted a second time on 2026-12-21; "I am using serri"). Where this block disagrees with an earlier section, this block wins:**

- Endpoint: `https://backend.api-wa.co/campaign/serri-india/api/v2` is the one in use, so it is the default of the Settings endpoint field.
- `userName` is the fixed text "Hire From Us", `source` is "new-landing-page form", `paramsFallbackValue` is `{FirstName: name}`: kept as the per-template defaults. The person's real name stays available as an option per template (proposed earlier as the default; the script shows the owner's actual choice).
- Phones are 10 digits with no country code, so the default country is +91 and Indian numbers are the normal case.
- Date and Time are read as displayed text (`getDisplayValues`), so they stay text.
- No sending-hours rule exists today (a person runs it by hand). Default now: **no automatic hold**; MailFlow shows an amber warning when a marketing campaign is started late at night, and a per-category window stays an optional Setting.
- The plan has API access (the script already sends through it), so the plan question is dropped; the INR billing check becomes one question for AiSensy in the final report.
- Required fields, parameter orders and campaign names match the brief; the old script's `Link`-twice / `Location`-never check is the bug already designed away.
- The API key in the script is not copied anywhere by this work.

**Answered by the owner in chat (2026-12-21, second round):**

- Consent: yes, the landing form carries the WhatsApp consent.
- **Test number: typed by the person at test time**, not a fixed allow-list (section 7.4). Numbers used before are remembered as suggestions.
- **Access: only allowed users, switched on per person on the Users page**, like other features (section 7.5). New table `WhatsAppAccess`.
- Sending: **whenever someone clicks Send**. No hold, no night warning by default; the optional window stays an empty Setting.
- Phone numbers: **both ways**. A number typed without a country code gets +91; a number uploaded with a code keeps its own code (section 6.2).
- "Sent recently" warning: **yes, and it shows the earlier campaign's name and the message text that was sent** (section 8.4).
- Retention: **keep everything**, no blanking (the data lives in the MailFlow database on the laptop and the Oracle copy).
- The old script's key: the owner types the key into MailFlow Settings; nothing is read from the script. After go-live the key is regenerated in AiSensy, which also switches the old script off by itself.
- Third round (screenshots and messages, 2026-12-21): template texts received (section 6.6). **Release restart: yes** ("OK do it"): one pause of about 5 minutes at a time I pick, standby first, announced before I start. **No messaging limit:** the Setting stays optional and empty, MailFlow does not check or cap (WhatsApp's own limit still applies; over-limit messages show as failed with the reason). **No Google Sheet link import:** paste and CSV only. **Samples per template:** `docs/whatsapp-sender/samples/*.csv` and the "Download sample" buttons in the demo (`docs/whatsapp-sender/demo.html`); the same files become fixtures for the tests.
- Fourth round (after the first demo, 2026-12-21): "where do I set the campaigns, key and payload needed in the template? That part is missing; I should be able to configure it here. I will have 5 to 6 WA campaigns used daily or regularly. Whenever I send a new campaign I will put a name for better tracing. Keep the UI the same as MailFlow and show the final version." Decisions taken from it: (1) a **WhatsApp Campaigns** list and editor where each campaign's AiSensy campaign name, key choice and payload (which column fills each {{n}}, format, prefix, what to do when empty) are set (7.2.1); (2) **every send gets a required, unique name**, with ideas, a note and a list label, shown everywhere and searchable, plus a person look-up (7.2.2, 7.2.3); (3) the duplicate rule changes so a daily campaign is not blocked (8.4); (4) the demo is rebuilt on MailFlow's own stylesheet and parts and replaces the first demo. Two readings to confirm: "ma campaigns" read as "WA campaigns", and "key" read as both the AiSensy API key (default from Settings, optional own key per campaign) and the column key of each payload slot.
- Still open: **webhook yes/no** (needs the owner's go when the receiver is ready), the **category AiSensy shows for `optin_8`** (default Marketing until read), and whether `userName` stays "Hire From Us" (default: yes, as in the script; "goes as masai" was read as: the recipient sees Masai Placements whatever this field says).

**Still needed before I build** (I cannot guess these):

1. **The three templates, exactly as approved in AiSensy:** the full message text with the `{{1}} {{2}}...` placeholders, any header, footer and buttons (for example the Zoom button), the language, the exact campaign name, and the **category AiSensy shows (Marketing or Utility)**. A screenshot of each from the AiSensy template screen is enough. Is "Opt in" really marketing?
2. **Consent:** where do the people on the "Opt in" list agree to get WhatsApp messages (the landing page form)? Does the form say so in words? (I will record the source per row either way.)
3. **Your messaging limit** (250 / 2,000 / 10,000 / 100,000 people a day, shown in WhatsApp Manager > Messaging limits) and your usual campaign size. (Plan: answered, the script already uses the API. INR billing: to be asked of AiSensy, not the owner.)
4. **Test numbers:** which phone number(s) may receive test messages (yours first)? (Answered 2026-12-21: typed at test time, no fixed list. No real phone numbers are kept in this file, because the repository is public.)
5. **Who can use it:** admins and super admins only, like Recruiter Bulk Send (my default), or operators too? And only Super Admin may type the key (my default).
6. **Webhook:** may I ask you to paste one URL into AiSensy's "Webhook APIs" settings, and then to send one test message so I can capture the real payload? Without it delivered/read/failed stay empty. If you prefer, I can write the list of questions to AiSensy support instead (exact payload, whether it carries `submitted_message_id`, how it is signed, how it retries).
7. **Sending hours:** answered by the script (no rule today). Default: no automatic hold, a warning at night; say so if you want a hard 9 AM to 8 PM window for marketing.

**I will assume these unless you say otherwise** (each is a Setting, so it can change later):

8. Keep the script's fixed `userName` "Hire From Us" and `source` "new-landing-page form" as per-template settings (answered by the script).
9. Default country +91 (confirmed by the script); reject other formats I cannot read; non-Indian numbers allowed with a `+` and country code.
10. "Sent recently" warning window 7 days per template; test sends excluded. Also switch on AiSensy's own opt-out keyword feature.
11. Paste/CSV only in the MVP (no Google Sheet link yet); stay on AiSensy; provider adapter kept small.
12. Keep message rows 12 months, then blank phones and names (counts and costs stay).
13. **Release:** OK to do the one restart that the new tables need (about 5 minutes, done on the standby first and at a quiet time), rather than waiting for a bigger release?
14. Rotate the AiSensy key after the move, and retire the Apps Script (I will remind you when the first real campaign works).

---

## 13. Sources (all read 2026-12-21 unless stated)

AiSensy [OFFICIAL]
- API Reference Docs: https://wiki.aisensy.com/en/articles/11501889-api-reference-docs (search index last update 2026-12-07). The older address https://aisensy.com/docs/api-docs/api-reference-docs/ returned 404; https://help.aisensy.com/en/articles/5358962-api-reference-docs redirects to the wiki home.
- How to set up API campaigns: https://aisensy.com/tutorials/how-to-setup-whatsapp-api-campaigns-in-aisensy
- Pricing: https://aisensy.com/pricing ; calculator https://aisensy.com/whatsapp-business-pricing-calculator-free ; help-centre pricing update (1 Oct 2026) https://wiki.aisensy.com/en/articles/11652273-pricing-update-effective-from-july-1 ; refund policy https://aisensy.com/refund-policy
- Opt-in/opt-out: https://wiki.aisensy.com/en/articles/11502739-how-to-opt-in-opt-out-users-from-your-whatsapp-broadcasts-in-aisensy
- Webhooks (blog, 16 Dec 2025, non-technical): https://m.aisensy.com/blog/whatsapp-webhooks-guide/ ; webhook doc (Stoplight, **not readable**): https://aisensy.stoplight.io/docs/project-api/56ea5a8f1cc9a-project-webhook

Meta [OFFICIAL]
- Pricing (reflects changes effective 1 Oct 2026; INR cards linked as files I could not open): https://developers.facebook.com/docs/whatsapp/pricing
- Messaging limits: https://developers.facebook.com/docs/whatsapp/messaging-limits
- Template categories: https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-categorization ; components: .../templates/components
- Opt-in: https://developers.facebook.com/documentation/business-messaging/whatsapp/getting-opt-in ; policy (updated 2026-09-23): https://whatsappbusiness.com/policy/
- Error codes: https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes
- Per-user marketing limits: https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/marketing-templates/per-user-limits (found via search; summarised from explainers)

Secondary [SECONDARY]
- Meta India INR rates (Rs 0.8631 marketing, Rs 0.115 utility): https://productgrowth.in/tools/engagement/whatsapp-business-platform/ , https://digitaltoolbox.in/blog/whatsapp-business-api-pricing-india/ , https://myoperator.com/blog/whatsapp-business-api-pricing-india-2026 and others, Dec 2026.
- Competitor plan comparison: https://codingclave.com/blog/aisensy-pricing-india-2026 (a competing vendor, used only where noted).
- Template parameter whitespace rule: https://twilio.com/docs/whatsapp/tutorial/message-template-approvals-statuses , https://support.wati.io/en/articles/11463458-whatsapp-template-message-guidelines-naming-formatting-and-translations
- DPDP timeline: https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf , https://www.taxmann.com/post/blog/analysis-indias-dpdp-act-and-rules/ , https://www.azbpartners.com/?p=87799
- Other providers: https://wati.io/pricing , https://www.interakt.shop/pricing , https://www.360dialog.com/pricing , https://www.twilio.com/en-us/whatsapp/pricing , https://bird.com/pricing/whatsapp.md , https://www.tatacommunications.com/kaleyra
- Analytics features of other tools: https://support.wati.io/en/articles/11463454-understanding-broadcast-statistics , https://docs.gallabox.com/broadcast/broadcast-analytics-and-report , https://help.sleekflow.io/broadcasts/tracking-broadcast-performance

MailFlow code this design reuses: `lib/recruiterSend/worker.ts` (claim, three states, `recoverStuck`, `takeOverSilentLaptopSends`, pause notes), `app/api/cron/recruiter-send/route.ts`, `lib/suppressions/scope.ts`, `lib/crypto/secretBox.ts`, `lib/cron/auth.ts`, `app/api/webhooks/gmail/route.ts` (token-protected webhook), `middleware.ts` (front door forwards writes once), `lib/notify/system.ts` (`postAlertDm`), `components/recruiter-send/RecruiterListPreview.tsx`, `lib/recruiterSend/personalize.ts` (loose column matching), `laptop-server/replication.mjs` (all public tables replicate).
