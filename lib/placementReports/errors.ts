import { NextResponse } from 'next/server';
import { withErrorHandling } from '@/lib/api/respond';

/** An error with words for people and the HTTP status that fits (400 wrong input, 404 not found, 409 not allowed now, 413 too large). */
export class PlacementReportError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

/** Wraps a Placement Reports route: our own errors become their status with their words; auth and the rest go through the app's usual handler. */
export function placementReportsRoute(handler: (req: Request, ctx: { params: Record<string, string> }) => Promise<Response>) {
  return withErrorHandling(async (req, ctx) => {
    try {
      return (await handler(req, ctx)) as NextResponse;
    } catch (err) {
      if (err instanceof PlacementReportError) return NextResponse.json({ error: err.message }, { status: err.status });
      throw err;
    }
  });
}
