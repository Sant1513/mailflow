import type { sheets_v4 } from '@googleapis/sheets';
import { columnLetter, quoteSheet } from '@/lib/sheets/plan';
import { REQUIRED_HEADERS, TabError, type Grid, type Tabs } from '@/lib/placementReports/etlRca/build';

/** The four tabs of the placement sheet that ETL RCA reads, and the headers it needs in each (everything else in them is ignored). */
export const ETL_RCA_TABS: { key: keyof Tabs; tab: string }[] = [
  { key: 'etl', tab: 'ETL RCA' },
  { key: 'raw', tab: 'Raw Sheet' },
  { key: 'iit', tab: 'ETL - IIT' },
  { key: 'tickets', tab: 'Tickets Dump' },
];

/**
 * Reads the four tabs through one Google Sheets connection: first only each tab's header row, to find how far right the needed columns go,
 * then each tab from column A to that column. Values come as the sheet shows them (dates as text, numbers as typed). Never writes.
 */
export async function readEtlRcaTabs(sheets: sheets_v4.Sheets, spreadsheetId: string): Promise<Tabs> {
  const heads = await sheets.spreadsheets.values.batchGet({
    spreadsheetId,
    ranges: ETL_RCA_TABS.map((t) => `${quoteSheet(t.tab)}!1:1`),
    valueRenderOption: 'FORMATTED_VALUE',
  });
  const ranges = ETL_RCA_TABS.map((t, i) => {
    const header = ((heads.data.valueRanges?.[i]?.values?.[0] ?? []) as unknown[]).map((h) => String(h ?? '').trim());
    const needed = REQUIRED_HEADERS[t.key];
    const missing = needed.filter((h) => !header.includes(h));
    if (missing.length) throw new TabError(`The "${t.tab}" tab has no column headed ${missing.map((h) => `"${h}"`).join(', ')}. Was a column renamed or moved out of row 1?`);
    const last = Math.max(...needed.map((h) => header.indexOf(h)));
    return `${quoteSheet(t.tab)}!A:${columnLetter(last)}`;
  });
  const res = await sheets.spreadsheets.values.batchGet({ spreadsheetId, ranges, valueRenderOption: 'FORMATTED_VALUE' });
  const out = {} as Tabs;
  ETL_RCA_TABS.forEach((t, i) => {
    out[t.key] = (res.data.valueRanges?.[i]?.values ?? []) as Grid;
  });
  return out;
}
