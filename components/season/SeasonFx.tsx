'use client';

import { useEffect, useRef } from 'react';
import type { SeasonId } from '@/lib/season/schedule';
import { useSeason } from './useSeason';

/**
 * What moves: snow falling over the page at Christmas and in the frost days, slow fireworks and confetti for New Year.
 * One transparent canvas over the page (never clickable, not printed). It runs at 30 frames a second, stops while the tab
 * is hidden, keeps to a modest number of pieces (fewer on a phone), and shows one still picture for people who asked their
 * system for reduced motion. Colours come from the look's tokens (--fx-*), so light and dark both read.
 */

type Mode = 'snow' | 'fireworks';
const MODE: Record<SeasonId, Mode> = { evergreen: 'snow', frost: 'snow', midnight: 'fireworks', aqua: 'fireworks' };
const SNOW_DENSITY: Partial<Record<SeasonId, number>> = { evergreen: 1, frost: 1.5 };
const FRAME_MS = 33;
/* Positioned inline as well as in app/season.css, so a page that does not load the stylesheet can never show it in the page flow. */
const CANVAS_STYLE: React.CSSProperties = { position: 'fixed', top: 0, left: 0, width: '100vw', height: '100dvh', zIndex: 58, pointerEvents: 'none' };

type Flake = { x: number; y: number; r: number; v: number; amp: number; ph: number; fq: number; crystal: boolean; rot: number; spin: number };
type Spark = { x: number; y: number; vx: number; vy: number; age: number; life: number; c: number; r: number };
type Rocket = { x: number; y: number; ty: number; c: number; trail: number };
type Bit = { x: number; y: number; w: number; h: number; v: number; amp: number; ph: number; fq: number; flip: number; rot: number; c: number };

function colours() {
  const cs = getComputedStyle(document.documentElement);
  const get = (n: string, d: string) => cs.getPropertyValue(n).trim() || d;
  return { snow: get('--fx-snow', '0 0% 100%'), fx: [get('--fx-1', '43 70% 62%'), get('--fx-2', '230 70% 70%'), get('--fx-3', '0 0% 100%'), get('--fx-4', '170 60% 55%')] };
}

