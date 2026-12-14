/**
 * Who may run MailFlow: the pure decisions of the automatic failover between the laptop and the Oracle server.
 * No I/O and no clock in here: everything arrives as arguments, so tests can replay any outage minute by minute.
 * The engine (failover.mjs) gathers the observations, calls step() every few seconds and carries out the commands.
 * Docs: docs/failover-sync-spec.md, "Phase 2".
 *
 * The rules in one place:
 *  - Only an ACTIVE node runs the app and the jobs, and only while it holds a LEASE. The lease is renewed every tick,
 *    and only while the public route (Vercel to this server) shows this node serving, or during a short grace after it
 *    took over. Without renewal it runs out in `leaseMs` and the node fences itself (stops app and jobs). A laptop that
 *    slept has an expired lease the moment it wakes, so it can never send anything before it has checked the other side.
 *  - A node that starts is STANDBY. The home server (the laptop), and a server that was active when it stopped, resume
 *    once Vercel can reach it again and the other server is not active.
 *  - The other server takes over only after `promoteAfterMs` of continuous proof that nobody is serving: Vercel is
 *    reachable and says neither server is active, and the other server's own address does not say active either.
 *    Fencing (route failing for `fenceAfterMs`, then the lease running out) is shorter than that wait, so the two
 *    never overlap.
 *  - Before either side acts it announces a CLAIM (visible to the other side's checks), waits a few seconds and looks
 *    again; if the other side is claiming or active, it backs off. The laptop wins a tie (it is the home server).
 *  - The higher EPOCH wins: a node that sees the other active with a higher epoch fences itself at once.
 *  - When the laptop is back and has caught up, the server hands MailFlow back (planned handover, no data lost).
 */

export const HOME = 'laptop';
export const NODES = ['laptop', 'server'];
export const otherNode = (n) => (n === 'laptop' ? 'server' : 'laptop');

const sec = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d) * 1000;

/** Timings (app.env PAIR_*_S override, in seconds, so drills can run in seconds instead of minutes). */
export function failoverConfig(env = {}) {
  const fenceAfterMs = sec(env.PAIR_FENCE_AFTER_S, 120); // an active node whose route fails this long stops renewing its lease
  const leaseMs = sec(env.PAIR_LEASE_S, 60); // ... and the lease runs out this much later (so about 3 minutes in all)
  return {
    promoteAfterMs: sec(env.PAIR_PROMOTE_AFTER_S, 300), // the other server must have been out of service this long
    fenceAfterMs,
    leaseMs,
    graceMs: sec(env.PAIR_GRACE_S, 60), // after taking over, the lease lasts this long without route proof; after that Vercel must have seen this server serving
    // Without ever seeing the other server a node may only start after watching it be unreachable for longer than that
    // server needs to fence itself (fence + lease): a server that cannot be seen by anyone cannot be serving.
    blindMs: sec(env.PAIR_BLIND_S, (fenceAfterMs + leaseMs) / 1000 + 60),
    resumeAfterFenceMs: sec(env.PAIR_RESUME_AFTER_FENCE_S, 60), // a fenced node waits at least this long before resuming
    minActiveMs: sec(env.PAIR_MIN_ACTIVE_S, 600), // the server keeps MailFlow at least this long before handing it back
    handbackStableMs: sec(env.PAIR_HANDBACK_STABLE_S, 60), // the laptop must have been caught up this long before a hand-back
    handbackLagBytes: 4 * 1024 * 1024, // "caught up" for the hand-back: the follower is less than this far behind (the hand-back itself waits for exactly zero)
    handoverMaxMs: sec(env.PAIR_HANDOVER_MAX_S, 300), // a hand-back that takes longer is undone
    claimWaitMs: sec(env.PAIR_CLAIM_WAIT_S, 5),
    // How often Vercel is asked (each ask is one Vercel request): rarely while all is well, every round when anything is unusual.
    lookActiveMs: sec(env.PAIR_LOOK_ACTIVE_S, 60),
    lookStandbyMs: sec(env.PAIR_LOOK_STANDBY_S, 120),
    lookFastMs: sec(env.PAIR_LOOK_FAST_S, 10),
    claimMaxMs: 120_000,
    timeJumpMs: sec(env.PAIR_TIME_JUMP_S, 45), // a gap this long between two checks means the machine slept
    tickMs: sec(env.PAIR_TICK_S, 10), // how often a full round runs (drills use 2 s)
    flapWindowMs: 3600_000,
    flapMax: Number(env.PAIR_FLAP_MAX) > 0 ? Number(env.PAIR_FLAP_MAX) : 4, // automatic role changes allowed per hour
    autoFailover: String(env.PAIR_AUTO_FAILOVER ?? '1') !== '0',
    autoFailback: String(env.PAIR_AUTO_FAILBACK ?? '1') !== '0',
  };
}

