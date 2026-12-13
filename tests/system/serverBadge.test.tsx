import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ServerBadgeView } from '@/components/nav/ServerBadge';

describe('ServerBadgeView', () => {
  it('shows nothing until the server has answered', () => {
    expect(renderToStaticMarkup(<ServerBadgeView info={null} offline={false} />)).toBe('');
  });

  it('names the server and says so for screen readers and on hover', () => {
    const html = renderToStaticMarkup(<ServerBadgeView info={{ kind: 'oracle', label: 'Oracle server' }} offline={false} />);
    expect(html).toContain('Oracle server');
    expect(html).toContain('aria-label="Server: Oracle server"');
    expect(html).toContain('You are on the Oracle server');
    expect(html).toContain('bg-emerald-500');
  });

  it('turns amber and says it is not reachable when the last check failed', () => {
    const html = renderToStaticMarkup(<ServerBadgeView info={{ kind: 'laptop', label: 'Laptop' }} offline />);
    expect(html).toContain('bg-amber-500');
    expect(html).toContain('not reachable');
    expect(html).not.toContain('bg-emerald-500');
  });
});
