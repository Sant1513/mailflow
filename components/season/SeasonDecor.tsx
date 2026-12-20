'use client';

import type { CSSProperties } from 'react';
import { useSeason } from './useSeason';

/* Positioned inline as well as in app/season.css, so a page that does not load the stylesheet can never show it in the page flow. */
const DECOR: CSSProperties = { position: 'fixed', top: 0, left: 0, right: 0, zIndex: 60, pointerEvents: 'none' };

/**
 * The garland along the very top edge of the page, one for each look: Christmas lights that twinkle, icicles in the frost
 * days, bunting for New Year's Eve and a turquoise bunting for the first days of January. Never clickable, not printed,
 * drawn once (only the lights fade in and out, and not at all for people who asked for reduced motion).
 */
const BULBS = ['#E5484D', '#F5B83D', '#3DAA6D', '#4F8FE8'];

function Lights() {
  const bulb = (x: number, y: number, c: string) => (
    <g key={`${x}-${c}`}>
      <circle cx={x} cy={y} r={10} fill={c} opacity={0.3} />
      <circle cx={x} cy={y} r={4.2} fill={c} />
      <circle cx={x - 1.2} cy={y - 1.3} r={1.2} fill="#FFFFFF" opacity={0.7} />
      <rect x={x - 2} y={y - 8} width={4} height={4.5} rx={1} fill="#4B6B58" />
    </g>
  );
  // the wire dips 11 px in a wave 56 px wide, a bulb hangs in each trough; the A and B layers alternate so the string twinkles
  const y = () => 23;
  return (
    <svg className="season-decor" style={DECOR} height="38" width="100%" aria-hidden="true">
      <defs>
        <pattern id="season-lights-a" width="224" height="38" patternUnits="userSpaceOnUse">
          <path d="M0 4Q28 26 56 4Q84 26 112 4Q140 26 168 4Q196 26 224 4" fill="none" stroke="#6F8F7C" strokeWidth="1.4" />
          {[28, 140].map((x, i) => bulb(x, y(), BULBS[i * 2] ?? '#E5484D'))}
        </pattern>
        <pattern id="season-lights-b" width="224" height="38" patternUnits="userSpaceOnUse">
          {[84, 196].map((x, i) => bulb(x, y(), BULBS[i * 2 + 1] ?? '#F5B83D'))}
        </pattern>
      </defs>
      <rect className="season-lights-a" width="100%" height="38" fill="url(#season-lights-a)" />
      <rect className="season-lights-b" width="100%" height="38" fill="url(#season-lights-b)" />
    </svg>
  );
}

function Icicles() {
  const spikes: [number, number, number][] = [
    [6, 9, 14],
    [26, 8, 28],
    [44, 10, 16],
    [66, 7, 24],
    [88, 9, 12],
    [108, 8, 30],
    [130, 10, 18],
    [150, 7, 10],
  ];
  return (
    <svg className="season-decor" style={DECOR} height="36" width="100%" aria-hidden="true">
      <defs>
        <pattern id="season-icicles" width="170" height="36" patternUnits="userSpaceOnUse">
          <rect x="0" y="0" width="170" height="4" fill="#DCEBFA" />
          {spikes.map(([x, w, l]) => (
            <g key={x}>
              <path d={`M${x - w / 2} 3L${x + w / 2} 3L${x} ${3 + l}Z`} fill="#E9F3FD" stroke="#7FA9DB" strokeWidth="1" strokeLinejoin="round" />
              <path d={`M${x - w / 4} 4L${x - w / 10} 4L${x - w / 6} ${3 + l * 0.55}Z`} fill="#FFFFFF" opacity="0.9" />
            </g>
          ))}
          <rect x="0" y="0" width="170" height="1.6" fill="#7FA9DB" opacity="0.7" />
        </pattern>
      </defs>
      <rect width="100%" height="36" fill="url(#season-icicles)" />
    </svg>
  );
}

function Bunting({ id, colours, line }: { id: string; colours: string[]; line: string }) {
  const xs = [15, 30, 45, 75, 90, 105];
  const curve = (x: number) => {
    const t = (x % 60) / 60;
    return 3 + 26 * t * (1 - t);
  };
  return (
    <svg className="season-decor" style={DECOR} height="36" width="100%" aria-hidden="true">
      <defs>
        <pattern id={id} width="120" height="36" patternUnits="userSpaceOnUse">
          <path d="M0 3Q30 29 60 3Q90 29 120 3" fill="none" stroke={line} strokeWidth="1.3" />
          {xs.map((x, i) => {
            const y = curve(x);
            return <path key={x} d={`M${x - 7.5} ${y - 0.5}L${x + 7.5} ${y - 0.5}L${x} ${y + 20}Z`} fill={colours[i % colours.length]} stroke="#00000022" strokeWidth="0.8" strokeLinejoin="round" />;
          })}
        </pattern>
      </defs>
      <rect width="100%" height="36" fill={`url(#${id})`} />
    </svg>
  );
}

export function SeasonDecor() {
  const season = useSeason();
  if (!season) return null;
  if (season === 'evergreen') return <Lights />;
  if (season === 'frost') return <Icicles />;
  if (season === 'midnight') return <Bunting id="season-bunting-m" colours={['#232C7A', '#E4C06E', '#F5E7BE', '#6F7CE0', '#E4C06E', '#232C7A']} line="#B99A4E" />;
  return <Bunting id="season-bunting-a" colours={['#18A5A1', '#FFFFFF', '#FF7F6B', '#F2C14E', '#22BDB6', '#FFFFFF']} line="#5FA9A6" />;
}
