/**
 * CSV downloads (opened / not-opened exports, the drill, suppressions, signing, RSVP). The writing itself
 * (cells, the formula guard, the "first N of M" notice) lives in csvCore.ts so browser code can share it;
 * this file adds the Next.js response helpers.
 */
import { NextResponse } from 'next/server';
import { csvCapText } from '@/lib/export/csvCore';

export * from '@/lib/export/csvCore';

/** A safe file name from a send's name: "Dec Drive Invite - opened.csv". */
export function csvFileName(name: string, suffix: string): string {
  const base = name.replace(/[^\p{L}\p{N} ._-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'export';
  return `${base} - ${suffix}.csv`;
}

/** `cap` (rows in the file, rows that exist) adds X-Export-* headers when the file is only part of the list. */
export function csvResponse(body: string, fileName: string, cap?: { shown: number; total: number | null }): NextResponse {
  const partial = cap ? csvCapText(cap.shown, cap.total) : null;
  return new NextResponse(body, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${fileName.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'Cache-Control': 'no-store',
      ...(cap ? { 'X-Export-Rows': String(cap.shown), 'X-Export-Total': cap.total === null ? 'unknown' : String(cap.total), 'X-Export-Partial': partial ? '1' : '0' } : {}),
    },
  });
}

export type OpenFilter = 'all' | 'opened' | 'not_opened';
export function parseOpenFilter(v: string | null): OpenFilter {
  return v === 'opened' || v === 'not_opened' ? v : 'all';
}
export const FILTER_LABEL: Record<OpenFilter, string> = { all: 'all', opened: 'opened', not_opened: 'not opened' };
