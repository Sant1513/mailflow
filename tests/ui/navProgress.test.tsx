import { describe, expect, it } from 'vitest';
import AppLink from '@/components/ui/AppLink';
import { startsNavigation } from '@/components/nav/NavProgress';

const here = { href: 'https://mailflowbymasai.vercel.app/dashboard?scope=ws', origin: 'https://mailflowbymasai.vercel.app' };
const plain = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };

describe('AppLink', () => {
  it('turns the background pre-loading off by default', () => {
    const el = AppLink({ href: '/inbox' }) as { props: { prefetch?: boolean; href: string } };
    expect(el.props.prefetch).toBe(false);
    expect(el.props.href).toBe('/inbox');
  });

  it('lets one link ask for it back', () => {
    const el = AppLink({ href: '/inbox', prefetch: true }) as { props: { prefetch?: boolean } };
    expect(el.props.prefetch).toBe(true);
  });
});

describe('startsNavigation (when the progress bar starts)', () => {
  it('starts for a link to another page of the app', () => {
    expect(startsNavigation({ href: 'https://mailflowbymasai.vercel.app/inbox' }, here, plain)).toBe(true);
    expect(startsNavigation({ href: '/campaigns?x=1' }, here, plain)).toBe(true);
  });

  it('starts when only the query changes (the dashboard filters)', () => {
    expect(startsNavigation({ href: '/dashboard?scope=org' }, here, plain)).toBe(true);
  });

  it('does not start for the page you are already on, or a #section of it', () => {
    expect(startsNavigation({ href: '/dashboard?scope=ws' }, here, plain)).toBe(false);
    expect(startsNavigation({ href: '/dashboard?scope=ws#top' }, here, plain)).toBe(false);
  });

  it('does not start for another site, a new tab, a download or a modified click', () => {
    expect(startsNavigation({ href: 'https://example.com/x' }, here, plain)).toBe(false);
    expect(startsNavigation({ href: '/inbox', target: '_blank' }, here, plain)).toBe(false);
    expect(startsNavigation({ href: '/file.csv', hasAttribute: (n) => n === 'download' }, here, plain)).toBe(false);
    expect(startsNavigation({ href: '/inbox' }, here, { ...plain, ctrlKey: true })).toBe(false);
    expect(startsNavigation({ href: '/inbox' }, here, { ...plain, metaKey: true })).toBe(false);
    expect(startsNavigation({ href: '/inbox' }, here, { ...plain, shiftKey: true })).toBe(false);
    expect(startsNavigation({ href: '/inbox' }, here, { ...plain, button: 1 })).toBe(false);
  });

  it('does not start when something already handled the click', () => {
    expect(startsNavigation({ href: '/inbox' }, here, { ...plain, defaultPrevented: true })).toBe(false);
  });

  it('does not start for a mailto: or tel: link', () => {
    expect(startsNavigation({ href: 'mailto:a@b.c' }, here, plain)).toBe(false);
    expect(startsNavigation({ href: 'tel:+911234567890' }, here, plain)).toBe(false);
  });
});
