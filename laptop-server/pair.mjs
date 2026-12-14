/**
 * The pairing of the two MailFlow servers, as start.mjs uses it: the restricted SSH tunnel (laptop
 * side) and the change-only sync (replication.mjs). Docs: docs/failover-sync-spec.md.
 *
 * Settings (app.env), all optional; without PAIR_ROLE nothing here runs:
 *   PAIR_ROLE=publisher | subscriber     publisher = the server whose changes are copied (the laptop),
 *                                        subscriber = the server that follows (the Linux server)
 *   PAIR_REPL_PASSWORD=...               login password of the replication role, the same on both servers
 *   PAIR_TUNNEL_TARGET=user@host         laptop only: the server to open the tunnel to
 *   PAIR_TUNNEL_KEY=path                 laptop only: the tunnel-only private key
 *   PAIR_REVERSE_PORT (55433)            on the server: loopback port that leads to the laptop's database
 *   PAIR_FORWARD_PORT (55434)            on the laptop: loopback port that leads to the server's database
 *   PAIR_PEER_DB_PORT (5433)             the server's database port
 *   PAIR_FAILOVER=1                      automatic take-over (failover.mjs): either server may be the active one; needs
 *                                        PAIR_PEER_URL, the other server's public address (https://...)
 *   PAIR_NODE=laptop | server            which one this is (default: the publisher is the laptop, the subscriber the server)
 *
 * Neither database ever listens on anything but 127.0.0.1: the laptop opens ONE outbound SSH
 * tunnel with a key that can only forward those two loopback ports (no shell).
 */
import { spawn } from 'node:child_process';
import pg from 'pg';
import * as R from './replication.mjs';
import { createErrorWatch } from './error-watch.mjs';

const MB = 1024 * 1024;

export function pairConfig(env) {
  const role = String(env.PAIR_ROLE || '').trim();
  if (role !== 'publisher' && role !== 'subscriber') return null;
  const password = String(env.PAIR_REPL_PASSWORD || '').trim();
  if (!password) return { role, error: 'PAIR_REPL_PASSWORD is not set in app.env' };
  const failover = String(env.PAIR_FAILOVER || '') === '1';
  const peerUrl = String(env.PAIR_PEER_URL || '').trim().replace(/\/+$/, '');
  if (failover && !/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$))/.test(peerUrl)) return { role, error: 'PAIR_FAILOVER=1 needs PAIR_PEER_URL (the other server\'s https address) in app.env' };
  const node = String(env.PAIR_NODE || '').trim() || (role === 'publisher' ? 'laptop' : 'server');
  const reversePort = Number(env.PAIR_REVERSE_PORT) || 55433;
  const forwardPort = Number(env.PAIR_FORWARD_PORT) || 55434;
  return {
    role,
    failover,
    peerUrl,
    node,
    // The port this server reaches the OTHER server's database on: the laptop through its forward tunnel end, the server through the reverse one.
    leaderPort: node === 'laptop' ? forwardPort : reversePort,
    password,
    reversePort,
    forwardPort,
    peerDbPort: Number(env.PAIR_PEER_DB_PORT) || 5433,
    tunnelTarget: String(env.PAIR_TUNNEL_TARGET || '').trim(),
    tunnelKey: String(env.PAIR_TUNNEL_KEY || '').trim(),
  };
}

/** Postgres settings both servers need for replication (they take effect at the next database start). */
export function pairPostgresFlags() {
  return [
    '-c', 'wal_level=logical',
    '-c', 'max_slot_wal_keep_size=10GB', // a peer that stays away for weeks cannot fill the disk; it re-seeds instead
    '-c', 'wal_sender_timeout=30s',
    '-c', 'wal_receiver_timeout=30s',
    '-c', 'max_worker_processes=16',
    '-c', 'max_logical_replication_workers=8',
    '-c', 'max_sync_workers_per_subscription=4',
  ];
}

/**
 * Everything start.mjs needs from the pairing, in one object.
 * @param {{cfg: object, log: Function, localUrl: string, dbName: string, pgPort: number, slackDm?: (text: string) => Promise<void>}} o
 */
