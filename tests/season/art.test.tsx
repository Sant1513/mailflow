import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BalloonsArt, BeanieHat, GlassesArt, PartyHat, SantaHat, SceneAqua, SceneEvergreen, SceneFrost, SceneMidnight, SnowmanArt, TreeArt } from '@/components/season/art';
import { SeasonHat } from '@/components/season/SeasonHat';
import { MasaiLogo, MasaiMark } from '@/components/brand/MasaiLogo';

/**
 * The festive drawings are inline SVG, so they can be checked as markup: every one renders, is hidden from screen readers,
 * prints the same text twice (the server and the browser must agree or React warns), and the logo carries a hat that stays
 * hidden unless the stylesheet shows it (so a page without the stylesheet can never show a stray drawing).
 */
describe('festive art', () => {
  const pieces: [string, () => React.JSX.Element][] = [
    ['santa hat', () => <SantaHat />],
    ['beanie', () => <BeanieHat />],
    ['party hat', () => <PartyHat />],
    ['tree', () => <TreeArt />],
    ['snowman', () => <SnowmanArt />],
    ['glasses', () => <GlassesArt />],
    ['balloons', () => <BalloonsArt />],
    ['scene evergreen', () => <SceneEvergreen />],
    ['scene frost', () => <SceneFrost />],
    ['scene midnight', () => <SceneMidnight />],
    ['scene aqua', () => <SceneAqua />],
  ];

  it.each(pieces)('%s renders an svg hidden from screen readers, identically each time', (_name, make) => {
    const a = renderToStaticMarkup(make());
    expect(a.startsWith('<svg')).toBe(true);
    expect(a).toContain('aria-hidden="true"');
    expect(renderToStaticMarkup(make())).toBe(a);
    expect(a).not.toMatch(/NaN|undefined/);
  });

  it('the hat holder carries all three hats, each hidden inline, and is itself hidden', () => {
    const html = renderToStaticMarkup(<SeasonHat kind="wordmark" size={22} />);
    expect(html).toContain('class="season-hat"');
    expect(html.match(/display:none/g)?.length).toBe(4); // the holder and the three hats
    for (const k of ['hat-santa', 'hat-beanie', 'hat-party']) expect(html).toContain(k);
  });

  it('the logo has a hat, except the fixed-colour logo of the signing pages', () => {
    expect(renderToStaticMarkup(<MasaiLogo height={22} />)).toContain('season-hat');
    expect(renderToStaticMarkup(<MasaiMark size={36} />)).toContain('season-hat');
    expect(renderToStaticMarkup(<MasaiLogo height={28} fixed="light" />)).not.toContain('season-hat');
  });
});
