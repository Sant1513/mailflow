# WhatsApp Sender pages: shared brief for the page builders

> **Historical (2026-12-26):** the brief written for the page builders before the 2026-12-21 launch. The pages are built and live; the rules below are kept as a record.

Worktree: `C:\Users\abhis\code\mailflow-whatsapp` (branch `claude/whatsapp-sender`). Next.js 14 App Router, Tailwind, TypeScript strict. The server side
(services, API routes, access, worker, webhook, product tab) is DONE and type-checks. You build **pages and client components only**.

## Hard rules

- Touch ONLY the files named in your task. Other people are writing the other pages at the same time in the same folder. Do not edit shared files
  (`lib/*`, `components/whatsapp/Bubble.tsx|Badges.tsx|NoAccess.tsx`, `app/api/*`, nav, layouts). If you really need a change in a shared file, say so in your
  report instead of making it.
- Do not start a dev server, do not touch any database, do not call the network, do not commit, push, stash, reset or switch branches.
- No real people, phone numbers, companies or links anywhere (this repo is public): only invented data (`9000000001`, `Acme Labs`, `https://example.com/...`).
- Never write a real API key. The UI never shows a saved key; only "connected / ends in ####".
- When you finish, run `npx tsc --noEmit` in the worktree and fix every error that is in YOUR files (errors in other people's unfinished files are theirs). Also run
  `npx eslint <your files>` if eslint is configured (`npm run lint` config), and fix what it says about your files.
- Words on screen are plain English for a non-technical owner. No jargon (no "payload", "webhook" unless the screen is Setup), no "UNCERTAIN": use the labels
  in `lib/whatsapp/ui.ts` ("Check needed", "Handed to WhatsApp", ...).

## Look and feel: the same as the rest of MailFlow

- Page wrapper: `<div className="space-y-6 p-4 sm:p-6">`, header with `PageHeader` from `@/components/ui/PageHeader` (`eyebrow="WhatsApp Sender"`, title, description, actions).
- Cards `className="panel p-4"` (or `rounded-lg border bg-card`), tables inside `overflow-x-auto rounded-lg border bg-card`, header row `bg-muted text-left text-xs uppercase text-muted-foreground`.
- Buttons `btn-primary` / `btn-secondary`; badges from `@/components/whatsapp/Badges` (`RecipientBadge`, `SendBadge`, `CampaignBadge`, `ToneBadge`, `TestTag`);
  inputs `rounded border bg-background px-2 py-1.5 text-sm` (+ `focus-visible` ring like other pages); muted text `text-muted-foreground`, faint `text-faint`.
- Links: `import Link from '@/components/ui/AppLink'`. Icons: `lucide-react`. Toasts: `import { toast } from 'sonner'`. Pager for server pages: `ListPager` / `UrlListPager` in `components/ui` (look at how another page uses it), or a simple Previous/Next.
- Works in dark mode (use the tokens above, never hard-coded greys except the WhatsApp bubble) and on a phone (tables scroll sideways; forms stack).
- The WhatsApp bubble and formatted text: `Bubble`, `FormattedText`, `BodyWithValues`, `exampleValues` in `components/whatsapp/Bubble.tsx`.
- Client helpers in `lib/whatsapp/client.ts`: `waFetch` (JSON calls; throws `Error` with the server's words), `inr`, `istShort`, `ago`, `plural`.
- Visual reference (approved by the owner): `docs/whatsapp-sender/demo.html`; its source is `docs/whatsapp-sender/demo-src/src.html` (functions `viewCampaigns`,
  `viewCampaignEdit`, `viewSend`, `drawCheck`, `viewSends`, `viewSendDetail`, `viewSettings` hold the markup and the exact wording). Copy the layout and words, rebuild them as React.
  Written spec: `docs/whatsapp-sender/DESIGN.md` section 7.2 (pages), 7.3 (preview), 7.4 (test send), 7.5 (who can use it), 8.2 (status words).
- Pages live in `app/(app)/whatsapp/...`; the folder layout already checks access (`app/(app)/whatsapp/layout.tsx`). Page files are server components that render a
  `'use client'` component from `components/whatsapp/`. Put `export const metadata = { title: '... · WhatsApp Sender' }` on server pages.

## Pure helpers you can use in the browser (no database inside; `import` them directly)

`lib/whatsapp/phone.ts` (`cleanPhone`, `formatPhone`, `maskPhone`), `lib/whatsapp/values.ts` (`CampaignParam`, `blankParam`, `buildMessage`, `exampleRow`),
`lib/whatsapp/render.ts` (`placeholdersOf`, `renderMessage`), `lib/whatsapp/campaign.ts` (`CATEGORIES`, `campaignInputSchema`, `syncParams`, `campaignProblems`, `needsRetest`,
`changeSummary`, `CampaignView`), `lib/whatsapp/names.ts` (`validateSendName`, `nameIdeas`, `tidyName`), `lib/whatsapp/cost.ts` (`DEFAULT_RATES`, `estimateCost`),
`lib/whatsapp/ui.ts`, `lib/imports/parse.ts` (`parsePastedText`, `parseCsvFile`; papaparse, returns `{headers, rows}`), `lib/export/csvCore.ts` is server-ish: do not import it in client code.
Server-only (never import in a `'use client'` file; use `import type` for their types): everything that imports `@/lib/db/client`: `sends.ts`, `campaigns.ts`, `providerConfig.ts`, `access.ts`, `worker.ts`, `knowledge.ts`, `webhook.ts`, `keyCheck.ts`.

## The API (all JSON, all under `/api/whatsapp`, session cookie auth; an error answers `{ error: "plain words" }` with 400/403/404/409/422/429; read the route file and its service for the exact shapes)

| Route | Use |
|---|---|
| `GET /campaigns?archived=1` → `{ campaigns: (CampaignView & {usage:{sends,lastAt}})[], provider: ProviderSummary }` | list |
| `POST /campaigns` body = campaign input → `{ campaign }` 201 | create (a new campaign is "Not tested yet") |
| `GET /campaigns/:id` → `{ campaign: CampaignView, history: [{version,summary,at,by}], provider }` | one |
| `PUT /campaigns/:id` body = campaign input → `{ campaign }` | save (every save is a version; mapping / AiSensy name / key / address changes reset a Ready campaign to Not tested yet) |
| `POST /campaigns/:id/test` body `{ phone, row? }` → `{ ok, status, message, sendId, to }` (200 ok, 422 not) | the Test button: ONE real message to the number typed |
| `POST /campaigns/:id/copy` / `POST /campaigns/:id/archive` (`?restore=1`) / `POST /campaigns/seed` | copy / archive / restore / add the 3 approved campaigns when the list is empty |
| `POST /sends/check` body `{ campaignId | 'mixed', rows: Record<string,string>[], sendAgain: number[] }` → `{ rows: CheckedRowDTO[], summary, cost, notTested: string[], columnsUsed }` | the check step; writes nothing |
| `GET /sends/check-name?name=` → `{ ok, message }` | live name check |
| `POST /sends` body = check body + `{ name, note?, listLabel?, fileName?, columns, scheduledAt? }` → `{ id, name, status, willSend, skipped }` 201 | create and start (409 = name taken; 400 = not tested yet / nothing to send / no key) |
| `GET /sends?q=&campaignId=&status=&tests=show|hide|only&page=&pageSize=` → `{ total, page, pages, sends: [...] }` | list |
| `GET /sends/:id` → send detail (counts, reasons, cost, banner...); poll it every ~3 s while status is SENDING | one send |
| `GET /sends/:id/recipients?filter=all|waiting|handed|failed|skipped|check|attention&q=&page=&pageSize=` | the People table |
| `POST /sends/:id/action` body `{ action: 'pause'|'resume'|'cancel'|'retry-failed'|'send-again', rowIds? }` | actions |
| `PATCH /sends/:id` body `{ name }` / `GET /sends/:id/export` (CSV download) | rename / export |
| `GET /lookup?phone=` → `{ phone, optedOut, messages[] }` | look up one number |
| `GET /opt-outs`, `POST /opt-outs {phone, detail?}`, `DELETE /opt-outs/:id` (Super Admin) | the opted-out list |
| `GET /setup` → `{ provider: ProviderSummary, webhook: {count,lastAt}, optOuts }`; `PUT /setup` settings; `POST /setup/key {key}`; `POST /setup/check-key`; `POST /setup/webhook` → `{ url }` (shown once) | Setup, Super Admin only |

Who may do what: anyone with access sees everything of their workspace and can create/test/send; Setup (key, rates, webhook, removing opt-outs) is **Super Admin only**.
The current user's role is available to a server page via `getOptionalSession()` from `@/lib/auth/session` (`session.role === 'SUPER_ADMIN'`); pass it down as a prop.
Key rules to reflect in the screens: a campaign that was never tested ("Not tested yet") can only send a test; one accepted test makes it Ready; a name is unique per company;
"the exact same message already went to this number" is skipped unless "Send again" is ticked on that row; the first real send must be a test to a number the person types.
