'use client';

import { useSeason } from './useSeason';

/**
 * The only thing painted over the whole app: for Christmas a string of lights along the very top edge, for the other
 * looks a thin coloured line. Static (nothing moves), above everything but never clickable, not printed. The bigger
 * flourishes (confetti, sparkles, snow) live inside the dashboard banner, never over the numbers.
 */
const BULB_COLORS = ['#FFE7A0', '#E3B857', '#E8837B', '#8FC5A6'];

function Lights() {
  return (
    <svg className="season-decor" height="34" width="100%" aria-hidden="true">
      <defs>
        <pattern id="season-lights" width="224" height="34" patternUnits="userSpaceOnUse">
          <path d="M0 4Q28 24 56 4Q84 24 112 4Q140 24 168 4Q196 24 224 4" fill="none" stroke="#9CB5A6" strokeWidth="1.2" />
          {BULB_COLORS.map((c, i) => (
            <g key={c}>
              <circle cx={28 + i * 56} cy={19} r={9} fill={c} opacity={0.26} />
              <circle cx={28 + i * 56} cy={19} r={3.6} fill={c} />
            </g>
          ))}
        </pattern>
      </defs>
      <rect width="100%" height="34" fill="url(#season-lights)" opacity="0.85" />
    </svg>
  );
}

const EDGE: Record<string, string> = {
  frost: 'linear-gradient(90deg, #9CC0EE, #3566D6, #9CC0EE)',
  midnight: 'linear-gradient(90deg, #4F5BD5, #E4C06E, #4F5BD5)',
  aqua: 'linear-gradient(90deg, #6FD0CB, #18A5A1, #6FD0CB)',
};

export function SeasonDecor() {
  const season = useSeason();
  if (!season) return null;
  if (season === 'evergreen') return <Lights />;
  return <div className="season-decor" style={{ height: 3, background: EDGE[season] }} aria-hidden="true" />;
}
