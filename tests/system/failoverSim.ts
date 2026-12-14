// A small model of the two servers and their surroundings, driven minute by minute through the real decision code
// (laptop-server/failover-logic.mjs). It only models what the decisions can see: who is awake, who has internet, whether
// Vercel can reach each server's public address, and whether the two servers can reach each other directly.
// @ts-expect-error plain JavaScript module of the laptop server, no type declarations
import * as F from '../../laptop-server/failover-logic.mjs';

export type Id = 'laptop' | 'server';
export interface World {
  vercelUp: boolean;
  net: Record<Id, boolean>; // the machine has internet
  funnel: Record<Id, boolean>; // the other machine can reach this one's public address directly
  vfunnel: Record<Id, boolean>; // Vercel can reach this machine's public address (a separate path: can differ from the direct one)
  awake: Record<Id, boolean>; // the machine (and so its supervisor) is running; asleep or off = false
  direct: boolean; // the two machines can reach each other's public address (independent of Vercel)
}

export const healthy = (): World => ({ vercelUp: true, net: { laptop: true, server: true }, funnel: { laptop: true, server: true }, vfunnel: { laptop: true, server: true }, awake: { laptop: true, server: true }, direct: true });

interface Pending { at: number; kind: 'promote' | 'resume' | 'handback-done' | 'handback-undo'; epoch?: number }
export interface SimNode {
  id: Id;
  st: any;
  app: boolean; // the app is running (serving, running jobs)
  pending: Pending | null;
  wasAwake: boolean;
}

export const TICK = 10_000;

export class Sim {
  cfg = F.failoverConfig({});
  now = 1_000_000;
  world: World = healthy();
  nodes: Record<Id, SimNode>;
  prevView: Record<Id, { state: string; epoch: number } | null> = { laptop: null, server: null };
  log: string[] = [];
  followingSince: Record<Id, number | null> = { laptop: null, server: null }; // since when this node has been following the other one
  /** Vercel is asked only every so often (a request each): { active, standby } seconds between looks; 0 = every round. */
  slowVercel = { active: 0, standby: 0 };
  look: Record<Id, { at: number; vercel: any } | null> = { laptop: null, server: null };
  both = 0; // consecutive ticks with both serving
  maxBoth = 0;
  bothTicks = 0;
  servedBy: (Id | null)[] = [];
  switches = 0;

  constructor(cfg?: Record<string, number>, startActive: Id = 'laptop') {
    if (cfg) this.cfg = F.failoverConfig(cfg);
    const mk = (id: Id): SimNode => ({ id, st: F.initialState({ me: id, wasActive: id === startActive, epoch: 1, now: this.now }), app: false, pending: null, wasAwake: true });
    this.nodes = { laptop: mk('laptop'), server: mk('server') };
    // The starting node is already serving, with a valid lease (the sim starts from a steady state).
    const n = this.nodes[startActive];
    n.st = F.onPromoted(n.st, this.now, 1, this.cfg);
    n.st.activeSince = this.now - 3600_000;
    n.app = true;
  }

  serving(id: Id) {
    const n = this.nodes[id];
    return this.world.awake[id] && n.app && n.st.role === 'active' && n.st.leaseUntil > this.now;
  }

  private role(id: Id) {
    const n = this.nodes[id];
    return F.pingRole(n.st, this.now);
  }

  private reachable(id: Id) {
    return this.world.awake[id] && this.world.net[id] && this.world.funnel[id];
  }

  private reachableFromVercel(id: Id) {
    return this.world.awake[id] && this.world.net[id] && this.world.vfunnel[id];
  }

  /** What Vercel reports about each upstream right now (a node whose app is off still answers as standby). */
  private vercelView(): Record<Id, { state: string; epoch: number }> {
    const out = {} as Record<Id, { state: string; epoch: number }>;
    for (const id of ['laptop', 'server'] as Id[]) {
      out[id] = this.reachableFromVercel(id) ? { state: this.role(id), epoch: this.nodes[id].st.epoch } : { state: 'down', epoch: 0 };
    }
    return out;
  }

  private observe(id: Id, view: Record<Id, { state: string; epoch: number }>, stale = false) {
    const peer: Id = id === 'laptop' ? 'server' : 'laptop';
    const internet = this.world.awake[id] && this.world.net[id];
    const every = this.slowVercel.active || this.slowVercel.standby ? F.lookIntervalMs(this.nodes[id].st, { lookActiveMs: this.slowVercel.active * 1000, lookStandbyMs: this.slowVercel.standby * 1000, lookFastMs: 0 }) : 0;
    const prev = this.look[id];
    let vercel: any;
    if (!prev || this.now - prev.at >= every) {
      vercel = internet && this.world.vercelUp ? { reachable: true, proven: true, at: stale ? this.now - TICK - 1 : this.now, upstreams: view } : { reachable: false, proven: false, at: this.now, upstreams: {} };
      this.look[id] = { at: this.now, vercel };
    } else {
      // reuse the last look; the engine treats one older than 4 minutes as no look at all
      vercel = this.now - prev.at > 240_000 ? { reachable: false, proven: false, at: prev.at, upstreams: {} } : prev.vercel;
    }
    const direct = internet && this.world.direct && this.reachable(peer);
    const n = this.nodes[id];
    const p = this.nodes[peer];
    const tunnel = this.world.awake[id] && this.world.awake[peer] && this.world.net[id] && this.world.net[peer];
    // The other server counts as a connected follower once it has been following (rejoin takes 30 s) without a break.
    const since = this.followingSince[peer];
    const followed = tunnel && since != null && this.now - since >= 30_000;
    return {
      now: this.now,
      vercel,
      peerPing: direct ? { reachable: true, role: this.role(peer), epoch: p.st.epoch } : { reachable: false },
      // The ledger is replicated data: a node only knows a newer epoch from it once it has been following (applying) the other one.
      ledgerEpoch: followed ? p.st.epoch : null,
      ready: n.st.inSync,
      followerConnected: Boolean(followed),
      followerLagOkMs: followed ? this.now - since! - 30_000 : 0,
    };
  }

