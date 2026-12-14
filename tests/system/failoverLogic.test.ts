import { describe, expect, it } from 'vitest';
import { Sim, rng, healthy, type Id } from './failoverSim';
// @ts-expect-error plain JavaScript module of the laptop server, no type declarations
import * as F from '../../laptop-server/failover-logic.mjs';

const min = (m: number) => m * 60;

describe('failover decisions: scripted outages', () => {
  it('does nothing while both servers are healthy', () => {
    const sim = new Sim();
    sim.run(min(60));
    expect(sim.active()).toBe('laptop');
    expect(sim.switches).toBe(0);
    expect(sim.bothTicks).toBe(0);
    expect(sim.servedBy.every((s) => s === 'laptop')).toBe(true);
  });

  it('the server takes over about five minutes after the laptop goes to sleep, and the laptop gets MailFlow back after it wakes', () => {
    const sim = new Sim();
    sim.run(60);
    sim.world.awake.laptop = false;
    const sleptAt = sim.now;
    let tookOverAfter = 0;
    for (let t = 0; t < min(40); t += 10) {
      sim.step();
      if (!tookOverAfter && sim.active() === 'server') tookOverAfter = sim.now - sleptAt;
    }
    expect(tookOverAfter).toBeGreaterThanOrEqual(300_000);
    expect(tookOverAfter).toBeLessThanOrEqual(300_000 + 60_000);
    expect(sim.nodes.server.st.epoch).toBe(2);
    // the laptop wakes: it must not serve, it follows, and after the minimum time the server hands MailFlow back
    sim.world.awake.laptop = true;
    sim.run(min(40));
    expect(sim.bothTicks).toBe(0);
    expect(sim.active()).toBe('laptop');
    expect(sim.nodes.laptop.st.epoch).toBe(3);
    expect(sim.nodes.server.st.role).toBe('standby');
  });

  it('a laptop that wakes up never serves before it has looked at the other server', () => {
    const sim = new Sim();
    sim.run(60);
    sim.world.awake.laptop = false;
    sim.run(min(20)); // server is active now
    sim.world.awake.laptop = true;
    sim.step();
    expect(sim.serving('laptop')).toBe(false);
    expect(sim.serving('server')).toBe(true);
  });

  it('a short internet break on the laptop (4 minutes) does not move MailFlow, and never runs both', () => {
    const sim = new Sim();
    sim.run(60);
    sim.world.net.laptop = false;
    sim.run(min(4));
    sim.world.net.laptop = true;
    sim.run(min(30));
    expect(sim.bothTicks).toBe(0);
    expect(sim.active()).toBe('laptop');
  });

  it('the laptop\'s public address down for 10 minutes: the server takes over, then hands back', () => {
    const sim = new Sim();
    sim.run(60);
    sim.world.funnel.laptop = false;
    sim.world.vfunnel.laptop = false;
    sim.run(min(10));
    expect(sim.active()).toBe('server');
    sim.world.funnel.laptop = true;
    sim.world.vfunnel.laptop = true;
    sim.run(min(40));
    expect(sim.bothTicks).toBe(0);
    expect(sim.active()).toBe('laptop');
  });

  it('Vercel being down moves nothing to the server (nobody could be proven absent)', () => {
    const sim = new Sim();
    sim.run(60);
    sim.world.vercelUp = false;
    sim.run(min(20));
    expect(sim.nodes.server.st.role).toBe('standby');
    sim.world.vercelUp = true;
    sim.run(min(10));
    expect(sim.bothTicks).toBe(0);
    expect(sim.active()).toBe('laptop');
    expect(sim.nodes.server.st.epoch).toBe(1);
  });

  it('the server being down changes nothing for the laptop', () => {
    const sim = new Sim();
    sim.run(60);
    sim.world.awake.server = false;
    sim.run(min(90));
    expect(sim.active()).toBe('laptop');
    expect(sim.switches).toBe(0);
  });

  it('the two servers losing sight of each other (but both reachable from Vercel) changes nothing', () => {
    const sim = new Sim();
    sim.run(60);
    sim.world.direct = false;
    sim.run(min(30));
    expect(sim.active()).toBe('laptop');
    expect(sim.switches).toBe(0);
    expect(sim.bothTicks).toBe(0);
  });

  it('with both servers freshly started, the laptop (home) serves and the server stays standby', () => {
    const sim = new Sim(undefined, 'laptop');
    // restart both as plain standby nodes
    for (const id of ['laptop', 'server'] as Id[]) {
      sim.nodes[id].st = F.initialState({ me: id, wasActive: false, epoch: 1, now: sim.now });
      sim.nodes[id].app = false;
    }
    sim.run(min(10));
    expect(sim.active()).toBe('laptop');
    expect(sim.nodes.server.st.epoch).toBe(1);
  });

  it('a laptop that starts while nobody serves claims, then really resumes once Vercel has seen its claim (the look says "claiming")', () => {
    // Found by the drill on two real servers: after the claim, every fresh look shows THIS node as "claiming", and the
    // resume rule once asked for "standby" only, so the claim was dropped and made again, for ever.
    const cfg = F.failoverConfig({});
    let now = 1_000_000;
    let st = F.initialState({ me: 'laptop', wasActive: false, epoch: 1, now, lastLeaseAt: 0, inSync: true });
    const types: string[] = [];
    for (let i = 0; i < 12 && !types.includes('resume'); i++) {
      now += 10_000;
      const upstreams = { laptop: { state: F.pingRole(st, now), epoch: 1 }, server: { state: 'standby', epoch: 1 } };
      const r = F.step(st, { now, vercel: { reachable: true, proven: true, at: now, upstreams }, peerPing: { reachable: true, role: 'standby', epoch: 1 }, ledgerEpoch: 1, ready: true, caughtUp: true }, cfg);
      st = r.state;
      for (const c of r.commands) types.push(c.type);
    }
    expect(types).toEqual(['claim', 'resume']);
  });

  it('never takes over with an incomplete copy of the data', () => {
    const sim = new Sim();
    sim.nodes.server.st.inSync = false;
    sim.run(60);
    sim.world.awake.laptop = false;
    sim.run(min(30));
    expect(sim.active()).toBe(null);
    expect(sim.nodes.server.st.role).toBe('standby');
  });

  it('does not flip back and forth more than the hourly limit', () => {
    const sim = new Sim({ PAIR_MIN_ACTIVE_S: 30, PAIR_HANDBACK_STABLE_S: 10, PAIR_PROMOTE_AFTER_S: 60, PAIR_FLAP_MAX: 3 });
    sim.run(60);
    for (let i = 0; i < 10; i++) {
      sim.world.awake.laptop = false;
      sim.run(min(3));
      sim.world.awake.laptop = true;
      sim.run(min(4));
    }
    expect(sim.bothTicks).toBe(0);
    expect(sim.switches).toBeLessThanOrEqual(8); // roughly flapMax per hour, over about 70 minutes
  });
});

