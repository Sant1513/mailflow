import { NextResponse } from 'next/server';
import { withErrorHandling } from '@/lib/api/respond';

/** An error with words for people and the HTTP status that fits (400 wrong input, 404 not found, 409 not allowed now). */
export class WhatsAppError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

/** Wraps a WhatsApp route: our own errors become their status with their words; auth, validation and the rest go through the app's usual handler. */
export function whatsappRoute(handler: (req: Request, ctx: { params: Record<string, string> }) => Promise<NextResponse>) {
  return withErrorHandling(async (req, ctx) => {
    try {
      return await handler(req, ctx);
    } catch (err) {
      if (err instanceof WhatsAppError) return NextResponse.json({ error: err.message }, { status: err.status });
      throw err;
    }
  });
}

/** The JSON body of a request; a body that is not JSON is a plain 400. */
export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new WhatsAppError('The request body must be JSON.');
  }
}
