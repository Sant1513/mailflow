/**
 * The festive drawings: small inline SVGs (no files to download, so no extra requests), drawn with fixed colours that read
 * on both the cream and the dark pages. Plain functions without hooks, so they render on the server and in the browser.
 * Numbers are rounded so the server and the browser print the same markup.
 */
import type { CSSProperties } from 'react';

const f = (v: number) => v.toFixed(2);

/* ───────────── hats for the logo (shown by CSS only while a look is on, see season.css) ───────────── */

export function SantaHat() {
  return (
    <svg viewBox="0 0 64 56" aria-hidden="true">
      <path d="M7 42C8 17 27 4 45 10C51 12 55 17 57 23C47 18 42 27 42 42Z" fill="#D8283E" />
      <path d="M7 42C8 30 13 21 21 14C15 24 15 34 17 42Z" fill="#A81B30" opacity="0.55" />
      <rect x="3" y="37" width="52" height="15" rx="7.5" fill="#FFFFFF" stroke="#0000002E" strokeWidth="1.1" />
      <circle cx="58" cy="22" r="6.6" fill="#FFFFFF" stroke="#0000002E" strokeWidth="1.1" />
    </svg>
  );
}

export function BeanieHat() {
  return (
    <svg viewBox="0 0 64 56" aria-hidden="true">
      <path d="M9 42C9 19 21 9 32 9C43 9 55 19 55 42Z" fill="#3F78D8" />
      <path d="M20 40C19 26 22 16 27 11M32 40V10M44 40C45 26 42 16 37 11" stroke="#8FB5F2" strokeWidth="1.6" fill="none" strokeLinecap="round" />
      <rect x="5" y="38" width="54" height="13" rx="6" fill="#EAF2FF" stroke="#0000002E" strokeWidth="1.1" />
      <path d="M15 40V50M24 40V50M33 40V50M42 40V50M51 40V50" stroke="#B7CDEF" strokeWidth="1.4" />
      <circle cx="32" cy="8" r="6.4" fill="#FFFFFF" stroke="#0000002E" strokeWidth="1.1" />
    </svg>
  );
}

export function PartyHat() {
  const a: CSSProperties = { fill: 'var(--hat-a, #232C7A)' };
  const b: CSSProperties = { fill: 'var(--hat-b, #E4C06E)' };
  const c: CSSProperties = { fill: 'var(--hat-c, #F5E7BE)' };
  return (
    <svg viewBox="0 0 64 56" aria-hidden="true">
      <path d="M32 6L50 50H14Z" style={a} stroke="#0000002E" strokeWidth="1.1" />
      <path d="M26 21H38L40.6 27H23.4Z" style={b} />
      <path d="M20.6 34H43.4L46 40H18Z" style={b} />
      <ellipse cx="32" cy="50.5" rx="19.5" ry="3" style={c} stroke="#0000002E" strokeWidth="1.1" />
      <circle cx="32" cy="5" r="5.2" style={c} stroke="#0000002E" strokeWidth="1.1" />
      <path d="M32 0.5L33.2 3.8L36.5 5L33.2 6.2L32 9.5L30.8 6.2L27.5 5L30.8 3.8Z" style={b} />
    </svg>
  );
}

/* ───────────── lead drawings (64 x 64) ───────────── */

export function TreeArt({ size = 64 }: { size?: number }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
      <rect x="28" y="56" width="8" height="7" rx="1.5" fill="#7A4A24" />
      <path d="M32 9L47 29H39.5L52 46H42L57 59H7L22 46H12L24.5 29H17Z" fill="#1E8E5C" stroke="#0E5F3B" strokeWidth="1.2" strokeLinejoin="round" />
      <path d="M32 9L17 29H24.5L12 46H22L7 59H17L32 40Z" fill="#157A4B" opacity="0.55" />
      <path d="M13 50Q32 41 51 50" stroke="#F5C451" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeDasharray="1 3.4" />
      <path d="M20 33Q32 26 44 33" stroke="#F5C451" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeDasharray="1 3.4" />
      <circle cx="24" cy="53" r="2.9" fill="#E5484D" />
      <circle cx="39" cy="55" r="2.9" fill="#F5C451" />
      <circle cx="31" cy="44" r="2.7" fill="#4F8FE8" />
      <circle cx="43" cy="43" r="2.4" fill="#E5484D" />
      <circle cx="21" cy="42" r="2.4" fill="#F5C451" />
      <circle cx="32" cy="29" r="2.5" fill="#E5484D" />
      <circle cx="26" cy="31" r="2" fill="#4F8FE8" />
      <path d="M32 0.5L34.3 6.3L40.5 6.6L35.6 10.5L37.3 16.5L32 13L26.7 16.5L28.4 10.5L23.5 6.6L29.7 6.3Z" fill="#FFD25E" stroke="#C99A1D" strokeWidth="0.9" strokeLinejoin="round" />
    </svg>
  );
}

