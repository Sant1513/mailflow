/**
 * Automatic take-over between the laptop and the Oracle server: the engine that gathers what each server can see,
 * asks failover-logic.mjs what to do, and carries it out (stop serving, take over, rejoin, hand MailFlow back).
 * Docs: docs/failover-sync-spec.md, "Phase 2". Switched on by PAIR_FAILOVER=1 in app.env on BOTH servers; without it
 * none of this runs and the servers behave as before.
 *
 * Every decision is in failover-logic.mjs (pure, simulated with random outages in tests/system/failoverLogic.test.ts).
 * This file only does the I/O: pings, the database steps of each move, the role file, and the messages.
 *
 * Moves (S = the Oracle server, L = the laptop):
 *   promote   S stops following L, opens a slot for L at that exact moment, writes epoch+1 to the ledger, starts the app.
 *   rejoin    L (back after an outage, S active) checks that S has everything L wrote (the slot tail), then follows S from
 *             the slot S made at its take-over; if L wrote something S never got, L keeps a full backup first and re-seeds.
 *   handback  S stops the app, writes a marker row (its last write), waits until L has it, L takes over (own slot, epoch+2),
 *             and S follows L again. If L does not take over in time, S starts serving again.
 *   resume    a server that was serving, or the laptop at its start, serves again when the other is not.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import * as R from './replication.mjs';
import * as F from './failover-logic.mjs';

const OWN_SLOTS = [R.RETURN_SLOT, R.SUBSCRIPTION];

/** What a /api/ping answer means (the same rules as lib/system/frontDoor.ts interpretPing). */
export function interpretPing(status, body) {
  if (status !== 200 || !body || typeof body !== 'object') return { reachable: false };
  const role = typeof body.role === 'string' ? body.role : body.standby === true ? 'standby' : 'active';
  if (!['active', 'standby', 'claiming', 'switching'].includes(role)) return { reachable: false };
  return { reachable: true, role, epoch: Number.isFinite(Number(body.epoch)) ? Number(body.epoch) : 0, node: body.node ?? null };
}

/** "laptop:active:2,server:standby:2" from the front door's x-mailflow-upstreams header. */
export function parseUpstreamsHeader(value) {
  if (!value) return null;
  const out = {};
  for (const part of String(value).split(',')) {
    const [label, state, epoch] = part.split(':');
    if (!label || !['active', 'standby', 'claiming', 'switching', 'down'].includes(state)) continue;
    out[label] = { state, epoch: Number(epoch) || 0 };
  }
  return Object.keys(out).length ? out : null;
}

/**
 * @param {object} o
 * @param {'laptop'|'server'} o.me
 * @param {object} o.cfg          failoverConfig(env)
 * @param {object} o.pair         createPair(...) result
 * @param {object} o.pairCfg      pairConfig(env)
 * @param {Function} o.log
 * @param {(text: string) => Promise<void>} [o.slackDm]
 * @param {string} o.dataDir      where role.json lives
 * @param {string} o.publicUrl    the Vercel address people use (the front door)
 * @param {string} o.peerUrl      the other server's own public address
 * @param {string} o.dbName
 * @param {{activate: (epoch: number) => Promise<boolean>, deactivate: () => Promise<void>, backup: (label: string) => Promise<void>, wantApp?: () => boolean}} o.hooks
 */