/** Every node starts as standby; `wasActive` (it was serving when it last stopped) lets it resume without the long wait. */
export function initialState({ me, wasActive = false, epoch = 1, now, lastLeaseAt = 0, inSync = true }) {
  return {
    me,
    peer: otherNode(me),
    role: 'standby', // 'active' (app + jobs on, while the lease holds) | 'standby'
    canResume: me === HOME || wasActive,
    epoch,
    inSync, // this node's data is a complete copy (safe to promote, safe to resume)
    leaseUntil: 0,
    graceUntil: 0,
    verifying: false,
    lastTickAt: now,
    lastLeaseAt,
    routeOkAt: 0,
    evidenceSince: null,
    fencedAt: 0,
    claim: null, // { kind: 'promote' | 'resume', at, executing }
    activeSince: null,
    switches: [],
    handover: null, // server side of a hand-back: { phase, at }
    note: '',
  };
}

/** What this node answers on /api/ping: the other side's checks and the Vercel front door read it. */
export function pingRole(s, now) {
  if (s.handover) return 'switching';
  if (s.role === 'active') return !s.verifying && s.leaseUntil > now ? 'active' : 'standby';
  return s.claim ? 'claiming' : 'standby';
}

/** Merges the other server's own address (direct) and what Vercel sees of it into one view. */
function peerView(obs, peer) {
  const d = obs.peerPing && obs.peerPing.reachable ? obs.peerPing : null;
  const vv = obs.vercel && obs.vercel.reachable ? obs.vercel.upstreams?.[peer] : null;
  const v = vv && vv.state !== 'down' ? vv : null;
  const roles = [d?.role, v?.state].filter(Boolean);
  return {
    reachable: Boolean(d || v),
    directReachable: Boolean(d),
    active: roles.includes('active'),
    claiming: roles.includes('claiming'),
    switching: roles.includes('switching'),
    standby: roles.includes('standby') && !roles.includes('active') && !roles.includes('claiming'),
    epoch: Math.max(d?.epoch ?? 0, v?.epoch ?? 0),
  };
}

/** Stops serving: the lease is void, the app is to be stopped (the engine does that on the 'fence' command). Mutates s. */
export function applyFence(s, now, why) {
  s.role = 'standby';
  s.leaseUntil = 0;
  s.graceUntil = 0;
  s.verifying = false;
  s.fencedAt = now;
  s.activeSince = null;
  s.claim = null;
  s.handover = null;
  s.evidenceSince = null;
  s.note = `fenced: ${why}`;
}

/** The engine's own 2-second check: a lease that ran out stops the app without waiting for the next full decision round. */
export function leaseExpired(s, now) {
  // (a server handing MailFlow back has already stopped the app; the hand-over has its own time limit)
  return s.role === 'active' && !s.handover && now >= s.leaseUntil;
}

function flapOk(s, now, cfg) {
  return s.switches.filter((t) => now - t < cfg.flapWindowMs).length < cfg.flapMax;
}