  step() {
    this.now += TICK;
    const view = this.vercelView(); // Vercel's cached view is up to one tick old: use the previous view half of the time
    const seen: Record<Id, { state: string; epoch: number }> = { laptop: this.prevView.laptop ?? view.laptop, server: this.prevView.server ?? view.server };
    const staleNow = (i: number) => (this.now / TICK + i) % 2 !== 0; // Vercel's cache: an answer that is one tick old (and says so)
    const use = (i: number) => (staleNow(i) ? seen : view);
    this.prevView = { laptop: view.laptop, server: view.server };

    let i = 0;
    for (const id of ['laptop', 'server'] as Id[]) {
      const n = this.nodes[id];
      if (!this.world.awake[id]) { n.wasAwake = false; n.app = n.app && false; i++; continue; }
      if (!n.wasAwake) {
        // woke up: it is the same process with an old clock reading; its app was frozen, not stopped
        n.wasAwake = true;
        n.app = n.st.role === 'active';
      }
      // finish whatever this node was doing
      if (n.pending && this.now >= n.pending.at) {
        const p = n.pending;
        n.pending = null;
        // Right before it starts serving, the executor looks once more: a server Vercel cannot reach does not take over.
        const reachableNow = this.world.awake[id] && this.world.net[id] && this.world.vfunnel[id] && this.world.vercelUp;
        if ((p.kind === 'promote' || p.kind === 'resume') && !reachableNow) { n.st = F.onClaimFailed(n.st); this.log.push(`${this.now} ${id} ${p.kind} abandoned (not reachable)`); }
        else if (p.kind === 'promote' && n.st.claim?.executing) { n.st = F.onPromoted(n.st, this.now, p.epoch!, this.cfg); n.app = true; this.switches++; this.log.push(`${this.now} ${id} took over (epoch ${p.epoch})`); }
        else if (p.kind === 'resume' && n.st.claim?.executing) { n.st = F.onResumed(n.st, this.now, this.cfg); n.app = true; this.switches++; this.log.push(`${this.now} ${id} resumed`); }
        else if (p.kind === 'handback-done') {
          const other = this.nodes[id === 'server' ? 'laptop' : 'server'];
          // the laptop receives MailFlow: only if it is up and still a standby
          if (this.world.awake[other.id] && other.st.role === 'standby') {
            other.st = F.onHandedTo(other.st, this.now, n.st.epoch + 1, this.cfg);
            other.app = true;
            other.pending = null;
            this.switches++;
            this.log.push(`${this.now} ${other.id} received MailFlow (epoch ${other.st.epoch})`);
            n.st = F.onHandedBack(n.st, this.now);
            n.app = false; // the server is quiesced by now
          } else {
            n.st = F.onHandbackFailed(n.st, this.now, this.cfg);
            n.app = true;
            this.log.push(`${this.now} ${id} hand-back undone`);
          }
        }
      }
      const obs = this.observe(id, use(i), staleNow(i));
      i++;
      const before = n.st;
      const { state, commands } = F.step(before, obs, this.cfg);
      n.st = state;
      // A standby that is told to follow does so while the two can reach each other's databases; any break starts it over.
      const tunnelUp = this.world.awake.laptop && this.world.awake.server && this.world.net.laptop && this.world.net.server;
      const following = commands.some((c: any) => c.type === 'follow') || (n.st.role === 'standby' && this.followingSince[id] != null && this.nodes[id === 'laptop' ? 'server' : 'laptop'].st.role === 'active');
      if (!tunnelUp || !following) this.followingSince[id] = null;
      else this.followingSince[id] ??= this.now;
      for (const c of commands) {
        if (c.type === 'fence') { n.app = false; n.pending = null; this.log.push(`${this.now} ${id} fenced (${c.why})`); }
        else if (c.type === 'promote') n.pending = { at: this.now + 20_000, kind: 'promote', epoch: c.epoch };
        else if (c.type === 'resume') n.pending = { at: this.now + 15_000, kind: 'resume' };
        else if (c.type === 'handback') { n.app = false; n.pending = { at: this.now + 30_000, kind: 'handback-done' }; this.log.push(`${this.now} ${id} handing back`); }
      }
    }

    const l = this.serving('laptop');
    const s = this.serving('server');
    this.servedBy.push(l && s ? null : l ? 'laptop' : s ? 'server' : null);
    if (l && s) { this.both++; this.bothTicks++; this.maxBoth = Math.max(this.maxBoth, this.both); } else this.both = 0;
  }

  run(seconds: number) {
    for (let t = 0; t < seconds * 1000; t += TICK) this.step();
  }

  active(): Id | null {
    const l = this.serving('laptop');
    const s = this.serving('server');
    return l && !s ? 'laptop' : s && !l ? 'server' : null;
  }
}

/** Small seeded generator so a failing random run can be replayed. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