export function SeasonFx() {
  const season = useSeason();
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!season || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const mode = MODE[season];
    const density = SNOW_DENSITY[season] ?? 1;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    let still = mq.matches;
    let colour = colours();
    let w = 0;
    let h = 0;
    let dpr = 1;
    let raf = 0;
    let last = 0;
    let nextBurst = 0;
    let t = 0;
    let flakes: Flake[] = [];
    let bits: Bit[] = [];
    let sparks: Spark[] = [];
    let rockets: Rocket[] = [];
    const phone = () => w < 640;
    const rand = (a: number, b: number) => a + Math.random() * (b - a);
    const hsl = (v: string, a: number) => `hsl(${v} / ${a.toFixed(3)})`;

    function build() {
      if (mode === 'snow') {
        const count = Math.round(Math.min(80, Math.max(16, w / 24)) * density * (phone() ? 0.55 : 1));
        flakes = Array.from({ length: count }, () => {
          const crystal = Math.random() < (season === 'frost' ? 0.28 : 0.14);
          const r = crystal ? rand(5, 9) : rand(1.3, 3.8);
          return { x: rand(0, w), y: rand(0, h), r, v: rand(20, 40) + r * 5, amp: rand(10, 28), ph: rand(0, 6.28), fq: rand(0.4, 1.1), crystal, rot: rand(0, 6.28), spin: rand(-0.5, 0.5) };
        });
      } else {
        const count = phone() ? 14 : 30;
        bits = Array.from({ length: count }, () => ({ x: rand(0, w), y: rand(0, h), w: rand(4, 8), h: rand(7, 12), v: rand(26, 58), amp: rand(8, 22), ph: rand(0, 6.28), fq: rand(0.5, 1.2), flip: rand(0, 6.28), rot: rand(0, 6.28), c: Math.floor(rand(0, 4)) }));
      }
    }

    function resize() {
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas!.width = Math.round(w * dpr);
      canvas!.height = Math.round(h * dpr);
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
      build();
      if (still) draw(0);
    }

    function drawCrystal(f: Flake) {
      ctx!.save();
      ctx!.translate(f.x, f.y);
      ctx!.rotate(f.rot);
      ctx!.beginPath();
      for (let i = 0; i < 3; i++) {
        const a = (i * Math.PI) / 3;
        ctx!.moveTo(-Math.cos(a) * f.r, -Math.sin(a) * f.r);
        ctx!.lineTo(Math.cos(a) * f.r, Math.sin(a) * f.r);
      }
      ctx!.stroke();
      ctx!.restore();
    }

    function draw(dt: number) {
      ctx!.clearRect(0, 0, w, h);
      t += dt;
      if (mode === 'snow') {
        ctx!.fillStyle = hsl(colour.snow, 0.8);
        ctx!.strokeStyle = hsl(colour.snow, 0.85);
        ctx!.lineWidth = 1.2;
        ctx!.lineCap = 'round';
        for (const f of flakes) {
          f.y += f.v * dt;
          f.x += Math.sin(t * f.fq + f.ph) * f.amp * dt;
          f.rot += f.spin * dt;
          if (f.y > h + 10) {
            f.y = -10;
            f.x = rand(0, w);
          }
          if (f.x > w + 10) f.x = -10;
          if (f.x < -10) f.x = w + 10;
          ctx!.globalAlpha = f.crystal ? 0.9 : 0.55 + f.r / 8;
          if (f.crystal) drawCrystal(f);
          else {
            ctx!.beginPath();
            ctx!.arc(f.x, f.y, f.r, 0, 6.2832);
            ctx!.fill();
          }
        }
        ctx!.globalAlpha = 1;
        return;
      }
      // confetti
      for (const b of bits) {
        b.y += b.v * dt;
        b.x += Math.sin(t * b.fq + b.ph) * b.amp * dt;
        b.flip += dt * 3;
        b.rot += dt * 0.6;
        if (b.y > h + 12) {
          b.y = -12;
          b.x = rand(0, w);
        }
        ctx!.save();
        ctx!.translate(b.x, b.y);
        ctx!.rotate(b.rot);
        ctx!.scale(1, Math.cos(b.flip));
        ctx!.fillStyle = hsl(colour.fx[b.c] ?? colour.fx[0]!, 0.6);
        ctx!.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
        ctx!.restore();
      }
      if (still) return;
      // fireworks: a rocket climbs, then bursts
      nextBurst -= dt;
      if (nextBurst <= 0) {
        rockets.push({ x: rand(w * 0.15, w * 0.85), y: h * rand(0.78, 0.95), ty: h * rand(0.14, 0.45), c: Math.floor(rand(0, 4)), trail: 0 });
        nextBurst = rand(1.6, 3.4);
      }
      ctx!.lineCap = 'round';
      for (let i = rockets.length - 1; i >= 0; i--) {
        const r = rockets[i]!;
        const step = 420 * dt;
        ctx!.strokeStyle = hsl(colour.fx[r.c] ?? colour.fx[0]!, 0.55);
        ctx!.lineWidth = 2;
        ctx!.beginPath();
        ctx!.moveTo(r.x, r.y + 14);
        ctx!.lineTo(r.x, r.y);
        ctx!.stroke();
        r.y -= step;
        if (r.y <= r.ty) {
          const n = phone() ? 34 : 54;
          const base = rand(200, 290) * (phone() ? 0.7 : 1);
          for (let k = 0; k < n; k++) {
            const a = (k / n) * 6.2832 + rand(-0.05, 0.05);
            const sp = base * rand(0.7, 1);
            sparks.push({ x: r.x, y: r.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, age: 0, life: rand(1.3, 2.1), c: k % 7 === 0 ? 2 : r.c, r: rand(1.8, 3) });
          }
          rockets.splice(i, 1);
        }
      }
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i]!;
        s.age += dt;
        if (s.age >= s.life) {
          sparks.splice(i, 1);
          continue;
        }
        const drag = Math.pow(0.15, dt);
        s.vx *= drag;
        s.vy = s.vy * drag + 90 * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        const fade = 1 - s.age / s.life;
        ctx!.strokeStyle = hsl(colour.fx[s.c] ?? colour.fx[0]!, 0.85 * fade);
        ctx!.lineWidth = s.r;
        ctx!.beginPath();
        ctx!.moveTo(s.x - s.vx * 0.045, s.y - s.vy * 0.045);
        ctx!.lineTo(s.x, s.y);
        ctx!.stroke();
      }
    }

    function frame(now: number) {
      raf = requestAnimationFrame(frame);
      if (now - last < FRAME_MS) return;
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      draw(dt);
    }
    function start() {
      if (raf || still || document.hidden) return;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }
    function stop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }
    const onVisibility = () => (document.hidden ? stop() : start());
    const onMotion = () => {
      still = mq.matches;
      stop();
      resize();
      start();
    };
    const mo = new MutationObserver(() => {
      colour = colours();
      if (still) draw(0);
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-season'] });

    resize();
    nextBurst = 0.7;
    start();
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVisibility);
    mq.addEventListener('change', onMotion);
    return () => {
      stop();
      mo.disconnect();
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
      mq.removeEventListener('change', onMotion);
    };
  }, [season]);

  if (!season) return null;
  return <canvas ref={ref} className="season-fx" style={CANVAS_STYLE} aria-hidden="true" />;
}