describe('failover decisions: pure rules', () => {
  const cfg = F.failoverConfig({});
  const obsBase = { now: 0, vercel: { reachable: true, proven: true, upstreams: {} as any }, peerPing: { reachable: false }, ledgerEpoch: null, ready: true, followerLagOkMs: 0, followerConnected: false };

  it('an active node whose lease cannot be renewed fences itself', () => {
    let s = F.initialState({ me: 'laptop', wasActive: true, epoch: 1, now: 0 });
    s = F.onResumed(s, 0, cfg);
    s.routeOkAt = 0;
    s.graceUntil = 0;
    let cmds: any[] = [];
    for (let t = 10_000; t <= 300_000 && !cmds.length; t += 10_000) {
      const r = F.step(s, { ...obsBase, now: t, vercel: { reachable: true, proven: true, upstreams: { laptop: { state: 'down', epoch: 0 } } } }, cfg);
      s = r.state;
      cmds = r.commands.filter((c: any) => c.type === 'fence');
    }
    expect(cmds.length).toBe(1);
    expect(s.leaseUntil).toBe(0);
    expect(s.fencedAt).toBeLessThanOrEqual(cfg.fenceAfterMs + cfg.leaseMs + 10_000);
  });

  it('fencing always happens before the other side may take over', () => {
    expect(cfgTotalFence(cfg)).toBeLessThan(cfg.promoteAfterMs);
  });

  it('an active node steps aside when the other one is active with a newer epoch', () => {
    let s = F.initialState({ me: 'laptop', wasActive: true, epoch: 1, now: 0 });
    s = F.onResumed(s, 0, cfg);
    const r = F.step(s, { ...obsBase, now: 10_000, peerPing: { reachable: true, role: 'active', epoch: 2 } }, cfg);
    expect(r.commands.map((c: any) => c.type)).toEqual(['fence', 'follow']);
    expect(r.state.role).toBe('standby');
  });

  it('the server steps aside when both are active on the same epoch', () => {
    let s = F.initialState({ me: 'server', wasActive: true, epoch: 2, now: 0 });
    s = F.onResumed(s, 0, cfg);
    const r = F.step(s, { ...obsBase, now: 10_000, peerPing: { reachable: true, role: 'active', epoch: 2 } }, cfg);
    expect(r.state.role).toBe('standby');
  });

  it('the laptop keeps MailFlow when both are active on the same epoch', () => {
    let s = F.initialState({ me: 'laptop', wasActive: true, epoch: 2, now: 0 });
    s = F.onResumed(s, 0, cfg);
    const r = F.step(s, { ...obsBase, now: 10_000, vercel: { reachable: true, proven: true, upstreams: { laptop: { state: 'active', epoch: 2 } } }, peerPing: { reachable: true, role: 'active', epoch: 2 } }, cfg);
    expect(r.state.role).toBe('active');
  });

  it('a server that is backing a claim drops it when the laptop claims too', () => {
    let s = F.initialState({ me: 'server', epoch: 1, now: 0 });
    s.claim = { kind: 'promote', at: 0, executing: false };
    const r = F.step(s, { ...obsBase, now: 5_000, vercel: { reachable: true, proven: true, upstreams: { laptop: { state: 'claiming', epoch: 1 } } }, peerPing: { reachable: true, role: 'claiming', epoch: 1 } }, cfg);
    expect(r.state.claim).toBe(null);
  });

  it('unproven Vercel answers (an old front door) can never start a takeover', () => {
    let s = F.initialState({ me: 'server', epoch: 1, now: 0 });
    let promoted = false;
    for (let t = 10_000; t <= 3600_000; t += 10_000) {
      const r = F.step(s, { ...obsBase, now: t, vercel: { reachable: true, proven: false, upstreams: {} } }, cfg);
      s = r.state;
      if (r.commands.some((c: any) => c.type === 'promote')) promoted = true;
    }
    expect(promoted).toBe(false);
  });

  it('answers /api/ping as standby while the lease is not valid, and as switching during a hand-back', () => {
    let s = F.initialState({ me: 'server', wasActive: true, epoch: 2, now: 0 });
    s = F.onResumed(s, 0, cfg);
    expect(F.pingRole(s, 1000)).toBe('active');
    expect(F.pingRole(s, cfg.leaseMs + 1)).toBe('standby');
    s.handover = { phase: 'start', at: 0 };
    expect(F.pingRole(s, 1000)).toBe('switching');
  });
});

