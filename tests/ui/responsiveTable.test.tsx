import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ResponsiveTable, type RTColumn } from '@/components/ui/ResponsiveTable';
import { ChartFrame, ChartLegend } from '@/components/ui/ChartFrame';

type Row = { id: string; name: string; sent: number; opens: number; failed: number; when: string };
const rows: Row[] = [
  { id: 'a', name: 'Winter Open Day', sent: 2035, opens: 734, failed: 40, when: '13 Dec 2026' },
  { id: 'b', name: 'Scholarship Reminder', sent: 300, opens: 153, failed: 0, when: '12 Dec 2026' },
];
const columns: RTColumn<Row>[] = [
  { key: 'name', header: 'Campaign', role: 'title', cell: (r) => r.name },
  { key: 'sent', header: 'Sent', role: 'key', align: 'right', cell: (r) => r.sent.toLocaleString('en-IN') },
  { key: 'opens', header: 'Opens', role: 'key', align: 'right', cell: (r) => r.opens },
  { key: 'failed', header: 'Failed', role: 'key', align: 'right', cell: (r) => r.failed },
  { key: 'when', header: 'Updated', cell: (r) => r.when },
];

describe('ResponsiveTable', () => {
  const html = renderToStaticMarkup(<ResponsiveTable label="Campaign performance" rows={rows} rowKey={(r) => r.id} columns={columns} />);

  it('renders a real table with scoped headers and a caption for screen readers', () => {
    expect(html).toContain('<caption class="sr-only">Campaign performance</caption>');
    expect(html.match(/<th scope="col"/g)?.length).toBe(5);
    expect(html.match(/<tbody>[\s\S]*<\/tbody>/)?.[0].match(/<tr /g)?.length).toBe(2);
  });
  it('the scroll box is a labelled, focusable region', () => {
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="Campaign performance"');
    expect(html).toContain('tabindex="0"');
  });
  it('on a phone every row is a card with its title and its three key numbers visible, the rest folded away', () => {
    const cards = html.slice(html.indexOf('<ul'));
    expect(cards.match(/<li /g)?.length).toBe(2);
    expect(cards).toContain('Winter Open Day');
    for (const label of ['Sent', 'Opens', 'Failed']) expect(cards).toContain(`>${label}</dt>`);
    expect(cards).toContain('2,035');
    // the date is a "detail" column: under the native More toggle, not in the always-visible grid
    expect(cards).toContain('<details');
    expect(cards.indexOf('<details')).toBeLessThan(cards.indexOf('13 Dec 2026'));
  });
  it('the phone cards are hidden from 640 px up and the table is hidden below it', () => {
    expect(html).toMatch(/class="rt-table hidden sm:block"/);
    expect(html).toMatch(/class="rt-cards [^"]*sm:hidden"/);
  });
  it('shows the empty state instead of an empty table', () => {
    const out = renderToStaticMarkup(<ResponsiveTable label="x" rows={[]} rowKey={(r: Row) => r.id} columns={columns} empty={<p>Nothing yet</p>} />);
    expect(out).toBe('<p>Nothing yet</p>');
  });
});

describe('ChartFrame', () => {
  const labels = ['5 Dec', '6 Dec'];
  const out = renderToStaticMarkup(
    <ChartFrame label="Emails sent per day" labels={labels} series={[{ name: 'Sent', values: [10, 2500] }]} note="Last bar covers 2 of 7 days">
      <svg />
    </ChartFrame>,
  );
  it('is one named image with a written summary taken from the plotted numbers', () => {
    expect(out).toContain('role="img"');
    expect(out).toContain('aria-label="Emails sent per day. Sent: total 2,510; highest 2,500 on 6 Dec; latest 2,500 on 6 Dec."');
  });
  it('offers the same numbers as a table and states the note', () => {
    expect(out).toContain('View as table');
    expect(out).toContain('aria-pressed="false"');
    expect(out).toContain('Last bar covers 2 of 7 days');
  });
  it('has no toggle and says so when there is no data', () => {
    const empty = renderToStaticMarkup(<ChartFrame label="Nothing" labels={[]} series={[]}><svg /></ChartFrame>);
    expect(empty).not.toContain('View as table');
    expect(empty).toContain('No data in this period.');
  });
  it('legend names every series with a swatch', () => {
    const l = renderToStaticMarkup(<ChartLegend items={[{ label: 'Requested', color: 'red' }, { label: 'Approved', color: 'green', dashed: true }]} />);
    expect(l).toContain('Requested');
    expect(l).toContain('dashed');
  });
});