/**
 * One decision round.
 * obs = {
 *   now,
 *   vercel: { reachable, proven, upstreams: { laptop: {state, epoch}, server: {...} } } | null,
 *       // GET <public>/api/ping. `proven` = the answer came from the real two-upstream front door (header
 *       // x-mailflow-upstreams) so it also tells what Vercel sees of the OTHER server; otherwise only "who answered".
 *   peerPing: { reachable, role, epoch } | null,   // GET <the other server's own address>/api/ping
 *   ledgerEpoch: number | null,                    // highest epoch in this node's (replicated) ledger
 *   ready: boolean,                                // standby: its copy is seeded and checked (safe to promote)
 *   followerLagOkMs: number,                       // active: how long the follower has been caught up
 *   followerConnected: boolean,
 * }
 * Returns { state, commands } with commands from: fence | claim | promote | resume | follow | handback.
 */
export function step(prev, obs, cfg) {
  const r = decide(prev, obs, cfg);
  r.state.fast = wantFastLook(r.state, obs);
  return r;
}

/** Is anything unusual enough that Vercel should be asked every round (promotion and "the other one is gone" need an unbroken watch)? */
function wantFastLook(s, obs) {
  const pv = peerView(obs, s.peer);
  const vercelUp = Boolean(obs.vercel && obs.vercel.reachable);
  const myState = vercelUp ? obs.vercel.upstreams?.[s.me]?.state ?? null : null;
  if (!vercelUp || s.claim || s.handover || s.verifying) return true;
  if (s.role === 'active') return myState !== 'active';
  // (a running "nobody serves" count is an unbroken watch: every round)
  return s.evidenceSince != null || !pv.reachable || pv.claiming || pv.switching || (myState !== 'standby') || (!pv.active && !pv.standby);
}

/** How long to wait before the next look at Vercel (the engine and the simulation both use it). */
export function lookIntervalMs(s, cfg) {
  if (s.fast) return cfg.lookFastMs;
  return s.role === 'active' ? cfg.lookActiveMs : cfg.lookStandbyMs;
}