function cfgTotalFence(cfg: any) {
  // route stops being seen -> after fenceAfterMs the lease is no longer renewed -> it runs out leaseMs later (plus one check)
  return cfg.fenceAfterMs + cfg.leaseMs + 20_000;
}

describe('failover decisions: random outages', () => {
  // Every server flaps at random: sleeps, loses internet, loses its public address; Vercel and the direct link flap too.
  // The invariant is the whole point of the design: the two servers are never serving at the same time.
  function randomRun(seed: number, hours: number, slow = false, rate = 0.0009) {
    const r = rng(seed);
    const sim = new Sim();
    if (slow) sim.slowVercel = { active: 60, standby: 120 };
    const timers: Record<string, number> = {};
    const flags: [string, (v: boolean) => void][] = [
      ['awake.laptop', (v) => (sim.world.awake.laptop = v)],
      ['awake.server', (v) => (sim.world.awake.server = v)],
      ['net.laptop', (v) => (sim.world.net.laptop = v)],
      ['net.server', (v) => (sim.world.net.server = v)],
      ['funnel.laptop', (v) => (sim.world.funnel.laptop = v)],
      ['funnel.server', (v) => (sim.world.funnel.server = v)],
      ['vfunnel.laptop', (v) => (sim.world.vfunnel.laptop = v)],
      ['vfunnel.server', (v) => (sim.world.vfunnel.server = v)],
      ['vercel', (v) => (sim.world.vercelUp = v)],
      ['direct', (v) => (sim.world.direct = v)],
    ];
    for (let t = 0; t < hours * 3600; t += 10) {
      for (const [name, set] of flags) {
        if (timers[name] !== undefined) {
          if (--timers[name] <= 0) { delete timers[name]; set(true); }
        } else if (r() < rate) {
          // an outage of 10 seconds to 25 minutes (long ones are rarer)
          timers[name] = Math.max(1, Math.floor(Math.pow(r(), 2.2) * 150));
          set(false);
        }
      }
      sim.step();
    }
    return sim;
  }

  it('never serves from both servers for more than one check, over 150 random 6-hour runs', () => {
    let worst = 0;
    let totalBoth = 0;
    let withSwitches = 0;
    const bad: string[] = [];
    for (let seed = 1; seed <= 150; seed++) {
      const sim = randomRun(seed, 6);
      worst = Math.max(worst, sim.maxBoth);
      totalBoth += sim.bothTicks;
      if (sim.switches) withSwitches++;
      if (sim.maxBoth > 1) bad.push(`seed ${seed}: ${sim.maxBoth} checks in a row`);
    }
    // eslint-disable-next-line no-console
    console.log(`random runs: worst overlap ${worst} checks, total overlapping checks ${totalBoth}, runs with a switch ${withSwitches}/150`);
    expect(bad).toEqual([]);
  });

  it('keeps the same promise when Vercel is only asked every 60 s (serving) and 120 s (standby)', () => {
    const bad: string[] = [];
    let worst = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const sim = randomRun(seed, 6, true);
      worst = Math.max(worst, sim.maxBoth);
      if (sim.maxBoth > 1) bad.push(`seed ${seed}: ${sim.maxBoth} checks in a row`);
    }
    // eslint-disable-next-line no-console
    console.log(`slow-look random runs: worst overlap ${worst} checks`);
    expect(bad).toEqual([]);
  });

  it('stays safe with three times as many outages (one every few minutes), at most one check of overlap', () => {
    const bad: string[] = [];
    for (let seed = 1; seed <= 120; seed++) {
      const sim = randomRun(seed, 6, true, 0.003);
      if (sim.maxBoth > 1) bad.push(`seed ${seed}: ${sim.maxBoth} checks in a row`);
    }
    expect(bad).toEqual([]);
  });

  it('is available again once everything is healthy: after the chaos, one server serves', () => {
    const open: string[] = [];
    for (let seed = 1; seed <= 60; seed++) {
      const sim = randomRun(seed, 4);
      sim.world = healthy();
      sim.run(min(45));
      if (!sim.active()) open.push(`seed ${seed}: ${sim.nodes.laptop.st.role}/${sim.nodes.server.st.role} ${sim.nodes.laptop.st.note} | ${sim.nodes.server.st.note}`);
    }
    expect(open).toEqual([]);
  });
});
