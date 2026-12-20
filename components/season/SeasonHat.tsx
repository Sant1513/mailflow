import type { CSSProperties } from 'react';
import { BeanieHat, PartyHat, SantaHat } from './art';

/* Hidden inline (and shown by app/season.css with !important): without the stylesheet a hat can never appear. */
const HIDDEN: CSSProperties = { display: 'none' };

/**
 * A small hat on the Masai logo: a Santa cap at Christmas, a knitted cap in the frost days, a party hat for New Year.
 * It is in the markup of the logo all year (a few hundred bytes) but hidden by CSS (app/season.css) unless a festive look
 * is painted on <html>, so it needs no script, cannot flash, and goes with the look when a person switches it off.
 * `wordmark` sits on the first letter of "masai", `mark` on top of the round "m".
 */
export function SeasonHat({ kind, size }: { kind: 'wordmark' | 'mark'; size: number }) {
  const style: CSSProperties =
    kind === 'wordmark'
      ? { display: 'none', width: size * 1.22, left: -size * 0.16, top: -size * 0.6, transform: 'rotate(-8deg)' }
      : { display: 'none', width: size * 0.84, right: -size * 0.1, top: -size * 0.42, transform: 'rotate(17deg)' };
  return (
    <span className="season-hat" style={style} aria-hidden="true">
      <span className="hat-santa" style={HIDDEN}>
        <SantaHat />
      </span>
      <span className="hat-beanie" style={HIDDEN}>
        <BeanieHat />
      </span>
      <span className="hat-party" style={HIDDEN}>
        <PartyHat />
      </span>
    </span>
  );
}
