/**
 * Change-only sync between the two MailFlow servers (the laptop and the Linux server) with
 * PostgreSQL logical replication. Only committed inserts, updates and deletes travel, in commit
 * order; nothing is read in bulk after the first seed, and a side that was off simply catches up
 * from where it stopped. Docs: docs/failover-sync-spec.md.
 *
 * One direction at a time: the active server publishes, the standby subscribes. Every function
 * here takes a connected `pg` client for ONE database and does one small thing, so start.mjs and
 * the tests compose them. Names are fixed so both servers agree: publication `mailflow_pub`
 * (the same table list on both), subscription / slot `mailflow_sub`, login role `mailflow_repl`.
 *
 * Not replicated (each server keeps its own): _prisma_migrations and SystemState.
 * TRUNCATE is not published, so nothing wipes the other side by accident.
 */
import { NEVER_COPIED } from './copy-db.mjs';

export const PUBLICATION = 'mailflow_pub';
export const SUBSCRIPTION = 'mailflow_sub';
export const REPL_ROLE = 'mailflow_repl';
/** The slot the new active server creates at the moment it takes over, so that nothing it writes afterwards can be missed by the server that was away. */
export const RETURN_SLOT = 'mailflow_return';

const q = (t) => `"${String(t).replace(/"/g, '""')}"`;
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
const ident = (s) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`unsafe name: ${s}`);
  return s;
};

/** Connection string the subscriber uses to reach the publisher (through the SSH tunnel's loopback end). */
export function connInfo({ host = '127.0.0.1', port, dbname, password, appName = 'mailflow' }) {
  const safe = (v) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  return [
    `host=${host}`, `port=${port}`, `dbname=${safe(dbname)}`, `user=${REPL_ROLE}`, `password=${safe(password)}`,
    'connect_timeout=10', `application_name=${appName}`,
    'keepalives=1', 'keepalives_idle=15', 'keepalives_interval=5', 'keepalives_count=3',
  ].join(' ');
}

/** The tables that are replicated: every public table except the ones each server keeps for itself. */
export async function replicatedTables(c) {
  const { rows } = await c.query(`select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1`);
  return rows.map((r) => r.table_name).filter((t) => !NEVER_COPIED.includes(t));
}

/**
 * Updates and deletes are sent by primary key. A table without one (VerificationToken) uses its
 * unique key instead (all columns NOT NULL), and failing that the whole row. Returns what changed.
 */
export async function ensureReplicaIdentity(c) {
  const { rows } = await c.query(
    `select c.relname as t, c.relreplident as ri,
       (select ic.relname from pg_index i join pg_class ic on ic.oid = i.indexrelid
         where i.indrelid = c.oid and i.indisunique and i.indisvalid and i.indpred is null and i.indexprs is null
           and not exists (select 1 from unnest(i.indkey::int2[]) k join pg_attribute a on a.attrelid = c.oid and a.attnum = k where not a.attnotnull)
         order by i.indnatts, ic.relname limit 1) as idx,
       (select ic.relname from pg_index i join pg_class ic on ic.oid = i.indexrelid where i.indrelid = c.oid and i.indisreplident) as current_idx
     from pg_class c
     where c.relkind = 'r' and c.relnamespace = 'public'::regnamespace and c.relname <> all($1)
       and not exists (select 1 from pg_index i where i.indrelid = c.oid and i.indisprimary)
     order by 1`,
    [NEVER_COPIED],
  );
  const changed = [];
  for (const r of rows) {
    if (r.idx) {
      if (r.ri === 'i' && r.current_idx === r.idx) continue;
      await c.query(`ALTER TABLE ${q(r.t)} REPLICA IDENTITY USING INDEX ${q(r.idx)}`);
      changed.push(`${r.t}: key ${r.idx}`);
    } else if (r.ri !== 'f') {
      await c.query(`ALTER TABLE ${q(r.t)} REPLICA IDENTITY FULL`);
      changed.push(`${r.t}: whole row`);
    }
  }
  return changed;
}

/** Creates the publication, or brings its table list up to date (a new table from a migration joins by itself). Returns true when it changed. */
export async function ensurePublication(c) {
  const tables = await replicatedTables(c);
  if (!tables.length) throw new Error('no tables to replicate (is the schema created?)');
  const list = tables.map(q).join(', ');
  const have = await c.query(`select 1 from pg_publication where pubname = $1`, [PUBLICATION]);
  if (!have.rowCount) {
    await c.query(`CREATE PUBLICATION ${PUBLICATION} FOR TABLE ${list} WITH (publish = 'insert, update, delete')`);
    return true;
  }
  const cur = (await c.query(`select tablename from pg_publication_tables where pubname = $1 and schemaname = 'public' order by 1`, [PUBLICATION])).rows.map((r) => r.tablename);
  if (cur.join('|') === [...tables].sort().join('|')) return false;
  await c.query(`ALTER PUBLICATION ${PUBLICATION} SET TABLE ${list}`);
  return true;
}