export function createPair({ cfg, log, localUrl, dbName, pgPort, slackDm }) {
  const url = localUrl.replace(/\?.*$/, '');
  const open = async () => {
    const c = new pg.Client({ connectionString: url });
    c.on('error', () => {});
    await c.connect();
    return c;
  };
  /** A connection to the OTHER server's database through the tunnel (replication login: reads, slots, nothing else). */
  const openLeader = async () => {
    const c = new pg.Client({ host: '127.0.0.1', port: cfg.leaderPort, database: dbName, user: R.REPL_ROLE, password: cfg.password, connectionTimeoutMillis: 6000 });
    c.on('error', () => {});
    await c.connect();
    return c;
  };
  const autoSeed = !cfg.failover; // with automatic take-over the engine decides how a server (re)joins, never a bare seed
  const alerted = new Map();
  const alertOnce = (kind, text) => {
    log(`Warning: ${text}`);
    if (Date.now() - (alerted.get(kind) ?? 0) < 6 * 3600_000) return;
    alerted.set(kind, Date.now());
    slackDm?.(`:warning: ${text}`).catch(() => {});
  };
  const state = { role: cfg.role, following: null, seedProblem: false, slotName: null, lastTickAt: 0, followerConnected: null, behindBytes: null, retainedBytes: null, silentSeconds: null, seeded: null, tablesReady: null, tablesTotal: null, note: '' };
  let tunnel = null;

  // ---------- the tunnel (laptop side) ----------
  function startTunnel() {
    if (tunnel || !cfg.tunnelTarget || !cfg.tunnelKey) return;
    let child = null;
    let stopped = false;
    let delay = 5000;
    let startedAt = 0;
    let lastErr = '';
    let down = false;
    const launch = () => {
      if (stopped) return;
      const args = [
        '-N', '-i', cfg.tunnelKey,
        '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes',
        '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-o', 'ConnectTimeout=20', '-o', 'StrictHostKeyChecking=accept-new',
        // The first copy is mostly text and the laptop sits on Wi-Fi with a slow upload: compressed it ran 40 times faster.
        '-o', 'Compression=yes',
        '-R', `127.0.0.1:${cfg.reversePort}:127.0.0.1:${pgPort}`,
        '-L', `127.0.0.1:${cfg.forwardPort}:127.0.0.1:${cfg.peerDbPort}`,
        cfg.tunnelTarget,
      ];
      startedAt = Date.now();
      try {
        child = spawn('ssh', args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      } catch (err) {
        lastErr = String(err?.message ?? err);
        child = null;
        setTimeout(launch, delay);
        return;
      }
      child.stderr.on('data', (d) => { lastErr = String(d).trim().split(/\r?\n/).pop() || lastErr; });
      child.on('error', (err) => { lastErr = String(err?.message ?? err); });
      child.on('exit', (code) => {
        child = null;
        if (stopped) return;
        if (!down) log(`Tunnel to the other server lost (exit ${code}${lastErr ? `: ${lastErr}` : ''}); retrying.`);
        down = true;
        if (Date.now() - startedAt > 60_000) delay = 5000; // it had been up: start over with short waits
        setTimeout(launch, delay);
        delay = Math.min(delay * 2, 60_000);
      });
      setTimeout(() => {
        if (child && !stopped && Date.now() - startedAt >= 4500) {
          if (down) log('Tunnel to the other server is up again.');
          else if (delay === 5000) log('Tunnel to the other server is up.');
          down = false;
          delay = 5000;
        }
      }, 5000);
    };
    launch();
    tunnel = { stop() { stopped = true; try { child?.kill(); } catch {} } };
  }

  // ---------- publisher side (the active server) ----------
  async function publisherPrepare() {
    const c = await open();
    try {
      const wal = (await c.query('show wal_level')).rows[0].wal_level;
      if (wal !== 'logical') throw new Error(`wal_level is ${wal}, not logical (the database must be restarted with the pairing settings)`);
      const r = await R.preparePublisher(c, cfg.password);
      log(`Sync publisher ready (${(await R.replicatedTables(c)).length} tables${r.identity.length ? `; keys: ${r.identity.join(', ')}` : ''}).`);
    } finally {
      await c.end().catch(() => {});
    }
  }

  let downSince = 0;
  const staleSlots = new Map();
  async function publisherTick() {
    const c = await open();
    try {
      await R.ensureReplicaIdentity(c); // a table a migration added without a primary key needs one before its updates and deletes can be sent
      await R.ensurePublication(c); // a table added by a migration joins the sync
      // The follower's slot is mailflow_sub (the first seed) or mailflow_return (made at a take-over); at most one is in use.
      const slots = [];
      for (const name of [R.SUBSCRIPTION, R.RETURN_SLOT]) slots.push({ name, ...(await R.slotStatus(c, name)) });
      const slot = slots.find((x) => x.exists && x.active) ?? slots.find((x) => x.exists) ?? { exists: false };
      state.slotName = slot.exists ? slot.name : null;
      for (const x of slots) {
        // A slot nobody uses while another one is in use is a leftover of an earlier hand-over: it would hold log files for ever.
        if (x.exists && !x.active && slot.active && x !== slot) {
          if (!staleSlots.has(x.name)) staleSlots.set(x.name, Date.now());
          else if (Date.now() - staleSlots.get(x.name) > 2 * 60_000) { await R.dropSlot(c, x.name); staleSlots.delete(x.name); log(`Sync: removed the unused slot ${x.name}.`); }
        } else staleSlots.delete(x.name);
      }
      state.lastTickAt = Date.now();
      state.followerConnected = Boolean(slot.exists && slot.active);
      state.behindBytes = slot.exists ? slot.behindBytes : null;
      state.retainedBytes = slot.exists ? slot.retainedBytes : null;
      if (state.followerConnected && slot.behindBytes < 4 * MB) {
        await c.query(`update "SystemState" set "lastSyncAt" = now() at time zone 'UTC' where id = 'main'`).catch(() => {});
      }
      if (!state.followerConnected) {
        if (!downSince) downSince = Date.now();
        if (Date.now() - downSince > 10 * 60_000) alertOnce('sync-stopped', `The other server has not followed MailFlow's changes for ${Math.round((Date.now() - downSince) / 60_000)} minutes. Nothing is lost: the changes wait and are sent when it is back.`);
      } else if (downSince) {
        if (Date.now() - downSince > 10 * 60_000) log('The other server is following again.');
        downSince = 0;
      }
      if (slot.exists && slot.retainedBytes > 5 * 1024 * MB) alertOnce('wal-retained', `Changes waiting for the other server take ${(slot.retainedBytes / 1024 / MB).toFixed(1)} GB of disk; if it stays away it will have to be seeded again at 10 GB.`);
    } finally {
      await c.end().catch(() => {});
    }
  }

  // ---------- subscriber side (the standby) ----------
  async function leaderReachable() {
    const c = new pg.Client({ host: '127.0.0.1', port: cfg.leaderPort, database: dbName, user: R.REPL_ROLE, password: cfg.password, connectionTimeoutMillis: 5000 });
    c.on('error', () => {});
    try {
      await c.connect();
      await c.query('select 1');
      return true;
    } catch {
      return false;
    } finally {
      await c.end().catch(() => {});
    }
  }

  /**
   * After a copy: every table the leader has rows in must have most of them here. This catches a copy that moved nothing
   * (the replication role could not see the rows) while everything still reported "seeded". Reads counts only; the
   * leader's role bypasses row-level security, so its counts are the real ones.
   */
  async function checkSeed(c) {
    const leader = new pg.Client({ host: '127.0.0.1', port: cfg.leaderPort, database: dbName, user: R.REPL_ROLE, password: cfg.password, connectionTimeoutMillis: 8000 });
    leader.on('error', () => {});
    await leader.connect();
    try {
      const problems = [];
      let rows = 0;
      const tables = await R.replicatedTables(c);
      for (const t of tables) {
        const id = `"${t.replace(/"/g, '""')}"`;
        const here = Number((await c.query(`select count(*)::bigint n from ${id}`)).rows[0].n);
        const there = Number((await leader.query(`select count(*)::bigint n from ${id}`)).rows[0].n);
        rows += here;
        if (there > 0 && here < there * 0.98 - 20) problems.push(`${t}: ${here} of ${there}`);
      }
      return { tables: tables.length, rows, problems };
    } finally {
      await leader.end().catch(() => {});
    }
  }

  const errorWatch = createErrorWatch(4); // subscriberTick runs every 30 s: 4 rises in a row is about 2 minutes of failing
  let seeding = false;
  let lastRefresh = 0;
  async function subscriberTick() {
    if (seeding) return;
    const c = await open();
    try {
      // The follower applies an update or delete by the same key the leader sends, so its tables need the same
      // replica identity (a table without a primary key, like VerificationToken, would otherwise stop the whole sync).
      const identity = await R.ensureReplicaIdentity(c);
      if (identity.length) log(`Sync: replica identity set (${identity.join(', ')}).`);
      const st = await R.subscriptionStatus(c);
      state.lastTickAt = Date.now();
      state.following = st.exists;
      if (!st.exists) {
        if (!autoSeed) {
          state.followerConnected = null;
          state.seeded = null;
          return; // the failover engine (re)joins this server to the active one
        }
        if (!(await leaderReachable())) {
          if (state.note !== 'waiting-tunnel') log(`Sync: waiting for the tunnel from the other server (port ${cfg.reversePort}).`);
          state.note = 'waiting-tunnel';
          return;
        }
        seeding = true;
        state.note = 'seeding';
        const emptied = await R.emptyReplicatedTables(c);
        log(`Sync: seeding from the other server (${emptied} tables emptied first; this copies everything once and takes several minutes).`);
        await R.createSubscription(c, { conninfo: R.connInfo({ port: cfg.leaderPort, dbname: dbName, password: cfg.password, appName: 'mailflow_follower' }), copyData: true });
        return;
      }
      Object.assign(state, { followerConnected: st.running, silentSeconds: st.silentSeconds, seeded: st.seeded, tablesReady: st.tablesReady, tablesTotal: st.tablesTotal });
      if (state.note === 'seeding' && st.seeded) {
        log(`Sync: seeded (${st.tablesReady} tables); now following changes.`);
        state.note = '';
      }
      if (st.seeded && !state.seedChecked && (await leaderReachable())) {
        state.seedChecked = true; // once per start; a seed that was cut short or copied nothing shows up here
        const r = await checkSeed(c).catch((err) => ({ error: String(err?.message ?? err).slice(0, 160) }));
        if (r.error) { state.seedChecked = false; log(`Sync: seed check could not run (${r.error}).`); }
        else if (r.problems.length) {
          state.seedProblem = true; // the failover engine never lets an incomplete copy take over
          alertOnce('seed-check', `The copy on this server looks incomplete (${r.problems.slice(0, 5).join('; ')}${r.problems.length > 5 ? `; and ${r.problems.length - 5} more` : ''}). Nothing is lost on the other server; this server must be seeded again.`);
        } else {
          state.seedProblem = false;
          log(`Sync: seed checked: ${r.rows} rows in ${r.tables} tables, as many as the other server has.`);
        }
      }
      if (!st.enabled) {
        alertOnce('sub-disabled', 'The sync from the other server is switched off on this server.');
        return;
      }
      // One error is counted every time the link is cut (the other server restarting does it) and the sync then
      // recovers by itself; only a count that keeps rising, check after check, is a real problem worth a message.
      const watch = errorWatch.observe(st.errorCount);
      if (watch.failing) alertOnce('apply-error', `The sync keeps failing to apply changes from the other server (error count ${st.errorCount}, rising for ${watch.streak} checks in a row); the changes behind it are waiting. Check the database log on this server.`);
      else if (watch.rose && watch.streak === 1) log(`Sync: the link to the other server dropped once (error count ${st.errorCount}); alerting only if it keeps failing.`);
      state.errorCount = st.errorCount;
      if (st.seeded && (!st.running || (st.silentSeconds ?? 0) > 120)) {
        if (!downSince) downSince = Date.now();
        if (Date.now() - downSince > 10 * 60_000) alertOnce('sync-stopped', `This server has not heard from the other one for ${Math.round((Date.now() - downSince) / 60_000)} minutes (the tunnel or the other server is down).`);
      } else if (downSince) {
        if (Date.now() - downSince > 10 * 60_000) log('Sync is following again.');
        downSince = 0;
      }
      // A table added to the publication (a migration on the other server) joins here after this server has its own copy of the migration.
      if (st.seeded && Date.now() - lastRefresh > 10 * 60_000) {
        lastRefresh = Date.now();
        await R.refreshSubscription(c).catch((err) => log('Sync: refresh failed:', String(err?.message ?? err).slice(0, 200)));
      }
    } finally {
      seeding = false;
      await c.end().catch(() => {});
    }
  }

  /** After a new subscription (a re-join or a re-seed) the copy is checked again once it has caught up. */
  function resetSeedCheck() {
    state.seedChecked = false;
    state.seedProblem = false;
    state.seeded = null;
    state.following = null;
    seeding = false;
  }

  return {
    state,
    open,
    openLeader,
    resetSeedCheck,
    startTunnel,
    stop() { tunnel?.stop(); },
    publisherPrepare,
    publisherTick,
    subscriberTick,
  };
}
