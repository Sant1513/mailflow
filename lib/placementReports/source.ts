import { prisma } from '@/lib/db/client';
import { audit } from '@/lib/audit/log';
import type { AppSession } from '@/lib/auth/session';
import { hasSheetsScope, inspectSpreadsheet, explainSheetsError } from '@/lib/sheets/sync';
import { spreadsheetIdFromUrl } from '@/lib/sheets/plan';
import { PlacementReportError } from '@/lib/placementReports/errors';
import { placementReport } from '@/lib/placementReports/reports';
import { ETL_RCA_TABS } from '@/lib/placementReports/etlRca/read';

export interface SourceInfo {
  spreadsheetId: string;
  spreadsheetTitle: string;
  accountEmail: string | null;
  connectedAt: Date;
  lastRefreshAt: Date | null;
  lastError: string | null;
}

/** Google accounts of this company that have given MailFlow Sheets access, for the connect form's dropdown. */
export async function sheetsAccounts(organizationId: string): Promise<{ id: string; email: string; owner: string }[]> {
  const rows = await prisma.emailProviderAccount.findMany({
    where: { organizationId, provider: 'GMAIL', status: 'CONNECTED' },
    select: { id: true, emailAddress: true, scope: true, user: { select: { name: true, email: true } } },
    orderBy: { emailAddress: 'asc' },
  });
  return rows.filter((r) => hasSheetsScope(r.scope)).map((r) => ({ id: r.id, email: r.emailAddress, owner: r.user.name || r.user.email }));
}

export async function getSource(organizationId: string, slug: string): Promise<SourceInfo | null> {
  const row = await prisma.placementReportSource.findUnique({ where: { organizationId_report: { organizationId, report: slug } } });
  if (!row) return null;
  const account = await prisma.emailProviderAccount.findUnique({ where: { id: row.accountId }, select: { emailAddress: true } });
  return { spreadsheetId: row.spreadsheetId, spreadsheetTitle: row.spreadsheetTitle, accountEmail: account?.emailAddress ?? null, connectedAt: row.connectedAt, lastRefreshAt: row.lastRefreshAt, lastError: row.lastError };
}

/**
 * Connects a report to its Google Sheet: checks the link, that the chosen Google account (of this company, with Sheets access) can open it, and
 * that it has the tabs the report reads. Super Admin only; audited. The first refresh is run by the caller.
 */
export async function connectSource(session: AppSession, slug: string, url: string, accountId: string): Promise<SourceInfo> {
  const report = placementReport(slug);
  if (!report) throw new PlacementReportError('No such report.', 404);
  if (report.kind !== 'sheet') throw new PlacementReportError('This report reads Metabase, not a Google Sheet.', 409);
  const spreadsheetId = spreadsheetIdFromUrl(url);
  if (!spreadsheetId) throw new PlacementReportError('Paste a Google Sheets link (docs.google.com/spreadsheets/d/…).');
  const account = await prisma.emailProviderAccount.findUnique({ where: { id: accountId }, select: { id: true, organizationId: true, scope: true, status: true } });
  if (!account || account.organizationId !== session.organizationId) throw new PlacementReportError('That Google account was not found.', 404);
  if (account.status !== 'CONNECTED' || !hasSheetsScope(account.scope)) throw new PlacementReportError('That Google account has not given Sheets access. Use "Connect Google Sheets" first.', 409);
  let title = '';
  try {
    const info = await inspectSpreadsheet(accountId, spreadsheetId);
    title = info.title;
    const missing = ETL_RCA_TABS.filter((t) => !info.tabs.includes(t.tab)).map((t) => `"${t.tab}"`);
    if (missing.length) throw new PlacementReportError(`The spreadsheet has no tab named ${missing.join(', ')}.`);
  } catch (err) {
    if (err instanceof PlacementReportError) throw err;
    throw new PlacementReportError(explainSheetsError(err));
  }
  await prisma.placementReportSource.upsert({
    where: { organizationId_report: { organizationId: session.organizationId, report: slug } },
    update: { spreadsheetId, spreadsheetTitle: title, accountId, connectedById: session.userId, connectedAt: new Date(), lastError: null, refreshingAt: null },
    create: { organizationId: session.organizationId, report: slug, spreadsheetId, spreadsheetTitle: title, accountId, connectedById: session.userId },
  });
  await audit(session, 'PLACEMENT_REPORT_SOURCE_CONNECTED', { targetType: 'PlacementReportSource', targetId: slug, metadata: { report: slug, spreadsheetId, accountId } });
  return (await getSource(session.organizationId, slug))!;
}

/** Disconnects the sheet: the report keeps the last data it has but no longer refreshes. */
export async function disconnectSource(session: AppSession, slug: string): Promise<void> {
  if (!placementReport(slug)) throw new PlacementReportError('No such report.', 404);
  await prisma.placementReportSource.deleteMany({ where: { organizationId: session.organizationId, report: slug } });
  await audit(session, 'PLACEMENT_REPORT_SOURCE_DISCONNECTED', { targetType: 'PlacementReportSource', targetId: slug, metadata: { report: slug } });
}