/** The login the other server replicates with: may read tables and stream changes, nothing else. */
export async function ensureRole(c, password) {
  await c.query(
    `DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${lit(REPL_ROLE)}) THEN
         CREATE ROLE ${REPL_ROLE} LOGIN REPLICATION BYPASSRLS PASSWORD ${lit(password)};
       ELSE
         ALTER ROLE ${REPL_ROLE} LOGIN REPLICATION BYPASSRLS PASSWORD ${lit(password)};
       END IF;
     END $$`,
  );
  // BYPASSRLS matters: the live tables have row-level security switched on (no policies, a leftover of the old
  // cloud database), and the first copy of a table is an ordinary SELECT, so without it the role sees no rows and
  // the follower "seeds" 61 empty tables without any error.
  await c.query(`GRANT USAGE ON SCHEMA public TO ${REPL_ROLE}`);
  await c.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${REPL_ROLE}`);
  await c.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${REPL_ROLE}`);
}

/** Makes this database ready to be the publisher. */
export async function preparePublisher(c, password) {
  await ensureRole(c, password);
  const identity = await ensureReplicaIdentity(c);
  const publication = await ensurePublication(c);
  return { identity, publicationChanged: publication };
}

/**
 * Empties every replicated table. Only for seeding a standby that is about to copy everything
 * again (copy_data = true needs empty tables); never on the active server.
 */
export async function emptyReplicatedTables(c) {
  const tables = await replicatedTables(c);
  await c.query(`TRUNCATE ${tables.map(q).join(', ')}`);
  return tables.length;
}

/**
 * Subscribes this database to the other server's publication.
 *  - copyData true  : first seed, copies every table once, then follows the changes (tables must be empty).
 *  - copyData false : the data is already the same; follow from the slot's position (createSlot false uses a slot
 *                     created beforehand at the exact switch moment, RETURN_SLOT).
 */
export async function createSubscription(c, { conninfo, copyData, createSlot = true, slotName = SUBSCRIPTION, name = SUBSCRIPTION }) {
  await c.query(
    `CREATE SUBSCRIPTION ${ident(name)} CONNECTION ${lit(conninfo)} PUBLICATION ${PUBLICATION}
     WITH (copy_data = ${copyData ? 'true' : 'false'}, create_slot = ${createSlot ? 'true' : 'false'}, slot_name = ${lit(slotName)})`,
  );
}

/** Picks up tables added to the publication since (run on the standby after its own migration, and after the active server changed the list). */
export async function refreshSubscription(c, name = SUBSCRIPTION) {
  await c.query(`ALTER SUBSCRIPTION ${ident(name)} REFRESH PUBLICATION`);
}

/** Stops following and removes the subscription but LEAVES the slot on the other server (it is still needed for the tail check). */
export async function dropSubscriptionKeepSlot(c, name = SUBSCRIPTION) {
  const have = await c.query(`select 1 from pg_subscription where subname = $1 and subdbid = (select oid from pg_database where datname = current_database())`, [name]);
  if (!have.rowCount) return false;
  await c.query(`ALTER SUBSCRIPTION ${ident(name)} DISABLE`);
  await c.query(`ALTER SUBSCRIPTION ${ident(name)} SET (slot_name = NONE)`);
  await c.query(`DROP SUBSCRIPTION ${ident(name)}`);
  return true;
}

/** Stops following and also removes the slot on the other server (needs the connection to it). */
export async function dropSubscriptionAndSlot(c, name = SUBSCRIPTION) {
  const have = await c.query(`select 1 from pg_subscription where subname = $1 and subdbid = (select oid from pg_database where datname = current_database())`, [name]);
  if (!have.rowCount) return false;
  await c.query(`ALTER SUBSCRIPTION ${ident(name)} DISABLE`);
  await c.query(`DROP SUBSCRIPTION ${ident(name)}`);
  return true;
}