export function SnowmanArt({ size = 64 }: { size?: number }) {
  const body = { fill: '#FFFFFF', stroke: '#8FA9CC', strokeWidth: 1.3 };
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
      <path d="M13 30L4 22M51 30L60 22M56 25.5L59 31M8 25.5L5 31" stroke="#7A4A24" strokeWidth="2" strokeLinecap="round" fill="none" />
      <circle cx="32" cy="50" r="12.5" {...body} />
      <circle cx="32" cy="33" r="9.8" {...body} />
      <circle cx="32" cy="19.5" r="7.6" {...body} />
      <path d="M25.5 12.5H38.5" stroke="#1D2433" strokeWidth="2.6" strokeLinecap="round" />
      <rect x="27" y="3" width="10" height="9.5" rx="1.2" fill="#1D2433" />
      <rect x="27" y="9" width="10" height="2.3" fill="#E5484D" />
      <path d="M33.5 20L42 22.2L33.5 23.4Z" fill="#FF8A2B" />
      <circle cx="29.2" cy="17.6" r="1.1" fill="#1D2433" />
      <circle cx="34.8" cy="17.6" r="1.1" fill="#1D2433" />
      <path d="M27.6 22.5Q32 25.5 36.4 22.5" stroke="#1D2433" strokeWidth="0.9" fill="none" strokeLinecap="round" />
      <path d="M23 27.5Q32 32 41 27.5L40.5 31Q32 35.5 23.5 31Z" fill="#E5484D" />
      <path d="M38 31.5L41.5 40L37 39.2L35.5 33.5Z" fill="#C93A40" />
      <circle cx="32" cy="42" r="1.5" fill="#1D2433" />
      <circle cx="32" cy="49" r="1.5" fill="#1D2433" />
      <circle cx="32" cy="56" r="1.5" fill="#1D2433" />
    </svg>
  );
}

export function GlassesArt({ size = 64 }: { size?: number }) {
  const glass = (tx: number, rot: number) => (
    <g transform={`translate(${tx} 22) rotate(${rot})`}>
      <path d="M-7 0H7C7.2 14 5 22 0 24.5C-5 22 -7.2 14 -7 0Z" fill="#FFFFFF" fillOpacity="0.35" stroke="#C9A24A" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M-6.1 5H6.1C6 14 4.2 20.4 0 22.6C-4.2 20.4 -6 14 -6.1 5Z" fill="#F4D27A" />
      <path d="M0 24.5V40" stroke="#C9A24A" strokeWidth="1.5" strokeLinecap="round" />
      <ellipse cx="0" cy="41" rx="6.5" ry="1.7" fill="#C9A24A" />
      <circle cx="-2" cy="14" r="0.9" fill="#FFF3C9" />
      <circle cx="1.8" cy="10" r="0.8" fill="#FFF3C9" />
      <circle cx="0.4" cy="18" r="0.7" fill="#FFF3C9" />
    </g>
  );
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
      {glass(22, 17)}
      {glass(42, -17)}
      <path d="M32 8V1M26 10L22 5M38 10L42 5M24.5 15.5L19 14.5M39.5 15.5L45 14.5" stroke="#FFD25E" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M32 11L33 14L36 15L33 16L32 19L31 16L28 15L31 14Z" fill="#FFFFFF" />
      <path d="M14 58H50" stroke="#00000000" />
    </svg>
  );
}

export function BalloonsArt({ size = 64 }: { size?: number }) {
  const balloon = (cx: number, cy: number, fill: string, rot: number, stroke = '#00000026') => (
    <g transform={`rotate(${rot} ${cx} ${cy + 12})`}>
      <ellipse cx={cx} cy={cy} rx="10" ry="12.5" fill={fill} stroke={stroke} strokeWidth="1" />
      <path d={`M${cx - 1.6} ${cy + 12.2}L${cx} ${cy + 15.2}L${cx + 1.6} ${cy + 12.2}Z`} fill={fill} stroke={stroke} strokeWidth="1" strokeLinejoin="round" />
      <ellipse cx={cx - 3.6} cy={cy - 4.6} rx="2.2" ry="3.6" fill="#FFFFFF" opacity="0.55" transform={`rotate(24 ${cx - 3.6} ${cy - 4.6})`} />
    </g>
  );
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
      <path d="M20 29Q26 44 33 63M32 24Q31 44 33 63M45 29Q40 44 33 63" stroke="#7B8794" strokeWidth="1.1" fill="none" strokeLinecap="round" />
      {balloon(20, 18, '#FF7F6B', -10)}
      {balloon(45, 19, '#F8FBFC', 10, '#8FA9CC')}
      {balloon(32, 14, '#22BDB6', 0)}
    </svg>
  );
}