function decide(prev, obs, cfg) {
  const now = obs.now;
  const s = { ...prev, switches: prev.switches.slice() };
  const commands = [];
  const gap = now - s.lastTickAt;
  s.lastTickAt = now;
  const timeJump = gap > cfg.timeJumpMs;
  const pv = peerView(obs, s.peer);
  const myState = obs.vercel && obs.vercel.reachable ? obs.vercel.upstreams?.[s.me]?.state ?? null : null;
  const vercelUp = Boolean(obs.vercel && obs.vercel.reachable);
  const proven = Boolean(obs.vercel && obs.vercel.proven);
  // Vercel is not asked every round (it costs a request): what counts is when the answer was taken, not when it is used.
  const vAt = Math.min(now, obs.vercel?.at ?? now);
  s.epoch = Math.max(s.epoch, obs.ledgerEpoch ?? 0);
  // How long the other server has been unreachable on every channel while Vercel itself was reachable, counted only
  // over time this node actually watched (a sleep resets it: nothing was observed meanwhile).
  if (timeJump || pv.reachable || !vercelUp) s.peerGoneSince = null;
  else s.peerGoneSince ??= now;
  const blind = !pv.reachable && vercelUp && s.peerGoneSince != null && now - s.peerGoneSince >= cfg.blindMs;

  const fence = (why) => {
    applyFence(s, now, why);
    commands.push({ type: 'fence', why });
  };

  // ---------------- ACTIVE ----------------
  if (s.role === 'active') {
    s.evidenceSince = null;
    // The other server is active with a newer epoch (or the same one and it is the home server): it wins.
    if (pv.active && (pv.epoch > s.epoch || (pv.epoch === s.epoch && s.me !== HOME))) {
      const newer = pv.epoch > s.epoch;
      s.epoch = Math.max(s.epoch, pv.epoch);
      s.handover = null;
      fence(newer ? 'the other server is active with a newer epoch' : 'both were active; the home server keeps MailFlow');
      commands.push({ type: 'follow', epoch: s.epoch });
      return { state: s, commands };
    }
    if (timeJump && !s.verifying) {
      // The machine slept: whatever happened meanwhile, the lease is void until the other side has been looked at.
      s.verifying = true;
      s.leaseUntil = Math.min(s.leaseUntil, now);
      s.note = 'woke up: checking the other server first';
    }
    if (myState === 'active' && vAt > s.routeOkAt) s.routeOkAt = vAt;
    if (s.verifying) {
      if (pv.standby && pv.epoch <= s.epoch) {
        s.verifying = false;
        s.graceUntil = now + cfg.graceMs;
        s.note = 'the other server is standby: carrying on';
      } else if (blind) {
        s.verifying = false;
        s.graceUntil = now + cfg.graceMs;
        s.note = 'the other server has been unreachable long enough to be sure it is not serving: carrying on';
      }
    }
    if (s.handover) s.graceUntil = Math.max(s.graceUntil, s.handover.at + cfg.handoverMaxMs);
    if (!s.verifying && (now < s.graceUntil || now - s.routeOkAt < cfg.fenceAfterMs)) {
      // With fresh route proof the lease runs a full leaseMs; on grace alone it never outlasts the grace.
      const proven = now - s.routeOkAt < cfg.fenceAfterMs;
      s.leaseUntil = proven ? now + cfg.leaseMs : Math.min(now + cfg.leaseMs, s.graceUntil);
      s.lastLeaseAt = now;
    }
    if (now >= s.leaseUntil) {
      fence(s.verifying ? 'could not check the other server' : 'the public route has not shown this server for too long');
      return { state: s, commands };
    }
    // Planned hand-back: the server gives MailFlow back to the laptop once it is caught up.
    if (
      s.me !== HOME && cfg.autoFailback && !s.handover && s.activeSince != null && now - s.activeSince >= cfg.minActiveMs &&
      obs.followerConnected && obs.followerLagOkMs >= cfg.handbackStableMs && pv.directReachable && pv.standby && flapOk(s, now, cfg)
    ) {
      s.handover = { phase: 'start', at: now };
      s.graceUntil = now + cfg.handoverMaxMs;
      s.switches.push(now);
      commands.push({ type: 'handback' });
    }
    return { state: s, commands };
  }

  // ---------------- STANDBY ----------------
  s.leaseUntil = 0;
  s.epoch = Math.max(s.epoch, pv.active || pv.claiming ? pv.epoch : 0);
  if (s.claim && !s.claim.executing && now - s.claim.at > cfg.claimMaxMs) s.claim = null;

  // The other server is active: follow it (copy what it did while this one was away); the server hands MailFlow back later.
  if (pv.active) {
    s.evidenceSince = null;
    s.claim = null;
    commands.push({ type: 'follow', epoch: pv.epoch });
    return { state: s, commands };
  }
  // Backing off: the other side is claiming; the laptop wins a tie.
  if (s.claim && !s.claim.executing && pv.claiming && s.me !== HOME) {
    s.claim = null;
    s.evidenceSince = null;
    s.note = 'the other server is claiming; backing off';
  }
  // The server has announced a hand-back to this (home) node and stopped: take MailFlow over.
  if (s.me === HOME && obs.handoverEpoch && obs.handoverEpoch > s.epoch && vercelUp && myState === 'standby' && s.inSync && !pv.active) {
    if (!s.claim) {
      s.claim = { kind: 'takeover', at: now, executing: true };
      commands.push({ type: 'takeover', epoch: obs.handoverEpoch });
    }
    return { state: s, commands };
  }
  if (pv.switching) {
    s.evidenceSince = null; // a hand-over to or from this node is in progress
    return { state: s, commands };
  }

  const claimThen = (kind, command) => {
    if (!s.claim) {
      s.claim = { kind, at: now, executing: false };
      commands.push({ type: 'claim', kind });
    } else if (!s.claim.executing && now - s.claim.at >= cfg.claimWaitMs && vAt >= s.claim.at) {
      // Only on a look at Vercel taken AFTER the claim was announced: the engine asks Vercel afresh while a claim is open,
      // so what a server acts on is never an older picture than the claim itself.
      s.claim.executing = true;
      commands.push(command);
    }
  };

  if (s.canResume) {
    // The laptop (fenced, or just started), or a server that was serving: resume when Vercel can reach it again and
    // the other server is not active.
    // "Standby" is only enough if everything the other server wrote has reached this copy (obs.caughtUp false = it has not).
    const verified = (pv.standby && pv.epoch <= s.epoch && obs.caughtUp !== false) || blind;
    const can = cfg.autoFailover && vercelUp && (myState === 'standby' || myState === 'claiming') && verified && !pv.claiming && now - s.fencedAt >= cfg.resumeAfterFenceMs && s.inSync;
    if (can) claimThen('resume', { type: 'resume' });
    else if (s.claim && !s.claim.executing) s.claim = null;
    return { state: s, commands };
  }

  // The server in its normal role: promote after enough proof that nobody serves.
  // ... and Vercel must be able to reach THIS server (standby, or claiming): a server nobody can reach cannot serve anyone.
  const nobody = cfg.autoFailover && vercelUp && proven && (myState === 'standby' || myState === 'claiming') && !pv.active && !pv.claiming && !pv.switching;
  if (nobody) s.evidenceSince ??= vAt;
  else s.evidenceSince = null;
  if (s.evidenceSince != null && now - s.evidenceSince >= cfg.promoteAfterMs) {
    if (!obs.ready || !s.inSync) s.note = 'would take over, but this copy of the data is not complete';
    else if (!flapOk(s, now, cfg)) s.note = 'would take over, but the servers changed role too often this hour';
    else claimThen('promote', { type: 'promote', epoch: s.epoch + 1 });
  } else if (s.claim && !s.claim.executing) {
    s.claim = null;
  }
  return { state: s, commands };
}

