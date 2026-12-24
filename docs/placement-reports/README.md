# Placement Reports

A fourth MailFlow product, next to Mail, Sign and WhatsApp Sender. It holds dashboards built from the placement sheets. The first report is
**ETL RCA** (the unplaced pool from the ETL RCA tab). Nothing is published outside MailFlow: the data lives in MailFlow's database and is sent
only to people with access.

## Who sees it

- A Super Admin always has it.
- Anyone else (Admin, Operator or Viewer) only when a Super Admin switches it on for them in **Admin → Users → Placement Reports**. Off by
  default. Every switch is in the audit log (`PLACEMENT_REPORTS_ACCESS_GRANTED` / `_REVOKED`).
- Every page (`app/(app)/placement-reports/layout.tsx`) and API route (`lib/placementReports/access.ts`) checks this on the server. The
  menu only decides what to show.
- Only a Super Admin connects the sheet, imports history or uploads a file (**Data**, `/placement-reports/data`).

## Where the data comes from: the Google Sheet, read live

A Super Admin connects the placement sheet once on the **Data** page: paste the sheet link and pick a Google account already connected to
MailFlow with Sheets access (use "Connect Google Sheets" if none). MailFlow only **reads** the sheet.

| What | How |
| --- | --- |
| Tabs read | `ETL RCA`, `Raw Sheet`, `ETL - IIT`, `Tickets Dump` (`lib/placementReports/etlRca/read.ts`). Columns are found by their header in row 1, so moving a column is fine; a renamed or missing one stops the refresh with a message naming the tab and column, and the report keeps the data it had |
| When it refreshes | Every hour (GitHub Actions `placement-reports` step), every 30 minutes on the laptop server, a daily Vercel backstop, whenever someone presses **Refresh from sheet** in the report (at most one read per two minutes), and when the report is opened with data over 3 hours old |
| What is stored | The newest data file (`PlacementReportSnapshot`, rewritten in place by refreshes, the last five uploads kept) and one record per day (`PlacementReportDay`, about 100 days) |
| Failures | The reason is shown on the Data page and the previous data stays on screen. Two refreshes never run at once (a lock on `PlacementReportSource.refreshingAt`) |

The builder (`lib/placementReports/etlRca/build.ts`) is a pure function from the four tabs and the history to the report's data, with tests in
`tests/placementReports/build.test.ts`. Dates use today in India.

## The daily history

The 7 and 14-day windows, the weekly trend, "days since the last opportunity or interview" and the risk-tier changes compare one day with
another. Each refresh stores every student's running totals (recommendations, opt-ins, opportunities, interviews) and tier for the day; the
report takes differences between days. Until MailFlow has a week of history those figures show as unavailable and the 7 and 14-day windows
are hidden.

To have them from the first day, import the earlier days once on the Data page (**Advanced → Import history files**). The files for
11 Nov to 24 Dec 2026 were generated from the local placement tracking database (4 files). They hold
usernames and counts, so keep them on your own machine.

## How a report is shown

| Part | Where |
| --- | --- |
| Menu item and page | `/placement-reports/<slug>`, listed in `lib/placementReports/reports.ts` and `REPORTS_NAV` in `lib/products.ts` |
| The report itself | Static files in `public/placement-reports/<slug>/` (code only, no data), shown in a same-site frame (`components/placementReports/ReportFrame.tsx`) |
| Its data | `GET /api/placement-reports/<slug>/data`, for people with access only, never cached |
| Connect, refresh, import | `/api/placement-reports/<slug>/source`, `/refresh`, `/history`; the schedule is `/api/cron/placement-reports` |

Inside MailFlow the report follows MailFlow's light or dark theme and writes its filters to MailFlow's address bar, so a copied link opens the
same tab, stack, programme and window.

## Manual upload (fallback)

If the sheet cannot be read, a Super Admin can upload a data file (`asOf` as `YYYY-MM-DD` and a non-empty `students` list, each with `u`
and `stack`; under 4 MB). It is checked, then shown at once; the next successful refresh replaces it.

## Adding another report

1. Put its page in `public/placement-reports/<slug>/index.html` and make it read `/api/placement-reports/<slug>/data`.
2. Add it to `PLACEMENT_REPORTS` in `lib/placementReports/reports.ts` and to `REPORTS_NAV` in `lib/products.ts` (above Data).
3. Give it a builder like `etlRca/build.ts` and call it from `refresh.ts` (the refresh is written for ETL RCA today).

## Database

Four new tables (`prisma/migrations/20261224100000_placement_reports`): `PlacementReportAccess` (who has it switched on),
`PlacementReportSnapshot` (the data), `PlacementReportSource` (the connected sheet) and `PlacementReportDay` (the daily history). Nothing
existing changes.