/* ───────────── scenes for the greeting banner (320 x 112), drawn to the right of the text ───────────── */

function Sparkle({ x, y, r, c = '#FFD25E', o = 1 }: { x: number; y: number; r: number; c?: string; o?: number }) {
  return <path d={`M${x} ${y - r}Q${x} ${y} ${x + r} ${y}Q${x} ${y} ${x} ${y + r}Q${x} ${y} ${x - r} ${y}Q${x} ${y} ${x} ${y - r}Z`} fill={c} opacity={o} />;
}

function Bauble({ x, drop, c, r = 9 }: { x: number; drop: number; c: string; r?: number }) {
  return (
    <g>
      <path d={`M${x} 0V${drop}`} stroke="#B9A877" strokeWidth="1" />
      <rect x={x - 3} y={drop} width="6" height="4" rx="1" fill="#E4C06E" />
      <circle cx={x} cy={drop + 4 + r} r={r} fill={c} stroke="#00000022" strokeWidth="1" />
      <ellipse cx={x - r * 0.36} cy={drop + 4 + r * 0.6} rx={r * 0.22} ry={r * 0.38} fill="#FFFFFF" opacity="0.55" transform={`rotate(24 ${x - r * 0.36} ${drop + 4 + r * 0.6})`} />
      <path d={`M${x - r} ${drop + 4 + r}Q${x} ${drop + 4 + r + r * 0.5} ${x + r} ${drop + 4 + r}`} stroke="#FFFFFF" strokeOpacity="0.35" strokeWidth="1.2" fill="none" />
    </g>
  );
}

function Gift({ x, y, w, h, box, ribbon }: { x: number; y: number; w: number; h: number; box: string; ribbon: string }) {
  const cx = x + w / 2;
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx="2.5" fill={box} stroke="#00000024" strokeWidth="1" />
      <rect x={cx - 3.2} y={y} width="6.4" height={h} fill={ribbon} />
      <rect x={x} y={y + h * 0.3} width={w} height="5.5" fill={ribbon} opacity="0.92" />
      <path d={`M${cx} ${y}C${cx - 11} ${y - 12} ${cx - 15} ${y - 2} ${cx} ${y}C${cx + 15} ${y - 2} ${cx + 11} ${y - 12} ${cx} ${y}Z`} fill={ribbon} stroke="#00000020" strokeWidth="0.9" />
    </g>
  );
}

function Pine({ x, y, w, h, snow = false }: { x: number; y: number; w: number; h: number; snow?: boolean }) {
  const t = (k: number) => y + h * k;
  const half = w / 2;
  return (
    <g>
      <rect x={x - w * 0.07} y={t(0.88)} width={w * 0.14} height={h * 0.12} fill="#7A4A24" />
      <path d={`M${x} ${y}L${x + half * 0.62} ${t(0.38)}H${x + half * 0.3}L${x + half * 0.82} ${t(0.66)}H${x + half * 0.45}L${x + half} ${t(0.9)}H${x - half}L${x - half * 0.45} ${t(0.66)}H${x - half * 0.82}L${x - half * 0.3} ${t(0.38)}H${x - half * 0.62}Z`} fill="#1E8E5C" stroke="#0E5F3B" strokeWidth="1" strokeLinejoin="round" />
      {snow && (
        <g fill="#FFFFFF" stroke="#8FA9CC" strokeWidth="0.8">
          <path d={`M${x} ${y}L${x + half * 0.34} ${t(0.2)}Q${x} ${t(0.25)} ${x - half * 0.34} ${t(0.2)}Z`} />
          <path d={`M${x - half * 0.5} ${t(0.55)}Q${x} ${t(0.45)} ${x + half * 0.5} ${t(0.55)}L${x + half * 0.6} ${t(0.66)}Q${x} ${t(0.58)} ${x - half * 0.6} ${t(0.66)}Z`} />
          <path d={`M${x - half * 0.8} ${t(0.82)}Q${x} ${t(0.7)} ${x + half * 0.8} ${t(0.82)}L${x + half} ${t(0.9)}H${x - half}Z`} />
        </g>
      )}
    </g>
  );
}