// ---- results the engine reports back ----

export function onPromoted(prev, now, epoch, cfg) {
  return { ...prev, role: 'active', canResume: true, epoch, leaseUntil: now + cfg.leaseMs, graceUntil: now + cfg.graceMs, verifying: false, routeOkAt: now, evidenceSince: null, claim: null, activeSince: now, fencedAt: 0, lastLeaseAt: now, inSync: true, switches: [...prev.switches, now], note: 'took over' };
}

export function onResumed(prev, now, cfg) {
  return { ...prev, role: 'active', leaseUntil: now + cfg.leaseMs, graceUntil: now + cfg.graceMs, verifying: false, routeOkAt: now, evidenceSince: null, claim: null, activeSince: now, fencedAt: 0, lastLeaseAt: now, switches: [...prev.switches, now], note: 'resumed' };
}

/** A node took over because the other one handed MailFlow to it (the laptop at a hand-back): same as resumed, with the new epoch. */
export function onHandedTo(prev, now, epoch, cfg) {
  return { ...onResumed(prev, now, cfg), epoch, inSync: true, note: 'received MailFlow from the other server' };
}

/** The server gave MailFlow back to the laptop and now follows it. */
export function onHandedBack(prev, now) {
  return { ...prev, role: 'standby', canResume: false, leaseUntil: 0, graceUntil: 0, verifying: false, handover: null, claim: null, activeSince: null, evidenceSince: null, fencedAt: now, note: 'handed MailFlow back to the laptop' };
}

export function onClaimFailed(prev) {
  return { ...prev, claim: null, evidenceSince: null };
}

/** The laptop did not take over in time: this server serves again. */
export function onHandbackFailed(prev, now, cfg) {
  return { ...prev, role: 'active', handover: null, leaseUntil: now + cfg.leaseMs, graceUntil: now + cfg.graceMs, verifying: false, routeOkAt: now, activeSince: now, lastLeaseAt: now, switches: [...prev.switches, now], note: 'hand-back undone' };
}