/** Subscriber side: is it running, how long since the publisher last spoke (keep-alives count), and are all tables seeded. */
export async function subscriptionStatus(c, name = SUBSCRIPTION) {
  const sub = (await c.query(`select oid, subenabled from pg_subscription where subname = $1 and subdbid = (select oid from pg_database where datname = current_database())`, [name])).rows[0];
  if (!sub) return { exists: false };
  const st = (
    await c.query(
      `select pid, received_lsn::text received_lsn, latest_end_lsn::text latest_end_lsn,
              extract(epoch from (now() - last_msg_receipt_time))::float as silent_seconds
       from pg_stat_subscription where subid = $1 and relid is null`,
      [sub.oid],
    )
  ).rows[0] ?? {};
  const rel = (await c.query(`select count(*)::int total, count(*) filter (where srsubstate = 'r')::int ready from pg_subscription_rel where srsubid = $1`, [sub.oid])).rows[0];
  // How often the follower failed to apply a change (a stuck change is retried every few seconds and holds everything behind it).
  const errs = (await c.query(`select apply_error_count::int a, sync_error_count::int s from pg_stat_subscription_stats where subid = $1`, [sub.oid])).rows[0];
  return {
    exists: true,
    errorCount: errs ? errs.a + errs.s : 0,
    enabled: sub.subenabled,
    running: Boolean(st.pid),
    silentSeconds: st.silent_seconds ?? null,
    receivedLsn: st.received_lsn ?? null,
    tablesTotal: rel.total,
    tablesReady: rel.ready,
    seeded: rel.total > 0 && rel.total === rel.ready,
  };
}

/** Publisher side: the slot a standby reads from. behindBytes is how much log the standby has not confirmed yet. */
export async function slotStatus(c, slot = SUBSCRIPTION) {
  const { rows } = await c.query(
    `select slot_name, active, wal_status, confirmed_flush_lsn::text confirmed, restart_lsn::text restart,
            pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn)::bigint as behind_bytes,
            pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)::bigint as retained_bytes
     from pg_replication_slots where slot_name = $1`,
    [slot],
  );
  if (!rows[0]) return { exists: false };
  const r = rows[0];
  return { exists: true, active: r.active, walStatus: r.wal_status, behindBytes: Number(r.behind_bytes ?? 0), retainedBytes: Number(r.retained_bytes ?? 0), confirmed: r.confirmed };
}

/** Publisher side: waits until the standby has confirmed everything written so far. Call it after writes have stopped. */
export async function waitCaughtUp(c, slot = SUBSCRIPTION, { timeoutMs = 60_000, pollMs = 250 } = {}) {
  const target = (await c.query(`select pg_current_wal_lsn()::text as lsn`)).rows[0].lsn;
  const started = Date.now();
  for (;;) {
    const { rows } = await c.query(`select confirmed_flush_lsn >= $2::pg_lsn as ok from pg_replication_slots where slot_name = $1`, [slot, target]);
    if (!rows[0]) throw new Error(`slot ${slot} does not exist`);
    if (rows[0].ok) return { ms: Date.now() - started, target };
    if (Date.now() - started > timeoutMs) throw new Error(`standby did not catch up to ${target} within ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/** Creates the slot the other server will follow from; the exact switch moment, so no later change can be missed. */
export async function createReturnSlot(c, slot = RETURN_SLOT) {
  const exists = await c.query(`select 1 from pg_replication_slots where slot_name = $1`, [slot]);
  if (exists.rowCount) await c.query(`select pg_drop_replication_slot($1)`, [slot]);
  const { rows } = await c.query(`select lsn::text from pg_create_logical_replication_slot($1, 'pgoutput')`, [slot]);
  return rows[0].lsn;
}

export async function dropSlot(c, slot) {
  const exists = await c.query(`select 1 from pg_replication_slots where slot_name = $1`, [slot]);
  if (!exists.rowCount) return false;
  await c.query(`select pg_drop_replication_slot($1)`, [slot]);
  return true;
}

/**
 * The tail check, for a server that was the active one and went away: how many row changes does
 * the slot still hold that the other server never confirmed? Zero means the other server has
 * everything. The slot must not be in use. Counts inserts, updates and deletes only.
 */
export async function undeliveredChanges(c, slot = SUBSCRIPTION) {
  const exists = await c.query(`select active from pg_replication_slots where slot_name = $1`, [slot]);
  if (!exists.rowCount) return { slotExists: false, changes: null };
  if (exists.rows[0].active) throw new Error(`slot ${slot} is in use`);
  const { rows } = await c.query(
    `select count(*) filter (where get_byte(data, 0) in (73, 85, 68))::int as changes
     from pg_logical_slot_peek_binary_changes($1, NULL, NULL, 'proto_version', '1', 'publication_names', ${lit(PUBLICATION)})`,
    [slot],
  );
  return { slotExists: true, changes: rows[0].changes };
}
