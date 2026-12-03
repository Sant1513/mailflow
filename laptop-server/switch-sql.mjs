/**
 * The one statement the laptop server uses to change the server switch row (SystemState) in the
 * cloud database. Kept apart from start.mjs so a test can read it: a missing "$" in the
 * placeholders once made every handover fail at its last step, after the whole database had
 * been copied (the switch to the laptop was cancelled by the cloud five minutes later).
 *
 * SystemState's times are stored without a time zone, in UTC (Prisma's convention). They are
 * therefore always written by the database (NOW → now()) and never passed as a JS Date, which
 * would store this laptop's local (IST) wall-clock time instead.
 */
export const NOW = Symbol('now');

/** { text, params } for: set these fields on the row, only where `where` also holds. */
export function stateUpdate(where, fields) {
  const params = [];
  const sets = Object.keys(fields).map((k) => {
    if (fields[k] === NOW) return `"${k}" = now()`;
    params.push(fields[k]);
    return `"${k}" = $${params.length}`;
  });
  return { text: `UPDATE "SystemState" SET ${sets.join(', ')}, "updatedAt" = now() WHERE id = 'main' AND ${where}`, params };
}