export function createFailover({ me, cfg, pair, pairCfg, log, slackDm, dataDir, publicUrl, peerUrl, dbName, hooks }) {
  const peer = F.otherNode(me);
  const ROLE_FILE = path.join(dataDir, 'role.json');
  const readRole = () => { try { return JSON.parse(fs.readFileSync(ROLE_FILE, 'utf8')); } catch { return {}; } };
  const saved = readRole();
  let st = F.initialState({ me, wasActive: saved.role === 'active', epoch: Number(saved.epoch) || 1, now: Date.now(), lastLeaseAt: Number(saved.lastLeaseAt) || 0, inSync: saved.inSync !== false });
  let lastPersist = 0;
  let persisted = '';
  function persist(force = false) {
    const body = JSON.stringify({ node: me, role: st.role, epoch: st.epoch, inSync: st.inSync, lastLeaseAt: st.lastLeaseAt });
    if (!force && body === persisted && Date.now() - lastPersist < 60_000) return;
    try { fs.writeFileSync(ROLE_FILE, body); persisted = body; lastPersist = Date.now(); } catch (err) { log('Failover: could not write role.json:', String(err?.message ?? err)); }
  }

  const alerted = new Map();
  function alert(kind, text, { force = false } = {}) {
    log(`Failover: ${text}`);
    if (!force && Date.now() - (alerted.get(kind) ?? 0) < 10 * 60_000) return;
    alerted.set(kind, Date.now());
    slackDm?.(`:rotating_light: ${text}`).catch(() => {});
  }

  // ---------- what this server can see ----------
  async function getJson(url, ms) {
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(ms) });
    const body = await res.json().catch(() => null);
    return { res, body };
  }

  async function pingPeer() {
    try {
      const { res, body } = await getJson(`${peerUrl}/api/ping`, 6000);
      return interpretPing(res.status, body);
    } catch {
      return { reachable: false };
    }
  }

  /** GET <the public address>/api/ping through the front door: who it forwards to, and what it sees of each server. */
  async function lookVercel() {
    const at = Date.now();
    try {
      const { res, body } = await getJson(`${publicUrl}/api/ping?watchdog=${at}`, 10_000);
      const upstreams = parseUpstreamsHeader(res.headers.get('x-mailflow-upstreams'));
      if (upstreams) return { reachable: true, proven: true, at, upstreams };
      // An older front door (it only forwards to one server): all we learn is who answered.
      const p = interpretPing(res.status, body);
      if (p.reachable && body?.node) return { reachable: true, proven: false, at, upstreams: { [body.node]: { state: p.role, epoch: p.epoch } } };
    } catch {
      /* unreachable */
    }
    return { reachable: false, proven: false, at, upstreams: {} };
  }

  let lastLook = null;
  let forceLook = true;
  async function vercelObservation(now) {
    const due = !lastLook || forceLook || now - lastLook.at >= F.lookIntervalMs(st, cfg);
    if (due) {
      lastLook = await lookVercel();
      forceLook = false;
    }
    // A look older than four minutes says nothing about now.
    if (now - lastLook.at > 240_000) return { reachable: false, proven: false, at: lastLook.at, upstreams: {} };
    return lastLook;
  }

  async function openDb() {
    return pair.open();
  }

  /** The highest take-over number in this server's copy of the ledger, who holds it, and a hand-back announced to this node. */
  async function readLedger(c) {
    try {
      const top = (await c.query(`select epoch, node from "ServerEpoch" where kind <> 'handover' order by epoch desc, "createdAt" desc limit 1`)).rows[0];
      const marker = (
        await c.query(
          `select epoch from "ServerEpoch" where kind = 'handover' and node = $1 and extract(epoch from (now() at time zone 'UTC' - "createdAt")) < $2 order by epoch desc limit 1`,
          [me, cfg.handoverMaxMs / 1000],
        )
      ).rows[0];
      return { epoch: top?.epoch ?? 0, node: top?.node ?? null, handover: marker?.epoch ?? null };
    } catch {
      return { epoch: 0, node: null, handover: null };
    }
  }

  async function insertLedger(c, { epoch, node, kind, note }) {
    await c.query(`insert into "ServerEpoch" (id, epoch, node, kind, note, "createdAt") values ($1, $2, $3, $4, $5, now() at time zone 'UTC')`, [randomUUID(), epoch, node, kind, note ?? null]);
  }

  /** Has this server fully received what the other (stopped) server wrote? Only asked when it would decide a resume. */
  async function caughtUp(c, ledger) {
    const sub = await R.subscriptionStatus(c);
    if (!sub.exists) return ledger.node !== peer; // never following: only fine if the other server never led since
    if (!sub.running) return false;
    let leader;
    try {
      leader = await pair.openLeader();
      const slot = (await leader.query(`select slot_name from pg_replication_slots where slot_name = any($1) and active order by slot_name`, [OWN_SLOTS])).rows[0]?.slot_name;
      if (!slot) return false;
      await R.waitCaughtUp(leader, slot, { timeoutMs: 8000, pollMs: 300 });
      return true;
    } catch {
      return false;
    } finally {
      await leader?.end().catch(() => {});
    }
  }

  let lagOkSince = null;
  async function gather(now) {
    const c = await openDb();
    try {
      const ledger = await readLedger(c);
      const [vercel, peerPing] = await Promise.all([vercelObservation(now), pingPeer()]);
      const obs = { now, vercel, peerPing, ledgerEpoch: ledger.epoch, handoverEpoch: ledger.handover, ready: true };
      const ps = pair.state;
      if (st.role === 'standby') {
        // Is this copy complete enough to serve from? A follower must have finished its seed and passed the check.
        obs.ready = ps.following ? ps.seeded === true && ps.seedChecked === true && !ps.seedProblem : st.inSync;
        if (ps.following && obs.ready && !st.inSync) st = { ...st, inSync: true };
        if (st.canResume && peerPing.reachable && peerPing.role === 'standby') obs.caughtUp = await caughtUp(c, ledger);
      } else {
        obs.followerConnected = ps.followerConnected === true;
        const ok = obs.followerConnected && (ps.behindBytes ?? Infinity) < cfg.handbackLagBytes;
        if (ok) lagOkSince ??= now;
        else lagOkSince = null;
        obs.followerLagOkMs = lagOkSince ? now - lagOkSince : 0;
      }
      return { obs, ledger };
    } finally {
      await c.end().catch(() => {});
    }
  }

  // ---------- database steps ----------
  async function ownSlots(c) {
    return (await c.query(`select slot_name, active from pg_replication_slots where slot_name = any($1)`, [OWN_SLOTS])).rows;
  }
  async function dropOwnSlots(c) {
    for (const s of await ownSlots(c)) await R.dropSlot(c, s.slot_name);
  }
  const conninfo = (appName = 'mailflow_follower') => R.connInfo({ port: pairCfg.leaderPort, dbname: dbName, password: pairCfg.password, appName });

  /** Is Vercel able to reach this server, and does nobody else serve? The last look before any move. */
  async function preflight(what) {
    const look = await lookVercel();
    lastLook = look;
    const mine = look.upstreams?.[me]?.state;
    const others = Object.entries(look.upstreams ?? {}).filter(([k]) => k !== me);
    const peerD = await pingPeer();
    if (!look.reachable) return `${what}: Vercel could not be reached`;
    if (!['standby', 'claiming'].includes(mine)) return `${what}: Vercel does not see this server as ready (${mine ?? 'unknown'})`;
    if (others.some(([, v]) => v.state === 'active') || (peerD.reachable && peerD.role === 'active')) return `${what}: the other server is active`;
    return null;
  }

  async function doPromote(epoch) {
    const why = await preflight('take-over');
    if (why) { log(`Failover: take-over cancelled (${why}).`); st = F.onClaimFailed(st); return; }
    alert('promote', `This server (${me}) is taking over MailFlow: the other server has not been serving for ${Math.round(cfg.promoteAfterMs / 60_000)} minutes. Epoch ${epoch}.`, { force: true });
    const c = await openDb();
    try {
      await R.dropSubscriptionKeepSlot(c); // stop following; the other server's slot stays for its tail check
      await R.createReturnSlot(c, R.RETURN_SLOT); // from this exact moment every change is kept for the other server
      await R.preparePublisher(c, pairCfg.password);
      await insertLedger(c, { epoch, node: me, kind: 'failover', note: 'the other server stopped serving' });
    } catch (err) {
      alert('promote-failed', `The take-over could not start (${String(err?.message ?? err).slice(0, 200)}). MailFlow is still off; will try again.`, { force: true });
      st = F.onClaimFailed(st);
      return;
    } finally {
      await c.end().catch(() => {});
    }
    pair.resetSeedCheck();
    st = { ...st, epoch };
    persist(true);
    const up = await hooks.activate(epoch);
    st = F.onPromoted(st, Date.now(), epoch, cfg);
    forceLook = true;
    persist(true);
    if (!up) alert('app-start', 'The app did not come up after the take-over; it keeps trying.', { force: true });
  }

  /** The laptop at its start, or a server that was serving: serve again because the other one is not. */
  async function doResume() {
    const why = await preflight('resume');
    if (why) { log(`Failover: resume cancelled (${why}).`); st = F.onClaimFailed(st); return; }
    const c = await openDb();
    let epoch = st.epoch;
    try {
      const sub = await R.subscriptionStatus(c);
      const top = await readLedger(c);
      epoch = Math.max(epoch, top.epoch);
      if (sub.exists) {
        // This server was following the other one, which has stopped and (checked just before) handed over everything it wrote.
        await R.dropSubscriptionKeepSlot(c);
        await dropOwnSlots(c);
        await R.createReturnSlot(c, R.RETURN_SLOT);
        epoch = Math.max(epoch, top.epoch) + 1;
        await R.preparePublisher(c, pairCfg.password);
        await insertLedger(c, { epoch, node: me, kind: 'failback', note: 'the other server stopped; this one serves again' });
      } else {
        // Never followed: the slot for the other server (made when it was seeded, or at this server's take-over) is kept as it is.
        if (!(await ownSlots(c)).length) await R.createReturnSlot(c, R.RETURN_SLOT);
        await R.preparePublisher(c, pairCfg.password);
        if (top.node && top.node !== me) {
          // The other server led last and this copy never followed it (it was unreachable for long): its newest work may be missing here.
          epoch = top.epoch + 1;
          await insertLedger(c, { epoch, node: me, kind: 'failback', note: 'resumed without having followed the other server' });
          alert('resume-fork', `This server (${me}) is serving again without having followed the other one while it was in charge; anything the other server wrote in that time stays on it (it is kept as a backup when it re-seeds).`, { force: true });
        }
      }
    } catch (err) {
      alert('resume-failed', `Resuming MailFlow failed at the database step (${String(err?.message ?? err).slice(0, 200)}); will try again.`, { force: true });
      st = F.onClaimFailed(st);
      return;
    } finally {
      await c.end().catch(() => {});
    }
    pair.resetSeedCheck();
    st = { ...st, epoch };
    persist(true);
    const up = await hooks.activate(epoch);
    st = { ...F.onResumed(st, Date.now(), cfg), epoch };
    forceLook = true;
    persist(true);
    alert('resumed', `MailFlow is serving from this server (${me}) again (epoch ${epoch}).`);
    if (!up) alert('app-start', 'The app did not come up; it keeps trying.', { force: true });
  }

  /** The laptop: the server announced a hand-back (its last write) and stopped; take MailFlow over. */
  async function doTakeover(epoch) {
    const c = await openDb();
    try {
      const sub = await R.subscriptionStatus(c);
      if (sub.exists) {
        try { await R.dropSubscriptionAndSlot(c); } catch { await R.dropSubscriptionKeepSlot(c); } // the other server removes a leftover slot itself
      }
      await dropOwnSlots(c);
      await R.createReturnSlot(c, R.RETURN_SLOT); // fresh: everything the other server wrote is already here
      await R.preparePublisher(c, pairCfg.password);
      await insertLedger(c, { epoch, node: me, kind: 'failback', note: 'MailFlow handed back by the other server' });
    } catch (err) {
      alert('takeover-failed', `Taking MailFlow back failed at the database step (${String(err?.message ?? err).slice(0, 200)}); the other server will start serving again.`, { force: true });
      st = F.onClaimFailed(st);
      return;
    } finally {
      await c.end().catch(() => {});
    }
    pair.resetSeedCheck();
    st = { ...st, epoch };
    persist(true);
    const up = await hooks.activate(epoch);
    st = F.onHandedTo(st, Date.now(), epoch, cfg);
    forceLook = true;
    persist(true);
    alert('handed-to', `MailFlow is back on this server (${me}) (epoch ${epoch}), handed over by the other server; nothing was lost.`, { force: true });
    if (!up) alert('app-start', 'The app did not come up; it keeps trying.', { force: true });
  }

  /** The server: give MailFlow back to the laptop (quiet first, marker, wait for it, then follow it). */
  async function doHandback() {
    const epoch = st.epoch + 1;
    const started = Date.now();
    alert('handback', `The laptop is back and in step: handing MailFlow back to it (epoch ${epoch}). MailFlow pauses for a minute or two.`, { force: true });
    await hooks.deactivate(); // app and jobs off; this server answers "switching" now (the handover flag is set)
    forceLook = true;
    const c = await openDb();
    let done = false;
    try {
      await insertLedger(c, { epoch, node: peer, kind: 'handover', note: 'last write of the server before it hands MailFlow back' });
      const slot = (await ownSlots(c)).find((s) => s.active)?.slot_name;
      if (slot) await R.waitCaughtUp(c, slot, { timeoutMs: 120_000, pollMs: 300 });
      // Wait for the laptop to take over (it sees the marker through the sync).
      const deadline = started + cfg.handoverMaxMs;
      let claimingSince = null;
      for (;;) {
        const p = await pingPeer();
        if (p.reachable && p.role === 'active' && p.epoch >= epoch) { done = true; break; }
        if (p.reachable && p.role === 'claiming') claimingSince ??= Date.now();
        else claimingSince = null;
        const limit = claimingSince ? Math.max(deadline, claimingSince + 120_000) : deadline; // never undo while the laptop is mid-take-over
        if (Date.now() > Math.min(limit, deadline + 180_000)) break;
        await new Promise((r) => setTimeout(r, 3000));
      }
      if (done) {
        // Follow the laptop from the slot it made at its take-over; drop this server's own (now unused) slots.
        await dropOwnSlots(c).catch(() => {});
        await R.createSubscription(c, { conninfo: conninfo(), copyData: false, createSlot: false, slotName: R.RETURN_SLOT });
      }
    } catch (err) {
      log('Failover: hand-back step failed:', String(err?.message ?? err).slice(0, 300));
      const p = await pingPeer();
      if (p.reachable && p.role === 'active' && p.epoch >= epoch) {
        // The laptop did take over; only this server's own follow step failed: the next round rejoins it.
        done = true;
      }
    } finally {
      await c.end().catch(() => {});
    }
    pair.resetSeedCheck();
    if (done) {
      st = F.onHandedBack(st, Date.now());
      st = { ...st, epoch };
      persist(true);
      forceLook = true;
      alert('handback-done', `MailFlow is back on the laptop (epoch ${epoch}). This server follows it again.`, { force: true });
      return;
    }
    // The laptop did not take over in time: this server serves again, with a newer epoch so a late laptop steps aside.
    const retake = epoch + 1;
    const c2 = await openDb();
    try {
      await insertLedger(c2, { epoch: retake, node: me, kind: 'failover', note: 'the hand-back did not complete; this server serves again' });
    } finally {
      await c2.end().catch(() => {});
    }
    await hooks.activate(retake);
    st = { ...F.onHandbackFailed(st, Date.now(), cfg), epoch: retake };
    persist(true);
    forceLook = true;
    alert('handback-failed', `The hand-back to the laptop did not complete in time; this server serves MailFlow again (epoch ${retake}). Nothing is lost.`, { force: true });
  }

  /** True when none of the replicated tables has a row (a server that was just installed). */
  async function isEmptyCopy(c) {
    for (const t of await R.replicatedTables(c)) {
      if ((await c.query(`select exists(select 1 from "${t.replace(/"/g, '""')}") as e`)).rows[0].e) return false;
    }
    return true;
  }

  /** Follow the active server after being away or fenced: verify nothing of ours is missing there, then follow (or re-seed). */
  let rejoining = false;
  let lastRejoinNote = '';
  async function rejoin() {
    if (rejoining) return;
    rejoining = true;
    const note = (text) => { if (text !== lastRejoinNote) { log(`Failover: ${text}`); lastRejoinNote = text; } };
    let c;
    let leader;
    try {
      c = await openDb();
      const sub = await R.subscriptionStatus(c);
      if (sub.exists) { pair.state.following = true; return; } // already following
      try {
        leader = await pair.openLeader();
      } catch {
        note('waiting for the tunnel to the other server before this server can follow it');
        return;
      }
      const mine = await ownSlots(c);
      if (mine.some((s) => s.active)) { note('the other server is still reading from this one; waiting'); return; }
      // The other server read from exactly one of this server's slots, and that one is the furthest ahead: an unused leftover
      // slot (made while the other server had not been seeded yet) still holds changes the other server did receive through its own.
      const tails = [];
      for (const s of mine) tails.push((await R.undeliveredChanges(c, s.slot_name)).changes ?? 0);
      const tail = tails.length ? Math.min(...tails) : 0;
      if (tail > 0) log(`Failover: undelivered changes per slot: ${mine.map((s, i) => `${s.slot_name}=${tails[i]}`).join(', ')}`);
      const theirs = (await leader.query(`select slot_name, active, wal_status from pg_replication_slots where slot_name = any($1)`, [OWN_SLOTS])).rows.filter((s) => !s.active && s.wal_status !== 'lost');
      const slot = theirs.find((s) => s.slot_name === R.RETURN_SLOT) ?? theirs.find((s) => s.slot_name === R.SUBSCRIPTION);
      if (mine.length && tail === 0 && slot) {
        for (const s of mine) await R.dropSlot(c, s.slot_name);
        await R.createSubscription(c, { conninfo: conninfo(), copyData: false, createSlot: false, slotName: slot.slot_name });
        pair.resetSeedCheck();
        pair.state.following = true;
        note(`now following the other server (nothing of this server's was missing there; slot ${slot.slot_name})`);
        return;
      }
      // A brand-new server has nothing to lose: copy everything without ceremony.
      if (await isEmptyCopy(c)) {
        log('Failover: this server has no data yet; copying everything from the other server.');
        for (const s of mine) await R.dropSlot(c, s.slot_name);
        await R.createSubscription(c, { conninfo: conninfo(), copyData: true });
        pair.resetSeedCheck();
        pair.state.following = true;
        return;
      }
      // Something this server wrote never reached the other one (or there is no way to tell): keep a full backup, then copy everything.
      const reason = !mine.length ? 'this server has no record of what the other one received' : tail > 0 ? `${tail} changes written here never reached the other server` : 'the other server has no slot to follow from';
      alert('reseed', `This server (${me}) must copy everything from the other one again (${reason}). A full backup of this server's data is taken first; nothing on the other server changes.`, { force: true });
      st = { ...st, inSync: false };
      persist(true);
      await hooks.backup(`pre-reseed-${new Date().toISOString().replace(/[:.]/g, '-')}`); // throws on failure: nothing is emptied without a backup
      for (const s of mine) await R.dropSlot(c, s.slot_name);
      const emptied = await R.emptyReplicatedTables(c);
      log(`Failover: copying everything from the other server (${emptied} tables emptied first; takes several minutes).`);
      await R.createSubscription(c, { conninfo: conninfo(), copyData: true });
      pair.resetSeedCheck();
      pair.state.following = true;
    } catch (err) {
      note(`could not join the other server yet (${String(err?.message ?? err).slice(0, 200)})`);
    } finally {
      await leader?.end().catch(() => {});
      await c?.end().catch(() => {});
      rejoining = false;
    }
  }

  // ---------- the loop ----------
  let busy = false;
  let lastSync = 0;
  let timer = null;
  let guard = null;
  let stopped = false;

  async function execute(cmd) {
    switch (cmd.type) {
      case 'fence':
        alert('fence', `This server (${me}) stopped serving MailFlow: ${cmd.why}.`);
        await hooks.deactivate();
        forceLook = true;
        persist(true);
        break;
      case 'claim':
        forceLook = true; // a take-over acts only on a look at Vercel taken after it was announced
        break;
      case 'follow':
        await rejoin();
        break;
      case 'promote':
        await doPromote(cmd.epoch);
        break;
      case 'resume':
        await doResume();
        break;
      case 'takeover':
        await doTakeover(cmd.epoch);
        break;
      case 'handback':
        await doHandback();
        break;
    }
  }

  async function tick() {
    if (busy || stopped) return;
    busy = true;
    try {
      const now = Date.now();
      const { obs } = await gather(now);
      // The sync bookkeeping (follower status, slot checks) every 30 s.
      if (now - lastSync >= 30_000) {
        lastSync = now;
        if (st.role === 'active') await pair.publisherTick().catch((e) => log('Sync check failed:', String(e?.message ?? e).slice(0, 300)));
        else await pair.subscriberTick().catch((e) => log('Sync:', String(e?.message ?? e).slice(0, 300)));
      }
      const before = st;
      const r = F.step(st, obs, cfg);
      st = r.state;
      if (process.env.PAIR_DEBUG === '1') {
        const up = obs.vercel?.upstreams ?? {};
        log(`Failover debug: role=${st.role} epoch=${st.epoch} note=${st.note ?? ''} claim=${st.claim ? st.claim.kind : '-'} handover=${st.handover ? 'y' : '-'} peer=${obs.peerPing?.reachable ? obs.peerPing.role : 'unreachable'} vercel=${obs.vercel?.reachable ? Object.entries(up).map(([k, v]) => `${k}:${v.state}`).join('/') : 'unreachable'} follower=${obs.followerConnected ?? '-'} lagOkMs=${obs.followerLagOkMs ?? '-'} ready=${obs.ready} cmds=${r.commands.map((x) => x.type).join('+') || '-'}`);
      }
      if (before.role !== st.role || before.note !== st.note) log(`Failover: ${st.role}${st.note ? ` (${st.note})` : ''}`);
      for (const cmd of r.commands) await execute(cmd);
      persist();
    } catch (err) {
      log('Failover check failed:', String(err?.message ?? err).slice(0, 300));
    } finally {
      busy = false;
    }
  }

  /** Every 2 seconds, apart from the full round: a lease that ran out stops the app at once, even if a round is slow or stuck. */
  async function enforce() {
    if (stopped || !F.leaseExpired(st, Date.now())) return;
    F.applyFence(st, Date.now(), 'the lease ran out');
    alert('fence', `This server (${me}) stopped serving MailFlow: the lease ran out (no recent proof that the public address reaches this server).`);
    forceLook = true;
    await hooks.deactivate().catch(() => {});
    persist(true);
  }

  return {
    start() {
      log(`Failover: automatic take-over is ON for the ${me}; the other server is at ${peerUrl}.`);
      timer = setInterval(() => tick(), cfg.tickMs);
      guard = setInterval(() => enforce(), Math.min(2000, cfg.tickMs));
      setTimeout(() => tick(), 3000);
    },
    stop() {
      stopped = true;
      clearInterval(timer);
      clearInterval(guard);
    },
    /** May the jobs run right now? */
    leaseValid() {
      return st.role === 'active' && !st.verifying && Date.now() < st.leaseUntil;
    },
    /** What the standby server answers on /api/ping (the app answers "active" itself). */
    pingInfo() {
      return { ok: true, standby: true, node: me, role: F.pingRole(st, Date.now()), epoch: st.epoch };
    },
    state: () => st,
  };
}
