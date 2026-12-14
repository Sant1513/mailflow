// Liveness check with no database access. The Vercel front door calls it to see whether the server is reachable before
// forwarding a page (middleware.ts), and with two servers (MAILFLOW_UPSTREAMS) to see which one is running MailFlow:
// the app answers "active". The supervisor tells it which server it is and the take-over number (epoch) through
// MAILFLOW_NODE / MAILFLOW_EPOCH; a server that is on standby answers from the supervisor instead (laptop-server/start.mjs).
export const dynamic = 'force-dynamic';

export function GET() {
  const epoch = Number(process.env.MAILFLOW_EPOCH);
  return Response.json(
    { ok: true, at: new Date().toISOString(), node: process.env.MAILFLOW_NODE || null, role: 'active', epoch: Number.isFinite(epoch) ? epoch : 0 },
    { headers: { 'cache-control': 'no-store' } },
  );
}