function Crystal({ x, y, r, c = '#FFFFFF', s = '#7FA9DB' }: { x: number; y: number; r: number; c?: string; s?: string }) {
  const arms = [0, 60, 120].map((deg) => {
    const a = (deg * Math.PI) / 180;
    const dx = Math.cos(a) * r;
    const dy = Math.sin(a) * r;
    return `M${f(x - dx)} ${f(y - dy)}L${f(x + dx)} ${f(y + dy)}`;
  });
  const ticks = [0, 60, 120, 180, 240, 300].map((deg) => {
    const a = (deg * Math.PI) / 180;
    const bx = x + Math.cos(a) * r * 0.62;
    const by = y + Math.sin(a) * r * 0.62;
    const l = r * 0.26;
    const a1 = a + 0.9;
    const a2 = a - 0.9;
    return `M${f(bx)} ${f(by)}L${f(bx + Math.cos(a1) * l)} ${f(by + Math.sin(a1) * l)}M${f(bx)} ${f(by)}L${f(bx + Math.cos(a2) * l)} ${f(by + Math.sin(a2) * l)}`;
  });
  return (
    <g>
      <path d={arms.join('')} stroke={s} strokeWidth="3.4" strokeLinecap="round" opacity="0.5" />
      <path d={arms.join('') + ticks.join('')} stroke={c} strokeWidth="1.6" strokeLinecap="round" fill="none" />
    </g>
  );
}

function Burst({ x, y, r, c, n = 14, o = 1 }: { x: number; y: number; r: number; c: string; n?: number; o?: number }) {
  const rays = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    const long = i % 2 === 0 ? 1 : 0.72;
    const x1 = x + Math.cos(a) * r * 0.34;
    const y1 = y + Math.sin(a) * r * 0.34;
    const x2 = x + Math.cos(a) * r * long;
    const y2 = y + Math.sin(a) * r * long;
    return { x1: f(x1), y1: f(y1), x2: f(x2), y2: f(y2), key: i };
  });
  return (
    <g opacity={o}>
      {rays.map((p) => (
        <g key={p.key}>
          <line x1={p.x1} y1={p.y1} x2={p.x2} y2={p.y2} stroke={c} strokeWidth="2" strokeLinecap="round" />
          <circle cx={p.x2} cy={p.y2} r="1.9" fill={c} />
        </g>
      ))}
      <circle cx={x} cy={y} r="3" fill={c} />
    </g>
  );
}

function Streamer({ d, c }: { d: string; c: string }) {
  return <path d={d} stroke={c} strokeWidth="3" fill="none" strokeLinecap="round" opacity="0.9" />;
}

export function SceneEvergreen() {
  return (
    <svg viewBox="0 0 320 112" preserveAspectRatio="xMaxYMax meet" aria-hidden="true">
      <Bauble x={44} drop={14} c="#E5484D" r={10} />
      <Bauble x={86} drop={0} c="#F5C451" r={8} />
      <Bauble x={128} drop={20} c="#4F8FE8" r={9} />
      <Sparkle x={108} y={62} r={6} />
      <Sparkle x={170} y={26} r={8} />
      <Sparkle x={150} y={78} r={4.5} c="#FFFFFF" />
      <Gift x={158} y={78} w={36} h={30} box="#E5484D" ribbon="#F5C451" />
      <Gift x={200} y={86} w={28} h={22} box="#F5C451" ribbon="#E5484D" />
      <Gift x={234} y={66} w={32} h={42} box="#1E8E5C" ribbon="#E5484D" />
      <Pine x={290} y={26} w={46} h={82} />
      <circle cx="285" cy="62" r="2.6" fill="#E5484D" />
      <circle cx="296" cy="78" r="2.6" fill="#F5C451" />
      <circle cx="284" cy="90" r="2.6" fill="#4F8FE8" />
      <path d="M290 18L291.8 23L297 23.3L293 26.5L294.3 31.5L290 28.6L285.7 31.5L287 26.5L283 23.3L288.2 23Z" fill="#FFD25E" />
      <path d="M150 109H320" stroke="#FFFFFF" strokeOpacity="0.9" strokeWidth="3.4" strokeLinecap="round" />
    </svg>
  );
}

