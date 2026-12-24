(() => {
  'use strict';
  // Placement outcomes: reads /api/placement-reports/placement-outcomes/data (episodes from Metabase's Etl Placement User table; the API checks
  // the person's access), counts everything here, and opens the students behind any number. Student-level: nothing is sent anywhere else.
  const DATA_URL = '/api/placement-reports/placement-outcomes/data';
  const EMBED = (() => { try { return window.self !== window.top; } catch (e) { return true; } })();
  if (EMBED) {
    try {
      const top = window.parent.document.documentElement;
      new MutationObserver(() => document.documentElement.classList.toggle('dark', top.classList.contains('dark'))).observe(top, {attributes: true, attributeFilter: ['class']});
    } catch (e) { /* not same-site */ }
  }
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const fmt = (n) => (n == null ? '–' : Number(n).toLocaleString('en-IN'));
  const pct = (a, b) => (b ? Math.round((100 * a) / b) + '%' : '–');
  const DAY = 86400000;
  const dn = (iso) => (iso ? Math.round(Date.parse(iso + 'T00:00:00Z') / DAY) : null);
  const med = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const quant = (a, p) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
  const monthOf = (d) => new Date(d * DAY).toISOString().slice(0, 7);
  const MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const mlabel = (ym) => MN[+ym.slice(5) - 1] + (ym.slice(5) === '01' ? ' ' + ym.slice(2, 4) : '');
  const STATUS = {placed: 'Placed', verballyplaced: 'Placed verbally', available: 'Available', paused: 'Paused', out_of_placement: 'Out of placement', pre_placement: 'Pre-placement'};
  const statusName = (s) => STATUS[s] || (s ? s.replace(/_/g, ' ') : '–');

  let ALL = [], TODAY = 0, ASOF = '', READ_AT = null, LISTS = [];

  // How old the rows are, in words; a warning when more than 12 hours (the download or the refresh has stopped).
  function ageNote() {
    if (!READ_AT) return '';
    const h = Math.max(0, (Date.now() - READ_AT) / 3600000);
    const t = h < 1 ? 'less than an hour ago' : h < 48 ? Math.round(h) + ' hours ago' : Math.round(h / 24) + ' days ago';
    return ' (' + t + (h > 12 ? ', older than expected: the next download may have failed' : '') + ')';
  }

  // ---------- episodes ----------
  function prepare(d) {
    ASOF = d.asOf; TODAY = dn(d.asOf); READ_AT = d.readAt ? Date.parse(d.readAt) : null;
    ALL = d.students.map((e, i) => {
      const placed = e.st === 'placed' || e.st === 'verballyplaced';
      const c = dn(e.c), o = dn(e.o || e.v);
      return Object.assign({i, placed, cd: c, od: o, jd: dn(e.j), vd: dn(e.v), ld: dn(e.l || e.o), pdd: dn(e.pd)}, e);
    });
  }
  const waiting = (e) => e.st === 'available';
  const age = (e) => (e.cd == null ? null : TODAY - e.cd);
  const toOffer = (e) => (e.placed && e.od != null && e.cd != null && e.od >= e.cd ? e.od - e.cd : null);
  const offerIn = (e, days) => e.placed && e.od != null && e.od >= TODAY - days && e.od <= TODAY;
  const intakeIn = (e, days) => e.cd != null && e.cd >= TODAY - days && e.cd <= TODAY;
  const ctcOf = (e) => (e.ctc > 0 && e.ctc < 200 ? e.ctc : null);

  // ---------- lists (drill-down) ----------
  // A number is a button holding the index of its list; the list is kept here and opened in the panel below the filters.
  function num(list, title, cls) {
    LISTS.push({list, title});
    return '<button type="button" class="num' + (cls ? ' ' + cls : '') + '" data-l="' + (LISTS.length - 1) + '">' + fmt(list.length) + '</button>';
  }
  let shown = 100, openIdx = -1, openFilter = '';
  function openList(idx) {
    openIdx = idx; shown = 100; openFilter = '';
    drawDetail();
    $('detail').hidden = false;
    $('detail').scrollIntoView({behavior: 'smooth', block: 'start'});
  }
  function drawDetail() {
    const L = LISTS[openIdx]; if (!L) return;
    const f = openFilter.trim().toLowerCase();
    const rows = f ? L.list.filter((e) => ((e.n || '') + ' ' + e.u + ' ' + e.stack + ' ' + (e.co || '')).toLowerCase().includes(f)) : L.list;
    const sorted = rows.slice().sort((a, b) => (a.cd == null ? 1e9 : a.cd) - (b.cd == null ? 1e9 : b.cd));
    const students = new Set(rows.map((e) => e.u)).size;
    let h = '<div class="head"><h2>' + esc(L.title) + '</h2><div class="btns"><button class="btn ghost" id="closeDetail" type="button">Close</button></div></div>';
    h += '<p class="muted">' + fmt(rows.length) + ' episodes, ' + fmt(students) + ' students' + (f ? ' matching "' + esc(openFilter) + '"' : '') + '. Oldest clearance first.</p>';
    h += '<input id="dq1" type="search" placeholder="Filter this list by name, code, stack or company" value="' + esc(openFilter) + '" style="font:inherit;padding:8px 14px;border:1px solid var(--line);border-radius:999px;background:var(--chip);color:var(--fg);max-width:420px">';
    h += '<div class="scroll"><table><thead><tr><th class="l">Name</th><th class="l">Student code</th><th class="l">Status</th><th class="l">Stack</th><th class="l">Type</th><th>Cleared</th><th>Waiting / days to offer</th><th>Offer</th><th class="l">Company</th><th>CTC</th></tr></thead><tbody>';
    for (const e of sorted.slice(0, shown)) {
      const days = e.placed ? toOffer(e) : age(e);
      h += '<tr><td class="l">' + esc(e.n || '(no name)') + '</td><td class="l">' + esc(e.u) + '</td><td class="l">' + esc(statusName(e.st)) + '</td><td class="l">' + esc(e.stack) + '</td><td class="l">' + esc(e.sb || '') + '</td><td>' + esc(e.c || '–') + '</td><td>' + (days == null ? '–' : fmt(Math.round(days))) + '</td><td>' + esc(e.o || e.v || '–') + '</td><td class="l">' + esc(e.co || '') + '</td><td>' + (e.ctc == null ? '' : esc(e.ctc)) + '</td></tr>';
    }
    h += '</tbody></table></div>';
    if (sorted.length > shown) h += '<div class="btns"><button class="btn ghost" id="more" type="button">Show 100 more (' + fmt(sorted.length - shown) + ' left)</button></div>';
    $('detail').innerHTML = h;
  }

  // ---------- pieces ----------
  function bars(el, items, click) {
    const max = Math.max(1, ...items.map((i) => i.v));
    $(el).innerHTML = items.map((i) => '<div class="bar"><span title="' + esc(i.k) + '">' + esc(i.k) + '</span><span><i style="width:' + (100 * i.v / max) + '%"></i></span>' + (click && i.list ? num(i.list, i.title || i.k) : '<b>' + fmt(i.v) + '</b>') + '</div>').join('');
  }
  function table(el, head, rows) {
    $(el).innerHTML = '<thead><tr>' + head.map((h, i) => '<th' + (i === 0 ? ' class="l"' : '') + '>' + h + '</th>').join('') + '</tr></thead><tbody>' + rows.map((r) => '<tr>' + r.map((c, i) => '<td' + (i === 0 ? ' class="l"' : '') + '>' + c + '</td>').join('') + '</tr>').join('') + '</tbody>';
  }
  const heat = (v, max) => (v == null ? '–' : '<span class="heat" style="background:rgba(237,3,49,' + (0.07 + 0.5 * Math.min(1, v / max)).toFixed(2) + ');color:var(--fg)">' + v + '%</span>');
  const bucketRows = (list, key, buckets) => buckets.map(([a, b, name]) => { const l = list.filter((e) => { const x = key(e); return x != null && x >= a && x < b; }); return {k: name, v: l.length, list: l}; });

  // ---------- the page ----------
  function render() {
    LISTS = []; openIdx = -1; $('detail').hidden = true;
    const stackSel = $('fStack').value, typeSel = $('fType').value, q = $('q').value.trim().toLowerCase();
    let E = ALL.filter((e) => (!stackSel || e.stack === stackSel) && (!typeSel || e.sb === typeSel));
    if (q) {
      const hit = ALL.filter((e) => ((e.n || '') + ' ' + e.u).toLowerCase().includes(q));
      if (hit.length) { LISTS.push({list: hit, title: 'Students matching "' + $('q').value.trim() + '"'}); openIdx = 0; shown = 100; openFilter = ''; drawDetail(); $('detail').hidden = false; }
    }
    const placed = E.filter((e) => e.placed), avail = E.filter(waiting), paused = E.filter((e) => e.st === 'paused');
    const students = new Map(); for (const e of E) if (!students.has(e.u)) students.set(e.u, e);
    const ttos = placed.map(toOffer).filter((x) => x != null);
    const offers30 = placed.filter((e) => offerIn(e, 30)), offers90 = placed.filter((e) => offerIn(e, 90));
    const intake30 = E.filter((e) => intakeIn(e, 30)), intake90 = E.filter((e) => intakeIn(e, 90));
    const over180 = avail.filter((e) => age(e) > 180), over365 = avail.filter((e) => age(e) > 365);
    $('fresh').textContent = 'Data as of ' + new Date(ASOF + 'T00:00:00Z').toLocaleDateString('en-IN', {dateStyle: 'medium', timeZone: 'UTC'}) + ' · ' + fmt(ALL.length) + ' episodes, ' + fmt(new Set(ALL.map((e) => e.u)).size) + ' students, read from Metabase' + ageNote() + (E.length !== ALL.length ? ' · showing ' + fmt(E.length) + ' after filters' : '');

    // tiles
    const tile = (label, list, title, sub) => '<div class="card tile"><span class="muted">' + label + '</span><span class="big">' + num(list, title, 'big') + '</span><span class="muted">' + sub + '</span></div>';
    $('tiles').innerHTML =
      tile('Placement episodes', E, 'All episodes', fmt(students.size) + ' different students') +
      tile('Placed or verbally placed', placed, 'Placed', pct(placed.length, E.length) + ' of episodes') +
      tile('Waiting (available)', avail, 'Waiting (available)', fmt(over180.length) + ' for over 180 days') +
      tile('Paused', paused, 'Paused', fmt(paused.filter((e) => e.pdd != null && e.pdd < TODAY).length) + ' past their pause date') +
      tile('Offers, last 30 days', offers30, 'Offers in the last 30 days', fmt(offers90.length) + ' in 90 days') +
      '<div class="card tile"><span class="muted">Median days to offer</span><span class="big num big">' + (med(ttos) == null ? '–' : Math.round(med(ttos))) + '</span><span class="muted">1 in 4 waited over ' + (quant(ttos, 0.75) == null ? '–' : Math.round(quant(ttos, 0.75))) + '</span></div>';

    // stacks (needed by alerts)
    const stackNames = Object.entries(E.reduce((m, e) => { m[e.stack] = (m[e.stack] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
    const topStacks = stackNames.slice(0, 12);
    const stackRows = (names) => names.map((s) => { const g = E.filter((e) => e.stack === s); return {s, g, p: g.filter((e) => e.placed), a: g.filter(waiting), pa: g.filter((e) => e.st === 'paused'), o: g.filter((e) => e.st === 'out_of_placement'), i90: g.filter((e) => intakeIn(e, 90)), o90: g.filter((e) => e.placed && offerIn(e, 90))}; });
    const SR = stackRows(topStacks);

    // alerts
    const A = [];
    A.push([intake90.length > offers90.length * 3 ? 'r' : 'a', 'Queue against offers', num(intake90, 'Cleared into placement, last 90 days') + ' students cleared in the last 90 days; ' + num(offers90, 'Offers, last 90 days') + ' offers in the same time. Last 30 days: ' + num(intake30, 'Cleared, last 30 days') + ' new, ' + num(offers30, 'Offers, last 30 days') + ' offers.']);
    const starved = SR.filter((r) => r.i90.length >= 30 && r.o90.length * 10 <= r.i90.length);
    if (starved.length) A.push(['r', 'Stacks filling faster than they place', starved.map((r) => esc(r.s) + ': ' + num(r.i90, r.s + ' cleared, last 90 days') + ' new, ' + num(r.o90, r.s + ' offers, last 90 days') + ' offers').join(' · ')]);
    if (avail.length) A.push([over180.length * 2 > avail.length ? 'r' : 'a', 'Long waits in the pool', num(over180, 'Waiting over 180 days') + ' of ' + fmt(avail.length) + ' available students have waited over 180 days, ' + num(over365, 'Waiting over a year') + ' of them over a year. Decide who is really live.']);
    const pastPause = paused.filter((e) => e.pdd != null && e.pdd < TODAY), writeOff = paused.filter((e) => /write-off/i.test(e.ss || ''));
    if (paused.length) A.push(['a', 'Paused list', num(pastPause, 'Paused, past their pause date') + ' of ' + fmt(paused.length) + ' paused students are past their pause date (' + num(pastPause.filter((e) => TODAY - e.pdd > 90), 'Paused, over 90 days past') + ' by over 90 days); ' + num(writeOff, 'Paused with reason write-off') + ' are marked write-off.']);
    const verbal = E.filter((e) => e.st === 'verballyplaced'), verbal30 = verbal.filter((e) => e.vd != null && TODAY - e.vd > 30);
    if (verbal.length) A.push(['a', 'Verbal offers waiting for a letter', num(verbal30, 'Verbally placed over 30 days') + ' of ' + fmt(verbal.length) + ' verbal offers are over 30 days old, ' + num(verbal.filter((e) => e.vd != null && TODAY - e.vd > 60), 'Verbally placed over 60 days') + ' over 60 days.']);
    const yr = new Date(ASOF + 'T00:00:00Z').getUTCFullYear(), offY = (y) => placed.filter((e) => e.od != null && new Date(e.od * DAY).getUTCFullYear() === y);
    A.push(['a', 'Offers this year against last', num(offY(yr), 'Offers in ' + yr) + ' offers so far in ' + yr + ', against ' + num(offY(yr - 1), 'Offers in ' + (yr - 1)) + ' in ' + (yr - 1) + '.']);
    const strong = SR.filter((r) => r.g.length >= 100).sort((x, y) => y.p.length / y.g.length - x.p.length / x.g.length)[0];
    if (strong) A.push(['g', 'Strongest stack so far', esc(strong.s) + ' placed ' + num(strong.p, strong.s + ' placed') + ' of ' + fmt(strong.g.length) + ' episodes (' + pct(strong.p.length, strong.g.length) + ').']);
    $('alerts').innerHTML = A.map((a) => '<div class="alert ' + (a[0] === 'a' ? '' : a[0]) + '"><b>' + a[1] + '</b><span>' + a[2] + '</span></div>').join('');

    // monthly chart: last 18 months
    const months = []; { const d = new Date(TODAY * DAY); let y = d.getUTCFullYear(), m = d.getUTCMonth(); for (let k = 0; k < 18; k++) { months.unshift(y + '-' + String(m + 1).padStart(2, '0')); m--; if (m < 0) { m = 11; y--; } } }
    const byMonth = (list, key) => { const m = {}; for (const e of list) { const v = key(e); if (v != null) (m[monthOf(v)] = m[monthOf(v)] || []).push(e); } return m; };
    const inM = byMonth(E, (e) => e.cd), ofM = byMonth(placed, (e) => e.od), joM = byMonth(E.filter((e) => e.placed), (e) => e.jd);
    const series = months.map((m) => [m, inM[m] || [], ofM[m] || [], joM[m] || []]);
    const mx = Math.max(1, ...series.flatMap((r) => [r[1].length, r[2].length, r[3].length]));
    const W = 1180, H = 250, L = 36, B = 26, T = 8, bw = (W - L) / series.length, hh = (v) => (H - T - B) * v / mx;
    let svg = '<svg class="trend" viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="New entrants, offers and joinings by month">';
    for (let i = 0; i <= 4; i++) { const y = T + (H - T - B) * (1 - i / 4); svg += '<line x1="' + L + '" x2="' + W + '" y1="' + y + '" y2="' + y + '" stroke="var(--hair)"/><text x="' + (L - 6) + '" y="' + (y + 4) + '" text-anchor="end">' + Math.round(mx * i / 4) + '</text>'; }
    series.forEach((r, i) => {
      const x = L + i * bw, w = bw * 0.26;
      [[r[1], 'var(--bar)', 'Cleared'], [r[2], 'var(--ink)', 'Offers'], [r[3], 'var(--ok)', 'Joinings']].forEach(([l, c, t], k) => {
        LISTS.push({list: l, title: t + ' · ' + mlabel(r[0])});
        svg += '<rect data-l="' + (LISTS.length - 1) + '" x="' + (x + bw * 0.1 + k * (w + 2)) + '" y="' + (H - B - hh(l.length)) + '" width="' + w + '" height="' + hh(l.length) + '" rx="2" fill="' + c + '"><title>' + mlabel(r[0]) + ' · ' + t + ': ' + l.length + '</title></rect>';
      });
      svg += '<text x="' + (x + bw / 2) + '" y="' + (H - 8) + '" text-anchor="middle">' + mlabel(r[0]) + '</text>';
    });
    $('trend').innerHTML = svg + '</svg>';

    // status and time to offer
    const stCount = {}; for (const e of E) (stCount[e.st] = stCount[e.st] || []).push(e);
    bars('status', Object.entries(stCount).sort((a, b) => b[1].length - a[1].length).map(([k, l]) => ({k: statusName(k), v: l.length, list: l, title: statusName(k)})), true);
    $('ttoNote').textContent = fmt(ttos.length) + ' placed episodes with both dates. Median ' + (med(ttos) == null ? '–' : Math.round(med(ttos))) + ' days, 9 in 10 within ' + (quant(ttos, 0.9) == null ? '–' : Math.round(quant(ttos, 0.9))) + '.';
    bars('tto', bucketRows(placed, toOffer, [[0, 30, '0 to 30 days'], [30, 60, '30 to 60'], [60, 90, '60 to 90'], [90, 180, '90 to 180'], [180, 365, '180 to 365'], [365, 1e9, 'over 365']]).map((b) => Object.assign(b, {title: 'Days to offer · ' + b.k})), true);

    // waiting pool
    bars('age', bucketRows(avail, age, [[-1e9, 15, '0 to 15 days'], [15, 30, '15 to 30'], [30, 60, '30 to 60'], [60, 90, '60 to 90'], [90, 180, '90 to 180'], [180, 365, '180 to 365'], [365, 1e9, 'over 365']]).map((b) => Object.assign(b, {title: 'Waiting ' + b.k})), true);
    table('poolStack', ['Stack', 'Waiting', 'Median days waiting', 'Over 90 days'], SR.filter((r) => r.a.length).sort((a, b) => b.a.length - a.a.length).map((r) => { const ages = r.a.map(age).filter((x) => x != null), o90 = r.a.filter((e) => age(e) > 90); return [esc(r.s), num(r.a, r.s + ' waiting'), fmt(Math.round(med(ages) || 0)), num(o90, r.s + ' waiting over 90 days') + ' (' + pct(o90.length, r.a.length) + ')']; }));

    // stacks table
    table('stacks', ['Stack', 'Episodes', 'Placed', 'Placed share', 'Waiting', 'Paused', 'Out', 'Median days to offer', 'New entrants 90d', 'Offers 90d', 'Median CTC'], SR.map((r) => { const m = med(r.p.map(toOffer).filter((x) => x != null)), c = med(r.p.map(ctcOf).filter((x) => x != null)); return [esc(r.s), num(r.g, r.s + ' episodes'), num(r.p, r.s + ' placed'), pct(r.p.length, r.g.length), num(r.a, r.s + ' waiting'), num(r.pa, r.s + ' paused'), num(r.o, r.s + ' out of placement'), m == null ? '–' : Math.round(m), num(r.i90, r.s + ' cleared, last 90 days'), num(r.o90, r.s + ' offers, last 90 days'), c == null ? '–' : c]; }));

    // cohorts: last 24 clearance months
    const cm = []; { const d = new Date(TODAY * DAY); let y = d.getUTCFullYear(), m = d.getUTCMonth(); for (let k = 0; k < 24; k++) { cm.unshift(y + '-' + String(m + 1).padStart(2, '0')); m--; if (m < 0) { m = 11; y--; } } }
    table('cohorts', ['Cleared in', 'Students', 'Placed so far', 'Placed share', 'Offer ≤ 30 days', '≤ 60 days', '≤ 90 days'], cm.map((m) => { const g = inM[m] || []; const w = (d) => g.filter((e) => { const t = toOffer(e); return t != null && t <= d; }); const pl = g.filter((e) => e.placed); const share = (l) => (g.length ? Math.round(100 * l.length / g.length) : null); return [mlabel(m) + ' ' + m.slice(0, 4), num(g, 'Cleared in ' + m), num(pl, 'Cleared in ' + m + ', placed'), heat(share(pl), 60), heat(share(w(30)), 50), heat(share(w(60)), 50), heat(share(w(90)), 50)]; }));

    // groups: type, plan
    const grp = (key, el, label, names) => table(el, [label, 'Episodes', 'Placed', 'Waiting', 'Paused', 'Out', 'Median days', 'Offers 90d'], names.map((n) => { const g = E.filter((e) => (e[key] || '(blank)') === n); const p = g.filter((e) => e.placed); const m = med(p.map(toOffer).filter((x) => x != null)); return [esc(n), num(g, n), num(p, n + ' placed') + ' (' + pct(p.length, g.length) + ')', num(g.filter(waiting), n + ' waiting'), num(g.filter((e) => e.st === 'paused'), n + ' paused'), num(g.filter((e) => e.st === 'out_of_placement'), n + ' out'), m == null ? '–' : Math.round(m), num(p.filter((e) => offerIn(e, 90)), n + ' offers, last 90 days')]; }));
    const names = (key, n) => Object.entries(E.reduce((m, e) => { const k = e[key] || '(blank)'; m[k] = (m[k] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]).slice(0, n).map((x) => x[0]);
    grp('sb', 'subs', 'Type', names('sb', 10)); grp('pap', 'pap', 'Plan', names('pap', 10));

    // companies
    const coBy = (list) => { const m = {}; for (const e of list) if (e.co) (m[e.co] = m[e.co] || []).push(e); return m; };
    const coAll = coBy(placed), coRec = coBy(placed.filter((e) => offerIn(e, 90)));
    const top = (m, n) => Object.entries(m).sort((a, b) => b[1].length - a[1].length).slice(0, n).map(([k, l]) => ({k, v: l.length, list: l, title: 'Placed at ' + k}));
    const coCounts = Object.values(coAll).map((l) => l.length).sort((a, b) => b - a);
    $('coNote').textContent = fmt(coCounts.length) + ' companies in all; ' + fmt(coCounts.filter((n) => n === 1).length) + ' hired only one. The top 10 hold ' + pct(coCounts.slice(0, 10).reduce((a, b) => a + b, 0), placed.filter((e) => e.co).length) + ' of the offers. Company names are shown as stored, so spelling variants count separately.';
    bars('coAll', top(coAll, 10), true); bars('coRec', top(coRec, 10), true);

    // pay
    const withCtc = placed.filter((e) => ctcOf(e) != null);
    $('payNote').textContent = 'CTC as stored (looks like lakh per year). ' + fmt(withCtc.length) + ' of ' + fmt(placed.length) + ' placed episodes have it, so these figures cover ' + pct(withCtc.length, placed.length) + '.';
    bars('ctc', bucketRows(withCtc, ctcOf, [[0, 3, 'under 3'], [3, 5, '3 to 5'], [5, 8, '5 to 8'], [8, 12, '8 to 12'], [12, 20, '12 to 20'], [20, 1e9, '20 and over']]).map((b) => Object.assign(b, {title: 'CTC ' + b.k})), true);
    table('ctcYear', ['Offer year', 'Placed episodes', 'Median CTC'], [yr - 3, yr - 2, yr - 1, yr].map((y) => { const l = offY(y); const c = med(l.map(ctcOf).filter((x) => x != null)); return [y, num(l, 'Offers in ' + y), c == null ? '–' : c]; }));
    const cnt = (key) => { const m = {}; for (const e of placed) if (e[key]) m[e[key]] = (m[e[key]] || 0) + 1; return Object.entries(m).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + ' ' + fmt(v)).join(' · '); };
    $('jobMix').textContent = 'Job type of placed episodes: ' + (cnt('pt') || 'not recorded') + '. Working mode: ' + (cnt('wm') || 'not recorded') + '.';

    // loose ends
    const noLetter = placed.filter((e) => !e.o), noJoin = placed.filter((e) => e.jd == null), noElig = avail.filter((e) => !e.el), pausedSoon = paused.filter((e) => e.pdd != null && e.pdd >= TODAY && e.pdd < TODAY + 7);
    table('loose', ['What', 'Students', 'Why it matters'], [
      ['Paused, pause date already passed', num(pastPause, 'Paused, past their pause date'), 'Neither back in the pool nor out. ' + fmt(pastPause.filter((e) => TODAY - e.pdd > 90).length) + ' are over 90 days past.'],
      ['Paused, back within 7 days', num(pausedSoon, 'Paused, back within 7 days'), 'They will join the waiting pool: plan the re-entry.'],
      ['Paused with reason write-off', num(writeOff, 'Paused with reason write-off'), 'Candidates to move to out of placement.'],
      ['Verbally placed over 30 days', num(verbal30, 'Verbally placed over 30 days'), 'Of ' + fmt(verbal.length) + '. The offer letter is probably stuck.'],
      ['Placed, no offer letter date', num(noLetter, 'Placed without an offer letter date'), 'Of ' + fmt(placed.length) + ' placed episodes.'],
      ['Placed, no joining date', num(noJoin, 'Placed without a joining date'), 'Cannot confirm who has joined.'],
      ['Available, eligibility blank', num(noElig, 'Available with blank eligibility'), 'Of ' + fmt(avail.length) + ' available.'],
    ].map((r) => [r[0], r[1], '<span style="white-space:normal;display:inline-block;text-align:left">' + r[2] + '</span>']));

    // coach and pods
    const ecBlank = E.filter((e) => !e.ec).length;
    $('ecNote').textContent = 'The coach (EC) is blank on ' + pct(ecBlank, E.length) + ' of episodes, so the coach table covers the rest.';
    const side = (key, el, label, nameList) => table(el, [label, 'Episodes', 'Placed', 'Waiting', 'Paused', 'Out'], nameList.map((n) => { const g = E.filter((e) => e[key] === n); return [esc(n), num(g, n), num(g.filter((e) => e.placed), n + ' placed'), num(g.filter(waiting), n + ' waiting'), num(g.filter((e) => e.st === 'paused'), n + ' paused'), num(g.filter((e) => e.st === 'out_of_placement'), n + ' out')]; }));
    const uniq = (key) => Object.entries(E.reduce((m, e) => { if (e[key]) m[e[key]] = (m[e[key]] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
    side('ec', 'ec', 'Coach', uniq('ec')); side('pod', 'pods', 'Pod', uniq('pod'));

    // revenue
    const vc = (key, title) => { const m = {}; for (const e of E) if (e[key]) (m[e[key]] = m[e[key]] || []).push(e); return '<h3 class="sm">' + title + '</h3><div class="bars" data-k="' + key + '"></div>'; };
    $('rev').innerHTML = vc('rv', 'Revenue case') + vc('isa', 'ISA status') + vc('ds', 'Disbursal status');
    for (const [key, title] of [['rv', 'Revenue case'], ['isa', 'ISA status'], ['ds', 'Disbursal status']]) {
      const m = {}; for (const e of E) if (e[key]) (m[e[key]] = m[e[key]] || []).push(e);
      const items = Object.entries(m).sort((a, b) => b[1].length - a[1].length).slice(0, 8).map(([k, l]) => ({k, v: l.length, list: l, title: title + ' · ' + k}));
      const host = document.querySelector('#rev [data-k="' + key + '"]');
      const max = Math.max(1, ...items.map((i) => i.v));
      host.innerHTML = items.map((i) => '<div class="bar"><span title="' + esc(i.k) + '">' + esc(i.k) + '</span><span><i style="width:' + (100 * i.v / max) + '%"></i></span>' + num(i.list, i.title) + '</div>').join('') || '<p class="muted">Not recorded.</p>';
    }

    // data to fix
    const dupStudents = ALL.length - new Set(ALL.map((e) => e.u)).size;
    $('dq').innerHTML = [
      fmt(noLetter.length) + ' placed episodes have no offer letter date, ' + fmt(noJoin.length) + ' have no joining date, and CTC is filled for ' + fmt(withCtc.length) + ' of ' + fmt(placed.length) + '.',
      'The coach (EC) is blank on ' + fmt(ecBlank) + ' of ' + fmt(E.length) + ' episodes.',
      'The reason behind a status (sub status) is blank on ' + pct(E.filter((e) => !e.ss).length, E.length) + ' of episodes.',
      'The same student has several rows: ' + fmt(dupStudents) + ' extra rows. Count students and episodes separately.',
      'Company names are not unified, so company counts are a lower bound for the larger names.',
      'Status is only the current one: an offer later revoked or written off is not counted as placed, so offer counts for older months can read low.',
    ].map((x) => '<li>' + x + '</li>').join('');
  }

  // ---------- start ----------
  function fillFilters() {
    const stacks = Object.entries(ALL.reduce((m, e) => { m[e.stack] = (m[e.stack] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]);
    const types = Object.entries(ALL.reduce((m, e) => { if (e.sb) m[e.sb] = (m[e.sb] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]);
    $('fStack').innerHTML = '<option value="">All stacks</option>' + stacks.map(([k, n]) => '<option value="' + esc(k) + '">' + esc(k) + ' (' + fmt(n) + ')</option>').join('');
    $('fType').innerHTML = '<option value="">All student types</option>' + types.map(([k, n]) => '<option value="' + esc(k) + '">' + esc(k) + ' (' + fmt(n) + ')</option>').join('');
  }
  function start(d) {
    prepare(d); fillFilters(); render();
    $('jump').innerHTML = [['attention', 'Attention'], ['trendCard', 'Trend'], ['poolCard', 'Pool'], ['stackCard', 'Stacks'], ['cohortCard', 'Cohorts'], ['coCard', 'Companies'], ['looseCard', 'Loose ends']].map(([id, t]) => '<a href="#' + id + '">' + t + '</a>').join('');
  }
  function fail(e) { $('fresh').textContent = e && e.message ? e.message : 'The data could not be loaded.'; }
  const getData = () => fetch(DATA_URL, {credentials: 'same-origin'}).then((r) => r.json().catch(() => ({})).then((j) => { if (!r.ok) throw new Error(j.error || 'The data could not be loaded.'); return j; }));

  document.addEventListener('click', (ev) => {
    const t = ev.target.closest('[data-l]');
    if (t) { openList(+t.getAttribute('data-l')); return; }
    if (ev.target.id === 'closeDetail') $('detail').hidden = true;
    if (ev.target.id === 'more') { shown += 100; drawDetail(); }
  });
  document.addEventListener('input', (ev) => { if (ev.target.id === 'dq1') { openFilter = ev.target.value; shown = 100; const pos = ev.target.selectionStart; drawDetail(); const i = $('dq1'); i.focus(); i.setSelectionRange(pos, pos); } });
  for (const id of ['fStack', 'fType']) $(id).addEventListener('change', render);
  let timer = null;
  $('q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(render, 250); });
  $('clear').addEventListener('click', () => { $('q').value = ''; $('fStack').value = ''; $('fType').value = ''; render(); });
  $('refresh').onclick = () => {
    const b = $('refresh'); b.disabled = true; b.textContent = 'Reading Metabase…';
    fetch(DATA_URL.replace(/\/data$/, '/refresh'), {method: 'POST', credentials: 'same-origin'})
      .then((r) => r.json().catch(() => ({})).then((j) => ({ok: r.ok && j.ok !== false, j})))
      .then(({ok, j}) => { if (!ok) throw new Error(j.error || 'Metabase could not be read.'); return getData().then(start); })
      .catch((e) => { $('fresh').textContent = e.message; })
      .then(() => { b.disabled = false; b.textContent = 'Refresh from Metabase'; });
  };
  getData().then(start).catch(fail);
})();