export function SceneFrost() {
  return (
    <svg viewBox="0 0 320 112" preserveAspectRatio="xMaxYMax meet" aria-hidden="true">
      <Crystal x={62} y={30} r={17} />
      <Crystal x={142} y={62} r={11} />
      <Crystal x={196} y={24} r={14} />
      <Crystal x={106} y={92} r={8} />
      <Pine x={236} y={40} w={44} h={70} snow />
      <Pine x={282} y={22} w={50} h={88} snow />
      <path d="M150 111Q178 100 206 108Q236 98 270 107Q296 100 320 106V112H150Z" fill="#FFFFFF" stroke="#8FA9CC" strokeWidth="1" />
      <circle cx="30" cy="70" r="2.4" fill="#FFFFFF" />
      <circle cx="88" cy="58" r="1.8" fill="#FFFFFF" />
      <circle cx="170" cy="40" r="2.2" fill="#FFFFFF" />
      <circle cx="214" cy="76" r="1.8" fill="#FFFFFF" />
    </svg>
  );
}

export function SceneMidnight() {
  return (
    <svg viewBox="0 0 320 112" preserveAspectRatio="xMaxYMax meet" aria-hidden="true">
      <Burst x={70} y={44} r={30} c="#E4C06E" n={14} />
      <Burst x={160} y={32} r={22} c="#7B86F0" n={12} o={0.95} />
      <Burst x={250} y={50} r={34} c="#F5D98A" n={16} />
      <Burst x={300} y={22} r={14} c="#FFFFFF" n={10} o={0.9} />
      <Sparkle x={112} y={86} r={8} c="#FFFFFF" />
      <Sparkle x={196} y={90} r={6} c="#E4C06E" />
      <Sparkle x={34} y={92} r={5} c="#7B86F0" />
      <Sparkle x={282} y={96} r={7} c="#FFFFFF" />
      <text x="150" y="108" textAnchor="middle" fontFamily="var(--font-outfit), system-ui, sans-serif" fontWeight="800" fontSize="34" letterSpacing="3" fill="#E4C06E" opacity="0.45">
        2027
      </text>
    </svg>
  );
}

export function SceneAqua() {
  const balloon = (cx: number, cy: number, fill: string, stroke: string, rot: number) => (
    <g transform={`rotate(${rot} ${cx} ${cy + 14})`}>
      <path d={`M${cx} ${cy + 14}Q${cx + 5} ${cy + 40} ${cx} ${cy + 70}`} stroke="#7B8794" strokeWidth="1.1" fill="none" />
      <ellipse cx={cx} cy={cy} rx="14" ry="17.5" fill={fill} stroke={stroke} strokeWidth="1" />
      <path d={`M${cx - 2.2} ${cy + 17}L${cx} ${cy + 21}L${cx + 2.2} ${cy + 17}Z`} fill={fill} stroke={stroke} strokeWidth="1" strokeLinejoin="round" />
      <ellipse cx={cx - 5} cy={cy - 6.5} rx="3" ry="5" fill="#FFFFFF" opacity="0.55" transform={`rotate(24 ${cx - 5} ${cy - 6.5})`} />
    </g>
  );
  return (
    <svg viewBox="0 0 320 112" preserveAspectRatio="xMaxYMax meet" aria-hidden="true">
      <Streamer d="M20 8Q46 30 74 12T130 20" c="#22BDB6" />
      <Streamer d="M150 4Q176 24 204 8T262 18" c="#FF7F6B" />
      <Streamer d="M70 104Q96 84 124 100T178 92" c="#F2C14E" />
      {balloon(214, 40, '#22BDB6', '#0F8D88', -8)}
      {balloon(246, 32, '#F8FBFC', '#8FA9CC', 6)}
      {balloon(278, 44, '#FF7F6B', '#D55A48', 12)}
      <Sparkle x={52} y={50} r={9} c="#22BDB6" />
      <Sparkle x={112} y={64} r={6} c="#F2C14E" />
      <Sparkle x={168} y={50} r={7} c="#FF7F6B" />
      <Sparkle x={300} y={92} r={6} c="#22BDB6" />
      {[
        [20, 66, '#F2C14E', 20],
        [84, 40, '#FF7F6B', -30],
        [140, 90, '#22BDB6', 50],
        [190, 96, '#F2C14E', -10],
        [236, 100, '#FF7F6B', 35],
      ].map(([x, y, c, r], i) => (
        <rect key={i} x={Number(x)} y={Number(y)} width="5" height="9" rx="1" fill={String(c)} transform={`rotate(${Number(r)} ${Number(x)} ${Number(y)})`} />
      ))}
    </svg>
  );
}
