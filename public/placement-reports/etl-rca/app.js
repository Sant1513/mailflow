(() => {
  'use strict';
  // ---------- inside MailFlow ----------
  // The page runs in a frame on /placement-reports/etl-rca. It reads its data from the API (which checks the person's access), follows
  // MailFlow's theme, and writes its filters back to MailFlow's address so a copied link opens the same view.
  const DATA_URL = '/api/placement-reports/etl-rca/data';
  const EMBED = (() => { try { return window.self !== window.top; } catch (e) { return true; } })();
  const host = () => { try { return EMBED ? window.parent : window; } catch (e) { return window; } };
  if (EMBED) {
    try {
      const top = window.parent.document.documentElement;
      new MutationObserver(() => document.documentElement.classList.toggle('dark', top.classList.contains('dark'))).observe(top, {attributes: true, attributeFilter: ['class']});
    } catch (e) { /* not same-site */ }
  }

  // ---------- windows and shared rules ----------
  const WIN = [
    {k: '7', label: 'Last 7 days', thr: 0},
    {k: '14', label: 'Last 14 days', thr: 1},
    {k: '30', label: 'Last 30 days', thr: null},
    {k: 'd', label: 'This month', thr: 3},
    {k: '1', label: 'Last month', thr: 3},
    {k: '2', label: 'Last 2 months', thr: 7},
  ];
  const WK = {};
  WIN.forEach((w) => { WK[w.k] = w; });
  const elig = (s, w) => s['e' + w.k] === 1;
  const shortlisted = (s) => s.rs === 'Yes' || s.rs === 'Maybe';
  const ready = (s) => shortlisted(s) || (s.emp !== null && s.emp !== undefined && s.emp >= 70);
  const PAP = ['PAP', 'New PAP', 'Old PAP'];
  const recW = (w) => (w.thr === null ? WK.d : w);
  const recField = (w) => 'rec' + recW(w).k;
  const recWin = (w) => recW(w).label;
  const PROF = {went_quiet: {f: (s) => s.opt1 >= 3 && s.optd === 0 && s.recd >= 5}};
  const EXP_ORDER = ['Fresher', '1 Year Experience', '2 Years Experience', '2–5 Years Experience', '5+ Years Experience', 'Not profiled'];
  const CTC_ORDER = ['0–3 LPA', '3–5 LPA', '5–10 LPA', '10–15 LPA', '15–20 LPA', '20–25 LPA', '25+ LPA', 'Not profiled'];
  const GAPS = ['0-7 days', '8-14 days', '15-30 days', '31-45 days', 'Over 45 days', 'Never'];

  // ---------- helpers ----------
  const $ = (id) => document.getElementById(id);
  const el = (tag, props, kids) => {
    const e = document.createElement(tag);
    if (props) Object.keys(props).forEach((k) => { if (k === 'class') e.className = props[k]; else if (k === 'text') e.textContent = props[k]; else e.setAttribute(k, props[k]); });
    (kids || []).forEach((c) => e.append(c));
    return e;
  };
  const svg = (tag, props, kids) => {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    if (props) Object.keys(props).forEach((k) => { if (k === 'text') e.textContent = props[k]; else e.setAttribute(k, props[k]); });
    (kids || []).forEach((c) => e.append(c));
    return e;
  };
  const fmt = (v) => (v === null || v === undefined || Number.isNaN(v) ? '—' : Number(v).toLocaleString('en-IN'));
  const pct = (n, d) => (d ? Math.round((n / d) * 100) : null);
  const sum = (rows, f) => rows.reduce((t, s) => t + (Number(s[f]) || 0), 0);
  const mdays = (vals) => { const m = median(vals); return m === null ? null : Math.round(m); };
  const median = (vals) => { const v = vals.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b); const n = v.length; return n ? (n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2) : null; };
  const quant = (vals, q) => { const v = vals.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b); if (!v.length) return null; const i = (v.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i); return Math.round(v[lo] + (v[hi] - v[lo]) * (i - lo)); };
  const heat = (p) => (p === null || p === undefined ? '' : 'color-mix(in srgb, var(--bad) ' + Math.round(p * 0.35) + '%, transparent)');
  const signed = (v) => (v === null || v === undefined ? '—' : (v > 0 ? '+' : '') + v + '%');
  const lpa = (v) => (v === null || v === undefined ? '—' : Math.round(v * 10) / 10 + ' LPA');
  const day = (iso) => (iso ? new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', {day: 'numeric', month: 'short', timeZone: 'UTC'}) : '—');
  const longDate = (iso) => (iso ? new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', {day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'}) : '—');
  const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const by = (rows, key) => { const o = {}; rows.forEach((r) => { const k = r[key] === null || r[key] === undefined || r[key] === '' ? 'Not recorded' : String(r[key]); (o[k] = o[k] || []).push(r); }); return o; };
  const numBtn = (text, onClick, cls) => { const b = el('button', {class: 'num' + (cls ? ' ' + cls : ''), type: 'button', text}); b.addEventListener('click', onClick); return b; };
  const numCell = (n, onClick) => {
    const c = el('td');
    if (n === null || n === undefined) { c.textContent = '—'; c.className = 'na'; return c; }
    if (onClick && n > 0) c.append(numBtn(fmt(n), onClick)); else c.textContent = fmt(n);
    return c;
  };
  const pctCell = (p, onClick, noHeat) => {
    const c = el('td');
    if (p === null || p === undefined) { c.textContent = '—'; c.className = 'na'; return c; }
    if (onClick) c.append(numBtn(p + '%', onClick)); else c.textContent = p + '%';
    if (!noHeat) c.style.background = heat(p);
    return c;
  };
  const th = (t, left) => el('th', {class: left ? 'l' : '', text: t});
  const td = (t, cls) => el('td', {class: cls || '', text: t === null || t === undefined || t === '' ? '—' : String(t)});
  const tag = (t) => el('td', {class: 'l'}, [el('span', {class: 'tag', text: t})]);
  const table = (id, heads, rows) => { $(id).replaceChildren(el('thead', null, [el('tr', null, heads)]), el('tbody', null, rows)); };

  // ---------- state ----------
  let ALL = [], STACKS = [], META = {}, PLACED = [], IIT = [], WEEKS = [], WEEKLY = [];
  let VIEW = [], PV = [], IV = [], WV = [], W = WK['30'], current = null;
  const F = {tab: 'overview', stack: '', prog: '', w: '30'};
  const match = (x) => (!F.stack || x.stack === F.stack) && (!F.prog || x.prog === F.prog);
  const matchProg = (x) => !F.prog || x.prog === F.prog;
  const scopeText = () => (F.stack || 'All stacks') + (F.prog ? ', ' + F.prog : '');
  const wl = () => W.label.toLowerCase();

  // ---------- measures ----------
  const optLife = (g) => pct(sum(g, 'optt'), sum(g, 'rect'));
  const M = (g, w) => {
    w = w || W;
    const rw = recW(w), rf = 'rec' + rw.k, o = 'opt' + w.k, p = 'opp' + w.k, i = 'int' + w.k;
    const base = g.filter((s) => elig(s, w)), baseR = g.filter((s) => elig(s, rw));
    const applied = base.filter((s) => s[o] > 0), gotOpp = base.filter((s) => s[p] > 0), inter = base.filter((s) => s[i] > 0);
    const r = {g, base, baseR, applied, gotOpp, inter, notApplied: base.filter((s) => s[o] === 0), appliedNoOpp: applied.filter((s) => s[p] === 0), oppNoInt: gotOpp.filter((s) => s[i] === 0),
      low: baseR.filter((s) => s[rf] <= rw.thr), recs: sum(baseR, rf), red: g.filter((s) => s.tier === 'Red')};
    r.recsPer = baseR.length ? Math.round((r.recs / baseR.length) * 10) / 10 : null;
    r.recsMed = median(baseR.map((s) => s[rf]));
    r.optRate = pct(sum(baseR, 'opt' + rw.k), r.recs);
    r.appliedP = pct(applied.length, base.length); r.oppP = pct(gotOpp.length, base.length); r.intP = pct(inter.length, base.length);
    r.lowP = pct(r.low.length, baseR.length); r.naP = pct(r.notApplied.length, base.length);
    r.appNoOppP = pct(r.appliedNoOpp.length, applied.length); r.oppNoIntP = pct(r.oppNoInt.length, gotOpp.length);
    return r;
  };
  const blockerOf = (g) => {
    const m = M(g, WK['30']), ol = optLife(g);
    if (m.lowP >= 30) return 'Thin supply';
    if (m.recsMed >= 10 && ol < 17) return 'Check role fit';
    if (m.naP >= 65) return 'Disengaged';
    if (m.appNoOppP >= 60) return 'Low shortlisting';
    return 'Interview conversion';
  };
  const winRange = (k) => {
    const a = META.asOf, y = +a.slice(0, 4), mo = +a.slice(5, 7);
    const first = (yy, mm) => new Date(Date.UTC(yy, mm - 1, 1)).toISOString().slice(0, 10);
    if (k === '7') return [addDays(a, -6), a];
    if (k === '14') return [addDays(a, -13), a];
    if (k === '30') return [addDays(a, -29), a];
    if (k === 'd') return [first(y, mo), a];
    if (k === '1') return [first(y, mo - 1), addDays(first(y, mo), -1)];
    return [first(y, mo - 2), addDays(first(y, mo), -1)];
  };
  const fullTime = (p) => p.ctc !== null && p.type !== 'Internship';
  const P = (pl, iv, w) => {
    const [a, b] = winRange((w || W).k);
    const inWin = pl.filter((p) => p.offer && p.offer >= a && p.offer <= b);
    const avail = iv.filter((x) => x.status === 'available').length;
    return {all: pl, inWin, avail, rate: avail >= 10 ? pct(pl.length, pl.length + avail) : null, ctc: median(pl.filter(fullTime).map((p) => p.ctc)), ttp: mdays(pl.map((p) => p.ttp)), companies: new Set(pl.map((p) => p.company)).size};
  };

  // ---------- report panel ----------
  const SCOLS = [
    ['u', 'Username', 1], ['course', 'Course', 1], ['stack', 'Stack', 1], ['prog', 'Programme', 1], ['pap', 'PAP flag', 1], ['persona', 'Persona', 1],
    ['days', 'Days since clearance'], ['recd', 'Recs sent, this month'], ['opt30', 'Opt-ins, 30d'], ['opp30', 'Opportunities, 30d'], ['int30', 'Interviews, 30d'],
    ['intt', 'Interviews, total'], ['dAny', 'Days since last opp or interview'], ['optp', 'Opt-in %, lifetime'], ['idle', 'Days since last active'], ['rs', 'Recruiter shortlist', 1], ['risk', 'Risk score'], ['tier', 'Risk tier', 1],
  ];
  const PCOLS = [['u', 'Username', 1], ['course', 'Course', 1], ['stack', 'Stack', 1], ['company', 'Company', 1], ['ctc', 'CTC (LPA)'], ['type', 'Type', 1], ['offer', 'Offer date', 1], ['ttp', 'Days from clearance to offer'], ['owner', 'BD owner', 1], ['status', 'Status', 1]];
  const ICOLS = [['u', 'Username', 1], ['course', 'Course', 1], ['stack', 'Stack', 1], ['prog', 'Programme', 1], ['status', 'Placement status', 1], ['elig', 'Eligibility', 1], ['sub', 'Sub-status', 1]];
  const KINDS = {
    s: {cols: SCOLS, breaks: [['stack', 'By stack'], ['prog', 'By programme'], ['tier', 'By risk tier'], ['pap', 'By PAP flag']]},
    p: {cols: PCOLS, breaks: [['stack', 'By stack'], ['company', 'By company'], ['owner', 'By BD owner']]},
    i: {cols: ICOLS, breaks: [['stack', 'By stack'], ['elig', 'By eligibility'], ['course', 'By course']]},
  };
  const tierOrder = {Red: 0, Amber: 1, Watch: 2};
  const breakdown = (rows, field, title) => {
    const c = {};
    rows.forEach((s) => { const v = s[field] === null || s[field] === undefined || s[field] === '' ? 'Not recorded' : String(s[field]); c[v] = (c[v] || 0) + 1; });
    const keys = Object.keys(c).sort((a, b) => c[b] - c[a]).slice(0, 8), top = keys.length ? c[keys[0]] : 1;
    return el('div', {class: 'bars'}, [el('p', {class: 'muted', text: title})].concat(keys.map((k) => {
      const bar = el('i'); bar.style.width = Math.max(2, (c[k] / top) * 100) + '%';
      return el('div', {class: 'bar'}, [el('span', {text: k, title: k}), el('div', null, [bar]), el('b', {text: fmt(c[k])})]);
    })));
  };
  const showReport = (title, chips, rows, opt) => {
    opt = opt || {};
    const kind = opt.kind || 's', K = KINDS[kind];
    if (kind === 's') rows = rows.slice().sort((a, b) => (tierOrder[a.tier] - tierOrder[b.tier]) || (b.risk - a.risk) || ((b.days || 0) - (a.days || 0)));
    else if (kind === 'p') rows = rows.slice().sort((a, b) => (b.offer || '').localeCompare(a.offer || ''));
    current = {title, rows, q: opt.q || null, cols: K.cols};
    $('report').hidden = false;
    $('copylink').hidden = $('save').hidden = !opt.q;
    $('copylink').textContent = 'Copy link';
    $('r-title').textContent = title;
    const scope = F.stack || F.prog ? ['Filter: ' + scopeText()] : [];
    $('r-chips').replaceChildren(...scope.concat(chips).map((c) => el('span', {class: 'chip' + (c.warn ? ' warn' : ''), text: c.text || c})));
    let summary = 'No students match.';
    if (rows.length && kind === 's') summary = fmt(rows.length) + ' students (' + pct(rows.length, VIEW.length) + '% of ' + (F.stack || F.prog ? 'this selection' : 'the pool') + '). ' + fmt(rows.filter((s) => s.tier === 'Red').length) + ' red tier, ' + fmt(rows.filter((s) => s.tier === 'Amber').length) + ' amber. Median ' + fmt(median(rows.map((s) => s.days))) + ' days since clearance.';
    if (rows.length && kind === 'p') summary = fmt(rows.length) + ' offers. Median full-time CTC ' + lpa(median(rows.filter(fullTime).map((p) => p.ctc))) + '; median ' + fmt(mdays(rows.map((p) => p.ttp))) + ' days from clearance to offer.';
    if (rows.length && kind === 'i') summary = fmt(rows.length) + ' students.';
    $('r-summary').textContent = summary;
    $('r-breaks').replaceChildren(...(rows.length ? K.breaks.map((b) => breakdown(rows, b[0], b[1])) : []));
    const shown = rows.slice(0, 300);
    $('r-note').textContent = (opt.notes ? opt.notes + ' ' : '') + (rows.length > shown.length ? 'Showing the first ' + shown.length + ' of ' + fmt(rows.length) + '. Download the CSV for the full list.' : '');
    const head = el('tr', null, K.cols.map((c) => th(c[1], c[2])));
    const body = shown.map((s) => el('tr', null, K.cols.map((c) => {
      const v = s[c[0]];
      if (c[0] === 'u' && kind === 's') return userCell(s);
      return el('td', {class: (c[2] ? 'l' : '') + (c[0] === 'tier' ? ' tier-' + v : ''), text: v === null || v === undefined || v === '' ? '—' : String(v)});
    })));
    $('r-table').replaceChildren(el('thead', null, [head]), el('tbody', null, body));
    if (opt.scroll) $('report').scrollIntoView({behavior: 'smooth', block: 'start'});
  };
  const open = (title, chips, rows, kind) => showReport(title, chips, rows, {kind: kind || 's', scroll: true});

  // ---------- one student ----------
  const riskReasons = (s) => {
    const o = [], low = s.e30 === 1 && s.recd <= 3;
    if (s.pap === 'Assurance') o.push('Assurance commitment');
    if (PAP.includes(s.pap)) o.push('PAP learner');
    if (s.days > 365) o.push('Over 365 days in the pool'); else if (s.days > 180) o.push('181 to 365 days in the pool');
    if (s.optt >= 15 && s.oppt === 0) o.push('15 or more opt-ins and never an opportunity');
    if (s.opt30 >= 5 && s.opp30 === 0) o.push('5 or more opt-ins in 30 days with no opportunity');
    if (low) o.push(s.optp >= 50 ? 'Opts in to half or more, but got 3 or fewer recommendations this month' : '3 or fewer recommendations this month');
    if (s.intt >= 10) o.push('10 or more interviews, unplaced'); else if (s.intt >= 5) o.push('5 to 9 interviews, unplaced');
    if (PROF.went_quiet.f(s)) o.push('Stopped applying this month');
    return o;
  };
  const showStudent = (s) => {
    $('student').hidden = false;
    $('s-title').textContent = s.u;
    $('s-chips').replaceChildren(...[s.course, s.stack, s.prog, s.pap, s.persona, 'Risk tier: ' + s.tier + (s.tierPrev && s.tierPrev !== s.tier ? ' (was ' + s.tierPrev + ' a week ago)' : '')].map((t) => el('span', {class: 'chip', text: t})));
    const ago = (d) => (d !== null && d !== undefined ? d + ' days ago' : null);
    const facts = [['Days since clearance', s.days], ['Risk score', s.risk], ['Opt-in rate, lifetime', s.optp + '%'], ['Last opportunity or interview', ago(s.dAny) || s.gapB], ['Last opt-in', ago(s.dOpt) || 'None since 11 Nov'],
      ['Days since last active', s.idle === null ? 'Not tracked' : s.idle], ['Recruiter shortlist', s.rs], ['Employability score', s.emp], ['Experience', s.exp], ['Expected CTC', s.ctc], ['Notice period', s.notice], ['Zone', s.zone], ['Support tickets', s.tix + (s.esc ? ' (' + s.esc + ' escalations)' : '')]];
    $('s-facts').replaceChildren(...facts.map((f) => el('div', {class: 'fact'}, [el('span', {class: 'muted', text: f[0]}), el('b', {text: f[1] === null || f[1] === undefined ? '—' : String(f[1])})])));
    const cols = [['Total', 't'], ['Last 2 months', '2'], ['Last month', '1'], ['Last 30 days', '30'], ['Last 14 days', '14'], ['Last 7 days', '7'], ['This month', 'd']];
    table('s-table', [th('Measure', 1)].concat(cols.map((c) => th(c[0]))), [['Recommendations', 'rec'], ['Opt-ins', 'opt'], ['Opportunities', 'opp'], ['Interviews', 'int']].map((m) => el('tr', null, [td(m[0], 'l')].concat(cols.map((c) => { const v = s[m[1] + c[1]]; return td(v === undefined ? null : fmt(v), v === undefined ? 'na' : ''); })))));
    const why = riskReasons(s);
    $('s-why').replaceChildren(...(why.length ? why : ['No risk signals']).map((t) => el('li', {text: t})));
    $('student').scrollIntoView({behavior: 'smooth', block: 'start'});
  };
  const userCell = (s) => el('td', {class: 'l'}, [numBtn(s.u, () => showStudent(s))]);

  // ---------- plain-words search ----------
  const VOCAB = ['recommendation', 'recommendations', 'recommended', 'interview', 'interviews', 'interviewed', 'opportunity', 'opportunities', 'shortlisted', 'shortlist', 'applying', 'applied', 'application', 'applications', 'assurance', 'alumni', 'platform', 'escalation', 'escalated', 'inactive', 'working', 'studying', 'tickets', 'students', 'without', 'between', 'exactly', 'clearance', 'percent', 'percentage', 'active', 'months', 'month', 'never', 'amber', 'quiet', 'fintech', 'cybersecurity', 'devops', 'marketing', 'product', 'analyst', 'analytics', 'science', 'learning', 'machine', 'professionals', 'freshers', 'enterprises', 'empower', 'neither', 'nothing', 'getting', 'recently', 'joined', 'logged', 'dormant', 'unemployed', 'employed', 'college', 'optin', 'optins'];
  const lev = (a, b) => {
    const m = a.length, n = b.length; if (Math.abs(m - n) > 2) return 3;
    let prev = Array.from({length: n + 1}, (_, j) => j);
    for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
    return prev[n];
  };
  const fixWord = (wd) => {
    if (wd.length < 5 || VOCAB.includes(wd) || /\d/.test(wd)) return wd;
    const max = wd.length >= 8 ? 2 : 1; let best = null, bd = 9;
    VOCAB.forEach((v) => { if (v[0] !== wd[0]) return; const d = lev(wd, v); if (d < bd) { bd = d; best = v; } });
    return best && bd <= max ? best : wd;
  };
  const normalise = (raw) => {
    let t = raw.toLowerCase().replace(/[“”"'‘’!?()\[\]]/g, ' ').replace(/&/g, ' and ').replace(/opt[\s-]*ins?\b/g, 'optin').replace(/\b(recs?|recos?|reccos?)\b/g, 'recommendations').replace(/\b(zero|nil)\b/g, '0').replace(/\bper ?cent\b/g, '%').replace(/([<>]=?|=)/g, ' $1 ').replace(/(\d)\s*%/g, '$1 %');
    t = t.split(/\s+/).map((wd) => { const core = wd.replace(/[.,;:]+$/, ''); return fixWord(core) + wd.slice(core.length); }).join(' ');
    return ' ' + t.replace(/\s+/g, ' ').trim() + ' ';
  };
  const STACK_WORDS = [
    ['MERN', /\b(mern|full ?stack|web dev\w*)\b/], ['PM', /\b(pm|product management|product)\b/], ['AI', /\b(ai|artificial intelligence|genai)\b/],
    ['CSE', /\b(cse|computer science)\b/], ['DM', /\b(dm|digital marketing|marketing)\b/], ['BA', /\b(ba|business analy\w+)\b/],
    ['DS', /\b(ds|data science)\b/], ['DA', /\b(da|data analy\w+)\b/], ['ML', /\b(ml|machine learning)\b/], ['SDET', /\b(sdet|testing|qa)\b/],
    ['FINTECH', /\bfintech\b/], ['CYBERSECURITY', /\b(cyber ?security|cyber)\b/], ['DEVOPSCLOUD', /\b(devops ?cloud|devops|cloud)\b/],
  ];
  const PROG_WORDS = [['IIT', /\b(iit|iim|bitsom)\b/], ['CAP', /\bcap\b/], ['MasaiAlum', /\b(alumni|alum|alumnus)\b/], ['MasaiStudent', /\bmasai students?\b/], ['SageUniversity', /\bsage\b/], ['Empower_Her', /\bempower ?her\b/], ['MasaiEnterprises', /\benterprises?\b/]];
  const GT = '(more than|over|above|greater than|at least|atleast|minimum of|minimum|min|>=|>)';
  const LT = '(less than|lesser than|under|below|fewer than|at most|atmost|maximum of|maximum|max|up to|upto|<=|<)';
  const METRIC = '(interviews?|opportunit\\w+|optin(?: rate| percentage)?|applications?|recommendations?|tickets?|days? (?:idle|inactive|off\\w*|since last active)|days?|risk(?: score)?)';
  const WINDOWS = [[/ (last|past|previous) (2|two) months? /, '2'], [/ (last|previous) month /, '1'], [/ (this|current) month /, 'd'], [/ (in |for |over )?(the )?(last|past|this|previous) (2|two) weeks? | (in |for |over )?(the )?(last |past )?(14 days?|fortnight) /, '14'], [/ (in |for |over )?(the )?(last|past|this|previous) week | (in |for |over )?(the )?(last |past )?7 days? /, '7'], [/ (in |for |over )?(the )?(last |past )?(30 days?|one month|1 month) /, '30']];
  const STOP = /^(a|an|the|of|in|on|for|to|and|or|with|who|whom|that|which|are|is|was|were|have|has|had|having|been|be|not|no|all|any|me|my|show|list|find|give|get|see|want|need|report|data|details?|students?|learners?|candidates?|people|their|them|they|from|by|at|but|still|yet|only|please|how|many|count|number|total|what|where|when|whose|do|does|did|it|its|this|these|those|last|past|days?|months?|time|so|far|then|also|about|each|per|i|we|us|our|than|more|less|got|getting|either|both|ever|since|till|now|tier|raised|rate|flag|stack|programme|program|pool|unplaced|placement|platform|while|as|well|exactly|equal|equals|%|=|there|out|whole|during|within)$/;

  const parse = (raw) => {
    let t = normalise(raw);
    const chips = [], tests = [], left = [];
    const add = (label, f) => { chips.push(label); tests.push(f); };
    const takeG = (re) => { const m = t.match(re); if (m) t = t.replace(re, ' '); return m; };

    // who: read from the whole request
    const stacks = STACK_WORDS.filter((p) => takeG(p[1])).map((p) => p[0]).filter((s) => STACKS.includes(s));
    if (stacks.length) add('Stack: ' + stacks.join(', '), (s) => stacks.includes(s.stack));
    const progs = PROG_WORDS.filter((p) => takeG(p[1])).map((p) => p[0]);
    if (progs.length) add('Programme: ' + progs.join(', '), (s) => progs.includes(s.prog));
    if (takeG(/\bassurance\b/)) add('PAP flag: Assurance', (s) => s.pap === 'Assurance');
    if (takeG(/\bnew pap\b/)) add('PAP flag: New PAP', (s) => s.pap === 'New PAP');
    if (takeG(/\bold pap\b/)) add('PAP flag: Old PAP', (s) => s.pap === 'Old PAP');
    if (takeG(/\b(no|non) ?-?pap\b/)) add('PAP flag: No PAP', (s) => s.pap === 'No PAP');
    if (takeG(/\bpap\b/)) add('PAP learners', (s) => PAP.includes(s.pap));
    if (takeG(/\b(nwns|not working|unemployed)\b/)) add('Persona: NWNS', (s) => s.persona === 'NWNS');
    if (takeG(/\b(working|employed|professionals?)\b/)) add('Persona: Working', (s) => s.persona === 'Working');
    if (takeG(/\b(studying|college|freshers?)\b/)) add('Persona: Studying', (s) => s.persona === 'Studying');
    if (takeG(/at risk|escalation risk|high risk|likely to escalate/)) add('Red or amber tier', (s) => s.tier !== 'Watch');
    if (takeG(/\bred\b/)) add('Red tier', (s) => s.tier === 'Red');
    if (takeG(/\bamber\b/)) add('Amber tier', (s) => s.tier === 'Amber');
    if (takeG(/\bwatch tier\b/)) add('Watch tier', (s) => s.tier === 'Watch');

    // windows the data does not have
    const odd = t.match(/ (?:in |for |over )?(?:the )?(?:last|past) (\d+) days? /);
    if (odd && !['30', '14', '7'].includes(odd[1])) { t = t.replace(odd[0], ' last 30 days '); chips.push({text: 'No ' + odd[1] + '-day window in the data: used Last 30 days', warn: true}); }

    // default window for the whole request
    let gw = null;
    WINDOWS.some((p) => { if (p[0].test(t)) { gw = WK[p[1]]; return true; } return false; });

    const numRe = [new RegExp(GT + ' (\\d+(?:\\.\\d+)?) ?(%)? ?' + METRIC), new RegExp(LT + ' (\\d+(?:\\.\\d+)?) ?(%)? ?' + METRIC), new RegExp('(\\d+)\\+ ?' + METRIC),
      new RegExp('(optin(?: rate| percentage| %)?|risk score|risk) (?:is |of )?' + GT + ' (\\d+)'), new RegExp('(optin(?: rate| percentage| %)?|risk score|risk) (?:is |of )?' + LT + ' (\\d+)'),
      new RegExp('(\\d+) ?(?:-|to) ?(\\d+) ?(%)? ?' + METRIC), new RegExp('(?:exactly |equal to |= |only )?(\\d+(?:\\.\\d+)?) ?(%)? ?' + METRIC)];

    t.split(/\s+(?:and|but|also|plus|with|having|who|whose|that|where|while)\s+|[,;]/).forEach((part) => {
      let c = ' ' + part.trim() + ' ';
      if (!c.trim()) return;
      const take = (re) => { const m = c.match(re); if (m) c = c.replace(re, ' '); return m; };
      const nums = [];
      let guard = 0, m;
      for (;;) {
        if (guard++ > 8) break;
        if ((m = take(numRe[0]))) { nums.push({op: /least|min|>=/.test(m[1]) ? '>=' : '>', n: +m[2], pc: !!m[3], metric: m[4]}); continue; }
        if ((m = take(numRe[1]))) { nums.push({op: /most|max|up ?to|<=/.test(m[1]) ? '<=' : '<', n: +m[2], pc: !!m[3], metric: m[4]}); continue; }
        if ((m = take(numRe[2]))) { nums.push({op: '>=', n: +m[1], metric: m[2]}); continue; }
        if ((m = take(numRe[3]))) { nums.push({op: /least|min|>=/.test(m[2]) ? '>=' : '>', n: +m[3], pc: true, metric: m[1]}); continue; }
        if ((m = take(numRe[4]))) { nums.push({op: /most|max|up ?to|<=/.test(m[2]) ? '<=' : '<', n: +m[3], pc: true, metric: m[1]}); continue; }
        if ((m = take(numRe[5]))) { nums.push({op: '>=', n: +m[1], pc: !!m[3], metric: m[4]}, {op: '<=', n: +m[2], pc: !!m[3], metric: m[4]}); continue; }
        break;
      }
      // this part's own window, else the request's
      let w = null;
      WINDOWS.some((p) => { if (take(p[0])) { w = WK[p[1]]; return true; } return false; });
      const wSet = !!(w || gw);
      w = w || gw || WK['30'];
      const inW = ' · ' + w.label;
      // exact numbers such as "0 optin" or "exactly 2 interviews"
      guard = 0;
      while (guard++ < 4 && (m = take(numRe[6]))) nums.push({op: '=', n: +m[1], pc: !!m[2], metric: m[3]});

      if (take(/never (applied|opted|apply\w*)/)) add('Never applied', (s) => s.optt === 0);
      if (take(/never (been )?(interviewed|had an interview|got an interview)|no interviews? ever/)) add('Never interviewed', (s) => s.intt === 0);
      if (take(/went quiet|gone quiet|stopped applying/)) add('Went quiet this month', PROF.went_quiet.f);
      if (take(/not shortlisted/)) add('Recruiter shortlist: No', (s) => s.rs === 'No');
      if (take(/(not|un) ?assessed/)) add('Not assessed by a recruiter', (s) => s.rs === 'Not assessed');
      if (take(/(no|without|not getting|not got) (any )?(opportunit\w+ (or|nor) (any )?interviews?|interviews? (or|nor) (any )?opportunit\w+)|\bneither\b|(getting|got) nothing|either of both/)) add('No opportunity and no interview' + inW, (s) => elig(s, w) && s['opp' + w.k] === 0 && s['int' + w.k] === 0);
      if (take(/(no|without|not getting|not got) (any )?interviews?/)) add('No interviews' + inW, (s) => elig(s, w) && s['int' + w.k] === 0);
      if (take(/(no|without|not getting|not got) (any )?opportunit\w+/)) add('No opportunities' + inW, (s) => elig(s, w) && s['opp' + w.k] === 0);
      if (take(/(no|without) (any )?recommendations?/)) { const f = recField(w); add('No recommendations · ' + recWin(w), (s) => elig(s, w) && s[f] === 0); }
      if (take(/(low|few|fewer|less|thin) (recommendations?|supply)/)) { const f = recField(w), thr = w.thr === null ? 3 : w.thr; add('Low recommendations (' + thr + ' or fewer) · ' + recWin(w), (s) => elig(s, w) && s[f] <= thr); }
      if (take(/not appl\w+|did ?n.?t apply|\binactive\b|not optin\w*|no optin|no applications?|not active|not opt\w+/)) add('Did not apply' + inW, (s) => elig(s, w) && s['opt' + w.k] === 0);
      if (take(/appl(ying|ied|ications?)|opted|opting|\boptin\b|\bactive\b/)) add('Applying' + inW, (s) => elig(s, w) && s['opt' + w.k] > 0);
      if (take(/shortlist\w*/)) add('Recruiter-shortlisted (Yes or Maybe)', shortlisted);
      if (take(/escalated|escalation tickets?|raised (an )?escalation|past escalations?|escalations?/)) add('Raised an escalation ticket', (s) => s.esc > 0);
      if (take(/new (students?|joiners?|entrants?)|joined recently|recently cleared|new in (the )?pool/)) add('New in the last 30 days', (s) => s.e30 === 0);
      if (take(/off (the )?platform|not logged in|\bidle\b|dormant/)) add('Off the platform over 45 days', (s) => s.idle !== null && s.idle > 45);
      if (take(/(got|getting|had|have) (an? )?interviews?|interviewed|interviewing|\binterviews?\b/)) add('Had an interview' + inW, (s) => s['int' + w.k] > 0);
      if (take(/(got|getting|had|have) (an? )?opportunit\w+|\bopportunit\w+/)) add('Had an opportunity' + inW, (s) => s['opp' + w.k] > 0);
      if (take(/tickets?/)) add('Raised a support ticket', (s) => s.tix > 0);

      nums.forEach((x) => {
        const mt = x.metric; let f, name;
        if (/idle|inactive|off|since last active/.test(mt)) { f = 'idle'; name = 'Days since last active'; }
        else if (/^days?/.test(mt)) { f = 'days'; name = 'Days since clearance'; }
        else if (/interview/.test(mt)) { f = wSet ? 'int' + w.k : 'intt'; name = 'Interviews' + (wSet ? inW : ', total'); }
        else if (/opportunit/.test(mt)) { f = wSet ? 'opp' + w.k : 'oppt'; name = 'Opportunities' + (wSet ? inW : ', total'); }
        else if (/optin/.test(mt) && (x.pc || /rate|percentage|%/.test(mt))) { f = 'optp'; name = 'Opt-in %, lifetime'; }
        else if (/optin|applic/.test(mt)) { f = wSet ? 'opt' + w.k : 'optt'; name = 'Opt-ins' + (wSet ? inW : ', total'); }
        else if (/recommend/.test(mt)) { f = wSet ? recField(w) : 'rect'; name = 'Recommendations' + (wSet ? ' · ' + recWin(w) : ', total'); }
        else if (/ticket/.test(mt)) { f = 'tix'; name = 'Support tickets'; }
        else if (/risk/.test(mt)) { f = 'risk'; name = 'Risk score'; }
        if (!f) return;
        const cmp = {'>': (a) => a > x.n, '>=': (a) => a >= x.n, '<': (a) => a < x.n, '<=': (a) => a <= x.n, '=': (a) => a === x.n}[x.op];
        const windowed = wSet && /^(int|opp|opt|rec)(2|1|30|14|7|d)$/.test(f);
        add(name + ' ' + x.op + ' ' + x.n, (s) => (!windowed || elig(s, w)) && s[f] !== null && s[f] !== undefined && cmp(s[f]));
      });
      c.trim().split(' ').forEach((wd) => { wd = wd.replace(/[.,;:]+$/, ''); if (wd && !STOP.test(wd) && !/^\d+$/.test(wd)) left.push(wd); });
    });
    return {chips, tests, left};
  };

  const runSearch = (raw, scroll) => {
    const q = raw.trim();
    if (!q) { $('report').hidden = true; return; }
    const p = parse(q);
    const rows = p.tests.length ? VIEW.filter((s) => p.tests.every((f) => f(s))) : VIEW.slice();
    const chips = p.chips.slice();
    if (!p.tests.length) chips.unshift({text: 'No filter understood: showing all students', warn: true});
    if (p.left.length) chips.push({text: 'Not understood: ' + p.left.join(' '), warn: true});
    showReport('Report: ' + q, chips, rows, {notes: 'The filters above show how the request was read.', q, scroll});
  };

  // ---------- small parts ----------
  const tip = () => $('tip');
  const mini = (title, vals) => {
    const Wd = 240, H = 92, T = 16, B = 18, n = vals.length, bw = Wd / n, max = Math.max(1, ...vals), ph = H - T - B;
    const last = vals[n - 1], prev = vals[n - 2], small = prev < 20, chg = small ? last - prev : prev ? Math.round(((last - prev) / prev) * 100) : null;
    const s = svg('svg', {viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': title + ' per week, last ' + n + ' weeks: ' + vals.join(', ')});
    vals.forEach((v, i) => {
      const h = Math.max(v ? 2 : 0, (v / max) * ph), x = i * bw + 4, y = T + ph - h;
      const hit = svg('rect', {x: i * bw, y: 0, width: bw, height: H, fill: 'transparent'});
      const bar = svg('rect', {x, y, width: bw - 8, height: h, rx: 3, fill: i === n - 1 ? 'var(--accent)' : 'var(--bar)'});
      const show = (e) => { const t = tip(); t.textContent = title + ', ' + day(WEEKS[i].start) + ' to ' + day(WEEKS[i].end) + ': ' + fmt(v); t.style.display = 'block'; t.style.left = Math.min(window.innerWidth - 260, e.clientX + 12) + 'px'; t.style.top = e.clientY - 34 + 'px'; };
      hit.addEventListener('mousemove', show);
      hit.addEventListener('mouseleave', () => { tip().style.display = 'none'; });
      s.append(bar, hit);
    });
    s.append(svg('text', {x: (n - 1) * bw + bw / 2, y: T + ph - Math.max(last ? 2 : 0, (last / max) * ph) - 4, 'text-anchor': 'middle', 'font-size': 11, fill: 'var(--fg)', 'font-weight': 600, text: fmt(last)}));
    s.append(svg('text', {x: 2, y: H - 4, 'font-size': 10, fill: 'var(--muted)', text: day(WEEKS[0].end)}), svg('text', {x: Wd - 2, y: H - 4, 'text-anchor': 'end', 'font-size': 10, fill: 'var(--muted)', text: day(WEEKS[n - 1].end)}));
    const c = el('span', {class: 'chg ' + (chg === null ? '' : chg >= 0 ? 'up' : 'down'), text: chg === null ? 'no prior week' : (chg >= 0 ? '↑ ' : '↓ ') + fmt(Math.abs(chg)) + (small ? '' : '%') + ' vs prior week'});
    return el('div', {class: 'mini'}, [el('span', {class: 'muted', text: title}), el('div', {class: 'mrow'}, [el('span', {class: 'v', text: fmt(last)}), c]), s]);
  };
  const funnelInto = (box, m, tagText) => {
    const steps = [['In the pool for the whole window', m.base], ['Applied', m.applied], ['Got an opportunity', m.gotOpp], ['Interviewed', m.inter]];
    box.replaceChildren(...steps.map((st, i) => {
      const share = pct(st[1].length, m.base.length) || 0, prev = i ? pct(st[1].length, steps[i - 1][1].length) : null;
      const bar = el('button', {class: 'fbar', type: 'button', 'aria-label': st[0] + ': ' + fmt(st[1].length) + ' students'});
      bar.style.width = Math.max(1, share) + '%';
      bar.addEventListener('click', () => open(st[0] + ' · ' + W.label + (tagText ? ' · ' + tagText : ''), [st[0], W.label], st[1]));
      return el('div', {class: 'fstep'}, [el('div', {class: 'row'}, [el('span', {text: st[0]}), el('b', {text: fmt(st[1].length) + ' · ' + share + '%' + (prev === null ? '' : '  (' + prev + '% of previous step)')})]), bar]);
    }));
  };
  const listCards = (boxId, items) => {
    $(boxId).replaceChildren(...items.map((it) => el('div', {class: 'card wl'}, [
      el('div', {class: 'wl-top'}, [el('span', {class: 'wl-t', text: it.t}), el('span', {class: 'tag', text: it.owner})]),
      numBtn(fmt(it.rows.length), () => open(it.t + ' · ' + scopeText(), [it.t].concat(it.chip ? [it.chip] : []), it.rows, it.kind || 's'), 'big'),
      el('p', {class: 'muted', text: it.desc}),
    ])));
  };
  const stackRows = () => { const g = by(ALL.filter(matchProg), 'stack'); return Object.keys(g).sort((a, b) => g[b].length - g[a].length).map((k) => ({k, g: g[k]})); };
  const stackName = (k) => el('td', {class: 'l'}, [numBtn(k, () => setFilter({stack: F.stack === k ? '' : k}))]);
  const selRow = (k) => el('tr', {class: F.stack === k ? 'sel' : ''});

  // ---------- overview ----------
  const drawOverview = () => {
    const m = M(VIEW), pm = P(PV, IV);
    const up = VIEW.filter((s) => s.tierUp === 1);
    $('ov-lede').textContent = 'In the ' + wl() + ', ' + (m.appliedP ?? 0) + '% of ' + fmt(m.base.length) + ' students applied, ' + (m.oppP ?? 0) + '% got an opportunity and ' + (m.intP ?? 0) + '% interviewed. ' + fmt(pm.inWin.length) + (pm.inWin.length === 1 ? ' offer was' : ' offers were') + ' recorded in the ETL - IIT tab.';
    const k = [
      ['Unplaced students', VIEW, fmt(VIEW.length), fmt(VIEW.filter((s) => s.e30 === 0).length) + ' joined in the last 30 days'],
      ['Applied', m.applied, (m.appliedP ?? 0) + '%', fmt(m.applied.length) + ' of ' + fmt(m.base.length)],
      ['Got an opportunity', m.gotOpp, (m.oppP ?? 0) + '%', fmt(m.gotOpp.length) + ' students'],
      ['Interviewed', m.inter, (m.intP ?? 0) + '%', fmt(m.inter.length) + ' students'],
      ['Offers', pm.inWin, fmt(pm.inWin.length), 'Median CTC ' + lpa(median(pm.inWin.filter(fullTime).map((p) => p.ctc))), 'p'],
      ['Red-tier escalation risk', m.red, fmt(m.red.length), (META.historyDays || 0) >= 7 ? '+' + fmt(up.length) + ' moved up a tier this week' : 'Risk score 6 or more'],
    ];
    $('ov-kpis').replaceChildren(...k.map((x) => el('div', {class: 'card kpi'}, [el('span', {class: 'muted', text: x[0]}), numBtn(x[2], () => open(x[0] + ' · ' + scopeText(), [x[0], W.label], x[1], x[4] || 's'), 'big'), el('span', {class: 'muted', text: x[3]})])));
    const wk = WEEKS.map((_, i) => WV.filter((x) => x.w === i));
    const series = [['Recommendations', 'rec'], ['Opt-ins', 'opt'], ['Opportunities', 'opp'], ['Interviews', 'int']].map(([t, f]) => [t, wk.map((a) => sum(a, f))]);
    series.push(['Offers', WEEKS.map((w) => PV.filter((p) => p.offer && p.offer >= w.start && p.offer <= w.end).length)]);
    if ((META.historyDays || 0) >= 7) $('ov-weeks').replaceChildren(...series.map(([t, v]) => mini(t, v)));
    if ((META.historyDays || 0) < 7) { $('ov-weeks').replaceChildren(el('p', {class: 'muted', text: 'The weekly trend compares one day with another. MailFlow has ' + (META.historyDays || 0) + ' day(s) of history so far and shows it once it has a week. Import the earlier history on the Data page to have it now.'})); $('wk-note').textContent = ''; } else
    $('wk-note').textContent = '7-day blocks ending ' + day(WEEKS[WEEKS.length - 1].end) + '. Offers come from the ETL - IIT tab; the rest from the daily history of the ETL RCA tab.';
    funnelInto($('ov-funnel'), m);
    $('ov-fnote').textContent = W.label + '. Students who were in the pool for the whole window. Each step shows its share of the pool and of the step before.';
    const outs = [['Placed or verbal offer', numBtn(fmt(pm.all.length), () => open('Placed and verbal offers · ' + scopeText(), ['All time'], pm.all, 'p'))], ['Placement rate', pm.rate === null ? '—' : pm.rate + '%'], ['Median CTC, full time', lpa(pm.ctc)], ['Median days, clearance to offer', fmt(pm.ttp)], ['Offers, ' + wl(), numBtn(fmt(pm.inWin.length), () => open('Offers · ' + W.label, [W.label], pm.inWin, 'p'))], ['Hiring companies', fmt(pm.companies)]];
    $('ov-out').replaceChildren(...outs.map((f) => el('div', {class: 'fact'}, [el('span', {class: 'muted', text: f[0]}), typeof f[1] === 'string' ? el('b', {text: f[1]}) : f[1]])));
    // what needs attention
    const g = by(VIEW, 'stack'), big = Object.keys(g).filter((s) => g[s].length >= 30).map((s) => ({s, g: g[s], m: M(g[s], WK['30']), ol: optLife(g[s])}));
    const thin = big.filter((x) => x.m.lowP >= 30).sort((a, b) => b.m.lowP - a.m.lowP), fit = big.filter((x) => x.m.recsMed >= 10 && x.ol < 17);
    const fitRows = fit.flatMap((x) => M(x.g).notApplied), never = VIEW.filter((s) => s.e30 === 1 && s.optt === 0);
    const assure = VIEW.filter((s) => s.pap === 'Assurance');
    const items = [
      [thin.flatMap((x) => x.m.low), 'students in ' + thin.map((x) => x.s + ' (' + x.m.lowP + '%)').join(', ') + ' got 3 or fewer recommendations this month. Add roles there.', 'BD', 'Low recommendations this month'],
      [fitRows, 'students in ' + fit.map((x) => x.s).join(', ') + ' did not apply in the ' + wl() + ', although the sheet counts 10 or more recommendations a month for those stacks. That count can include the same role sent again, so check whether the roles sent really fit.', 'BD', 'Not applying, many recommendations sent'],
      [m.appliedNoOpp, 'students applied in the ' + wl() + ' and got no opportunity (' + (m.appNoOppP ?? 0) + '% of those applying).', 'Placement ops', 'Applied, no opportunity · ' + W.label],
      [m.oppNoInt, 'students have an opportunity in the ' + wl() + ' and no interview yet. Chase the companies for dates.', 'BD', 'Opportunity, no interview · ' + W.label],
      [m.notApplied, 'students did not apply in the ' + wl() + '; ' + fmt(never.length) + ' of the pool have never applied.', 'Student experience', 'Did not apply · ' + W.label],
      [up, 'students moved up a risk tier since ' + longDate(META.weekFrom) + '.', 'Placement ops', 'Risk tier went up this week'],
      [assure, 'Assurance students are unplaced and past their deadline; ' + fmt(assure.filter((s) => s.int30 > 0).length) + ' interviewed in the last 30 days.', 'Leadership', 'Assurance students'],
    ].filter((x) => x[0].length);
    $('ov-att').replaceChildren(...items.map((it) => el('li', null, [numBtn(fmt(it[0].length), () => open(it[3], [it[3]], it[0])), el('span', {text: it[1]}), el('span', {class: 'tag', text: it[2]})])));
    // stacks at a glance
    const rows = stackRows().map(({k: s, g: grp}) => {
      const sm = M(grp), sp = P(PLACED.filter((p) => p.stack === s && matchProg(p)), IIT.filter((x) => x.stack === s && matchProg(x)));
      const o = (label, list, kind) => () => open(label + ' · ' + s, [label, s, W.label], list, kind);
      const tr = selRow(s);
      tr.append(stackName(s), numCell(grp.length, o('Students', grp)), td(fmt(sm.recsPer)), td(sm.optRate === null ? null : sm.optRate + '%'), pctCell(sm.appliedP, o('Applied', sm.applied), true), pctCell(sm.oppP, o('Got an opportunity', sm.gotOpp), true), pctCell(sm.intP, o('Interviewed', sm.inter), true), numCell(sp.all.length, o('Placed', sp.all, 'p')), td(sp.rate === null ? null : sp.rate + '%'), td(lpa(sp.ctc)), tag(blockerOf(grp)));
      return tr;
    });
    table('ov-stacks', [th('Stack', 1), th('Students'), th('Recs sent per student, ' + recWin(W).toLowerCase()), th('Opt-in rate'), th('Applied'), th('Got opportunity'), th('Interviewed'), th('Placed'), th('Placement rate'), th('Median CTC'), th('Main blocker', 1)], rows);
  };

  // ---------- BD ----------
  const drawBD = () => {
    const rows = stackRows().map(({k: s, g}) => {
      const m = M(g), mm = M(g, WK.d), ol = optLife(g), hist = (META.historyDays || 0) >= 7, r7 = hist ? sum(g, 'rec7') : null, r7p = hist ? sum(g, 'rec7p') : null, wow = hist && r7p ? Math.round(((r7 - r7p) / r7p) * 100) : null;
      const verdict = mm.lowP >= 30 && ol >= 20 ? 'Add roles' : mm.recsMed >= 10 && ol < 17 ? 'Check role fit' : wow !== null && wow <= -30 ? 'Fewer sent' : 'Hold';
      const o = (label, list) => () => open(label + ' · ' + s, [label, s], list);
      const optsW = sum(m.base, 'opt' + W.k), conv = optsW ? Math.round((sum(m.base, 'opp' + W.k) / optsW) * 100) : null;
      const tr = selRow(s);
      tr.append(stackName(s), numCell(g.length, o('Students', g)), td(fmt(m.recs)), td(fmt(m.recsPer)), td(r7 === null ? null : fmt(r7)), td(r7p === null ? null : fmt(r7p)), td(signed(wow)), numCell(mm.low.length, o('3 or fewer recommendations this month', mm.low)), pctCell(mm.lowP), td(m.optRate === null ? null : m.optRate + '%'), td(ol === null ? null : ol + '%'), td(conv), numCell(m.oppNoInt.length, o('Opportunity, no interview · ' + W.label, m.oppNoInt)), tag(verdict));
      return tr;
    });
    table('bd-supply', [th('Stack', 1), th('Students'), th('Recs sent, ' + recWin(W).toLowerCase()), th('Sent per student'), th('Sent, last 7 days'), th('Sent, prior 7 days'), th('Change'), th('At 3 or fewer this month'), th('Share'), th('Opt-in rate'), th('Opt-in rate, lifetime'), th('Opportunities per 100 opt-ins, ' + wl()), th('Opportunity, no interview'), th('Verdict', 1)], rows);
    const fitTable = (id, key, order, label) => {
      const g = by(VIEW, key), keys = order.filter((k) => g[k]).concat(Object.keys(g).filter((k) => !order.includes(k)));
      table(id, [th(label, 1), th('Students'), th('Recs sent per student'), th('Opt-in rate'), th('Applied'), th('Interviewed')], keys.map((k) => {
        const m = M(g[k]), o = (l, list) => () => open(l + ' · ' + label + ': ' + k, [l, label + ': ' + k, W.label], list);
        return el('tr', null, [td(k, 'l'), numCell(g[k].length, o('Students', g[k])), td(fmt(m.recsPer)), td(m.optRate === null ? null : m.optRate + '%'), pctCell(m.appliedP, o('Applied', m.applied), true), pctCell(m.intP, o('Interviewed', m.inter), true)]);
      }));
    };
    fitTable('bd-exp', 'exp', EXP_ORDER, 'Experience');
    fitTable('bd-ctc', 'ctc', CTC_ORDER, 'Expected CTC');
    const [a] = winRange(W.k), d90 = addDays(META.asOf, -89);
    const comp = by(PV.filter((p) => p.company !== 'Not recorded'), 'company'), noComp = PV.filter((p) => p.company === 'Not recorded');
    table('bd-comp', [th('Company', 1), th('Offers'), th('Offers, ' + wl()), th('Median CTC'), th('Stacks', 1), th('Latest offer', 1)], Object.keys(comp).sort((x, y) => comp[y].length - comp[x].length || x.localeCompare(y)).slice(0, 20).map((c) => {
      const L = comp[c];
      return el('tr', null, [td(c, 'l'), numCell(L.length, () => open('Offers from ' + c, [c], L, 'p')), td(fmt(L.filter((p) => p.offer && p.offer >= a).length)), td(lpa(median(L.filter(fullTime).map((p) => p.ctc)))), td([...new Set(L.map((p) => p.stack))].join(', '), 'l'), td(day(L.map((p) => p.offer).filter(Boolean).sort().pop()), 'l')]);
    }));
    $('bd-comp-note').textContent = noComp.length ? fmt(noComp.length) + ' offers have no company recorded in the sheet.' : '';
    const own = by(PV, 'owner');
    table('bd-owner', [th('BD owner', 1), th('Offers'), th('Last 90 days'), th('Offers, ' + wl()), th('Median CTC'), th('Companies'), th('Median days to offer')], Object.keys(own).sort((x, y) => own[y].length - own[x].length).map((o) => {
      const L = own[o];
      return el('tr', null, [td(o, 'l'), numCell(L.length, () => open('Offers on positions created by ' + o, [o], L, 'p')), td(fmt(L.filter((p) => p.offer && p.offer >= d90).length)), td(fmt(L.filter((p) => p.offer && p.offer >= a).length)), td(lpa(median(L.filter(fullTime).map((p) => p.ctc)))), td(fmt(new Set(L.map((p) => p.company)).size)), td(fmt(mdays(L.map((p) => p.ttp))))]);
    }));
  };

  // ---------- placement ops ----------
  const drawOps = () => {
    const m = M(VIEW), k = W.k, cut = addDays(META.asOf, -45);
    listCards('ops-lists', [
      {t: 'Applied, no opportunity', rows: m.appliedNoOpp, owner: 'Placement ops', chip: W.label, desc: 'Applied in the ' + wl() + ' and got no opportunity. Check profile fit and push them to better-matched roles.'},
      {t: 'Opportunity, no interview', rows: m.oppNoInt, owner: 'BD', chip: W.label, desc: 'Got an opportunity in the ' + wl() + ' and no interview yet. Chase the company for a date.'},
      {t: 'Ready but idle', rows: m.base.filter((s) => ready(s) && s['opp' + k] === 0 && s['int' + k] === 0), owner: 'Placement ops', chip: W.label, desc: 'Recruiter shortlist Yes or Maybe, or employability score 70+, with no opportunity or interview in the ' + wl() + '. Push these first.'},
      {t: 'Interviewed, awaiting outcome', rows: m.inter, owner: 'Placement ops', chip: W.label, desc: 'Interviewed in the ' + wl() + ' and still unplaced. Follow up for the result.'},
      {t: '5 or more interviews, unplaced', rows: VIEW.filter((s) => s.intt >= 5), owner: 'Placement ops', desc: 'Repeated interviews without an offer. Run mock interviews and collect company feedback.'},
      {t: 'Nothing in 45+ days', rows: VIEW.filter((s) => s.e30 === 1 && (s.gapB === 'Over 45 days' || s.gapB === 'Never')), owner: 'Placement ops', desc: 'No opportunity or interview since ' + day(cut) + ' or earlier. Re-plan these students.'},
    ]);
    if ((META.historyDays || 0) < 1) $('ops-gaps').replaceChildren(el('caption', {class: 'muted', text: 'Needs at least a day of history. It fills in as MailFlow reads the sheet each day.'})); else
    table('ops-gaps', [th('Stack', 1)].concat(GAPS.map((b) => th(b))), stackRows().filter((x) => !F.stack || x.k === F.stack).map(({k: s, g}) => {
      const tr = selRow(s); tr.append(stackName(s));
      GAPS.forEach((b) => { const L = g.filter((x) => x.gapB === b); tr.append(numCell(L.length, () => open('Last opportunity or interview: ' + b + ' · ' + s, [b, s], L))); });
      return tr;
    }));
    const recent = PV.slice().sort((a, b) => (b.offer || '').localeCompare(a.offer || '')).slice(0, 12);
    table('ops-recent', [th('Student', 1), th('Stack', 1), th('Company', 1), th('CTC'), th('Offer date', 1), th('Days from clearance'), th('BD owner', 1)], recent.map((p) => el('tr', null, [td(p.u, 'l'), td(p.stack, 'l'), td(p.company, 'l'), td(lpa(p.ctc)), td(day(p.offer), 'l'), td(fmt(p.ttp)), td(p.owner, 'l')])));
    const st = by(PV, 'stack');
    table('ops-ttp', [th('Stack', 1), th('Offers'), th('Median days'), th('Quickest quarter'), th('Slowest quarter'), th('Median CTC')], Object.keys(st).sort((x, y) => st[y].length - st[x].length).map((s) => {
      const L = st[s], t = L.map((p) => p.ttp);
      return el('tr', null, [td(s, 'l'), numCell(L.length, () => open('Offers · ' + s, [s], L, 'p')), td(fmt(mdays(t))), td(quant(t, 0.25) === null ? null : 'under ' + quant(t, 0.25) + ' days'), td(quant(t, 0.75) === null ? null : 'over ' + quant(t, 0.75) + ' days'), td(lpa(median(L.filter(fullTime).map((p) => p.ctc))))]);
    }));
  };

  // ---------- student experience ----------
  const drawSX = () => {
    const m = M(VIEW);
    listCards('sx-lists', [
      {t: 'Not applying', rows: m.notApplied, owner: 'Student experience', chip: W.label, desc: 'No opt-in in the ' + wl() + '. Call to find out whether they are still looking.'},
      {t: 'Never applied', rows: VIEW.filter((s) => s.e30 === 1 && s.optt === 0), owner: 'Student experience', desc: 'In the pool over 30 days and never opted in to a role.'},
      {t: 'Went quiet this month', rows: VIEW.filter(PROF.went_quiet.f), owner: 'Student experience', desc: 'Opted in 3 or more times last month and not once this month, despite 5 or more recommendations.'},
      {t: 'New joiners not yet applying', rows: VIEW.filter((s) => s.e30 === 0 && s.optt === 0), owner: 'Student experience', desc: 'Cleared in the last 30 days with no opt-in yet. Onboard them before they drift.'},
      {t: 'Off the platform 45+ days', rows: VIEW.filter((s) => s.idle !== null && s.idle > 45), owner: 'Student experience', desc: 'Last active over 45 days ago. Tracked for IIT-programme students only.'},
      {t: 'Escalated before, at risk now', rows: VIEW.filter((s) => s.esc > 0 && s.tier !== 'Watch'), owner: 'Student experience', desc: 'Raised an escalation ticket and are red or amber today.'},
      {t: 'Not cleared: resume or Slack pending', rows: IV.filter((x) => /Pending/.test(x.elig) && x.status !== 'placed' && x.status !== 'verballyplaced'), kind: 'i', owner: 'Student experience', desc: 'Held out of placements until their resume or Slack step is done (ETL - IIT tab).'},
    ]);
    table('sx-stacks', [th('Stack', 1), th('Students'), th('Not applying'), th('Share'), th('Never applied'), th('Went quiet'), th('Off platform 45+ days'), th('Median days since active'), th('Raised a ticket')], stackRows().map(({k: s, g}) => {
      const sm = M(g), o = (l, L) => () => open(l + ' · ' + s, [l, s], L), never = g.filter((x) => x.e30 === 1 && x.optt === 0), quiet = g.filter(PROF.went_quiet.f), off = g.filter((x) => x.idle !== null && x.idle > 45), tix = g.filter((x) => x.tix > 0);
      const tr = selRow(s);
      tr.append(stackName(s), numCell(g.length, o('Students', g)), numCell(sm.notApplied.length, o('Did not apply · ' + W.label, sm.notApplied)), pctCell(sm.naP), numCell(never.length, o('Never applied', never)), numCell(quiet.length, o('Went quiet this month', quiet)), numCell(off.length, o('Off the platform 45+ days', off)), td(fmt(mdays(g.map((x) => x.idle)))), numCell(tix.length, o('Raised a support ticket', tix)));
      return tr;
    }));
    const up = VIEW.filter((s) => s.tierUp === 1), down = VIEW.filter((s) => s.tierDown === 1);
    const tiles = [['Red tier', VIEW.filter((s) => s.tier === 'Red'), 'Risk score 6 or more'], ['Amber tier', VIEW.filter((s) => s.tier === 'Amber'), 'Risk score 4 or 5'], ['Moved up this week', up, 'Since ' + longDate(META.weekFrom)], ['Came down this week', down, 'Moved to a lower tier']];
    const hw = (META.historyDays || 0) >= 7;
    $('sx-risk').replaceChildren(...tiles.map((t, i) => (i >= 2 && !hw
      ? el('div', {class: 'card kpi'}, [el('span', {class: 'muted', text: t[0]}), el('span', {class: 'num big', text: '—'}), el('span', {class: 'muted', text: 'Needs a week of history'})])
      : el('div', {class: 'card kpi'}, [el('span', {class: 'muted', text: t[0]}), numBtn(fmt(t[1].length), () => open(t[0] + ' · ' + scopeText(), [t[0]], t[1]), 'big'), el('span', {class: 'muted', text: t[2]})]))));
    table('sx-up', [th('Student', 1), th('Stack', 1), th('Cohort', 1), th('A week ago', 1), th('Now', 1), th('Why', 1)], up.sort((a, b) => (tierOrder[a.tier] - tierOrder[b.tier]) || (b.risk - a.risk)).slice(0, 15).map((s) => el('tr', null, [userCell(s), td(s.stack, 'l'), td(s.course, 'l'), td(s.tierPrev, 'l'), el('td', {class: 'l tier-' + s.tier, text: s.tier}), td(riskReasons(s).join('; '), 'l wrap')])));
    const limit = Math.max(0, Number($('deadline').value) || 0), ar = VIEW.filter((s) => s.pap === 'Assurance').sort((a, b) => (b.days || 0) - (a.days || 0));
    $('assure-note').textContent = ar.length ? fmt(ar.filter((s) => s.days > limit).length) + ' of ' + fmt(ar.length) + ' Assurance students are past a ' + limit + '-day deadline. ' + fmt(ar.filter((s) => s.int30 > 0).length) + ' interviewed in the last 30 days; ' + fmt(ar.filter((s) => s.opt30 === 0).length) + ' did not apply.' : 'No Assurance students in this selection.';
    table('assure', [th('Student', 1), th('Cohort', 1), th('Days since clearance'), th('Days past deadline'), th('Opt-ins, 30d'), th('Opportunities, 30d'), th('Interviews, 30d'), th('Interviews, total'), th('Last opportunity or interview', 1), th('Tier', 1)], ar.map((s) => el('tr', null, [userCell(s), td(s.course, 'l'), td(fmt(s.days)), td(s.days > limit ? fmt(s.days - limit) : null), td(fmt(s.opt30)), td(fmt(s.opp30)), td(fmt(s.int30)), td(fmt(s.intt)), td(s.dAny !== null && s.dAny !== undefined ? s.dAny + ' days ago' : s.gapB, 'l'), el('td', {class: 'l tier-' + s.tier, text: s.tier})])));
  };

  // ---------- cohorts ----------
  const GROUPS = {course: 'Cohort (course)', stack: 'Tech stack', prog: 'Programme', pap: 'PAP flag', persona: 'Persona', exp: 'Experience', ctc: 'Expected CTC', notice: 'Notice period', zone: 'Zone', tenure: 'Days since clearance'};
  let sortBy = {key: 'n', dir: -1};
  const COH_COLS = [['n', 'Students'], ['recsPer', 'Recs sent per student'], ['optRate', 'Opt-in rate'], ['appliedP', 'Applied'], ['oppP', 'Got opportunity'], ['intP', 'Interviewed'], ['naP', 'Not applying'], ['redN', 'Red tier']];
  const drawCohorts = () => {
    const key = $('groupby').value, g = by(VIEW, key);
    const rows = Object.keys(g).filter((k) => g[k].length >= 10).map((k) => { const m = M(g[k]); return Object.assign(m, {k, n: g[k].length, redN: m.red.length, blocker: blockerOf(g[k])}); });
    rows.sort((a, b) => ((a[sortBy.key] ?? -999) - (b[sortBy.key] ?? -999)) * sortBy.dir);
    const heads = [th(GROUPS[key], 1)].concat(COH_COLS.map((c) => {
      const h = el('th', {class: 'sort', text: c[1] + (sortBy.key === c[0] ? (sortBy.dir < 0 ? ' ↓' : ' ↑') : ''), title: 'Sort by this column'});
      h.addEventListener('click', () => { sortBy = {key: c[0], dir: sortBy.key === c[0] ? -sortBy.dir : -1}; drawCohorts(); });
      return h;
    })).concat([th('Main blocker', 1)]);
    table('cohort', heads, rows.map((r) => {
      const o = (l, L) => () => open(l + ' · ' + r.k, [l, r.k, W.label], L);
      return el('tr', null, [td(r.k, 'l'), numCell(r.n, o('Students', r.g)), td(fmt(r.recsPer)), td(r.optRate === null ? null : r.optRate + '%'), pctCell(r.appliedP, o('Applied', r.applied), true), pctCell(r.oppP, o('Got an opportunity', r.gotOpp), true), pctCell(r.intP, o('Interviewed', r.inter), true), pctCell(r.naP, o('Did not apply', r.notApplied)), numCell(r.redN, o('Red-tier students', r.red)), tag(r.blocker)]);
    }));
    $('coh-note').textContent = fmt(rows.length) + ' groups with 10 or more students. Rates cover the ' + wl() + '; recommendations cover ' + recWin(W).toLowerCase() + '.';
  };

  // ---------- filters, tabs and links ----------
  const TABS = ['overview', 'bd', 'ops', 'sx', 'cohorts'];
  const writeUrl = () => {
    const p = new URLSearchParams();
    if (F.tab !== 'overview') p.set('tab', F.tab);
    if (F.stack) p.set('stack', F.stack);
    if (F.prog) p.set('prog', F.prog);
    if (F.w !== '30') p.set('w', F.w);
    history.replaceState(null, '', location.pathname + '?' + (EMBED ? 'embed=1' + (p.toString() ? '&' + p : '') : p));
    if (EMBED) { try { const h = host(); h.history.replaceState(h.history.state, '', h.location.pathname + (p.toString() ? '?' + p : '')); } catch (e) { /* not same-site */ } }
  };
  const showTab = () => {
    TABS.forEach((t) => { $('v-' + t).hidden = t !== F.tab; });
    document.querySelectorAll('#tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === F.tab)));
  };
  const render = () => {
    W = WK[F.w] || WK['30'];
    VIEW = ALL.filter(match); PV = PLACED.filter(match); IV = IIT.filter(match); WV = WEEKLY.filter(match);
    $('f-stack').value = F.stack; $('f-prog').value = F.prog; $('f-win').value = F.w;
    $('scope').textContent = fmt(VIEW.length) + ' students in this view · data as of ' + longDate(META.asOf);
    drawOverview(); drawBD(); drawOps(); drawSX(); drawCohorts();
    showTab(); writeUrl();
  };
  const setFilter = (o) => { Object.assign(F, o); render(); };

  // ---------- start ----------
  const EXAMPLES = ['less than 5 recommendations this month and 0 opt-ins this month', 'MERN students with no interviews in the last 30 days', 'no opportunities in the last 14 days', 'PAP learners with more than 365 days and 10+ interviews', 'working PM students not applying this month', 'shortlisted but no opportunity or interview', 'red tier with low recommendations', 'IIT students off the platform', 'never interviewed over 180 days'];
  let started = false;
  const getData = () => fetch(DATA_URL, {credentials: 'same-origin', cache: 'no-store'}).then((r) => {
    if (r.ok) return r.json();
    return r.json().catch(() => ({})).then((b) => { throw new Error(b.error || 'The report data could not be loaded (' + r.status + ').'); });
  });
  const start = (d) => {
    const first = !started;
    ALL = d.students; META = Object.assign({asOf: d.asOf}, d.meta || {}); PLACED = d.placed || []; IIT = d.iit || []; WEEKS = d.weeks || []; WEEKLY = d.weekly || [];
    const cnt = (rows, k) => { const c = {}; rows.forEach((s) => { c[s[k]] = (c[s[k]] || 0) + 1; }); return Object.keys(c).filter(Boolean).sort((a, b) => c[b] - c[a]); };
    STACKS = cnt(ALL, 'stack');
    $('f-stack').replaceChildren(el('option', {value: '', text: 'All stacks'}), ...STACKS.map((s) => el('option', {value: s, text: s})));
    $('f-prog').replaceChildren(el('option', {value: '', text: 'All programmes'}), ...cnt(ALL, 'prog').map((s) => el('option', {value: s, text: s})));
    // The 7 and 14-day windows compare one day with another, so they appear once MailFlow has that many days of history.
    const hd = META.historyDays || 0;
    const wins = WIN.filter((w) => (w.k === '7' ? hd >= 7 : w.k === '14' ? hd >= 14 : true));
    $('f-win').replaceChildren(...wins.map((w) => el('option', {value: w.k, text: w.label})));
    if (!wins.some((w) => w.k === F.w)) F.w = '30';
    $('groupby').replaceChildren(...Object.keys(GROUPS).map((k) => el('option', {value: k, text: GROUPS[k]})));
    const qs = new URLSearchParams(location.search);
    if (TABS.includes(qs.get('tab'))) F.tab = qs.get('tab');
    if (STACKS.includes(qs.get('stack'))) F.stack = qs.get('stack');
    if (qs.get('prog')) F.prog = qs.get('prog');
    if (WK[qs.get('w')]) F.w = qs.get('w');
    if (!wins.some((w) => w.k === F.w)) F.w = '30';
    if (!started) {
    started = true;
    $('f-stack').addEventListener('change', (e) => setFilter({stack: e.target.value}));
    $('f-prog').addEventListener('change', (e) => setFilter({prog: e.target.value}));
    $('f-win').addEventListener('change', (e) => setFilter({w: e.target.value}));
    $('f-reset').addEventListener('click', () => setFilter({stack: '', prog: '', w: '30'}));
    document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => { F.tab = b.dataset.tab; showTab(); writeUrl(); window.scrollTo({top: 0}); }));
    $('groupby').addEventListener('change', drawCohorts);
    $('deadline').addEventListener('input', drawSX);
    $('s-close').addEventListener('click', () => { $('student').hidden = true; });
    $('r-close').addEventListener('click', () => { $('report').hidden = true; });
    $('form').addEventListener('submit', (e) => { e.preventDefault(); runSearch($('q').value, true); });
    $('examples').replaceChildren(...EXAMPLES.map((x) => { const b = el('button', {class: 'chip', type: 'button', text: x}); b.addEventListener('click', () => { $('q').value = x; runSearch(x, true); }); return b; }));
    $('csv').addEventListener('click', () => {
      if (!current) return;
      const q = (v) => { const t = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
      const lines = [current.cols.map((c) => q(c[1])).join(',')].concat(current.rows.map((s) => current.cols.map((c) => q(s[c[0]])).join(',')));
      const a = el('a', {href: URL.createObjectURL(new Blob(['\ufeff' + lines.join('\n')], {type: 'text/csv'})), download: 'students.csv'});
      document.body.append(a); a.click(); a.remove();
    });
    const themeLabel = () => { $('theme').textContent = document.documentElement.classList.contains('dark') ? 'Light mode' : 'Dark mode'; };
    themeLabel();
    $('theme').addEventListener('click', () => { const dk = document.documentElement.classList.toggle('dark'); try { localStorage.setItem('pf-theme', dk ? 'dark' : 'light'); } catch (e) { /* private mode */ } themeLabel(); });
    const savedList = () => { try { return JSON.parse(localStorage.getItem('pf-saved') || '[]'); } catch (e) { return []; } };
    const drawSaved = () => {
      const list = savedList();
      $('saved').replaceChildren(...(list.length ? [el('span', {class: 'muted', text: 'Saved:'})] : []).concat(list.flatMap((x) => {
        const b = el('button', {class: 'chip', type: 'button', text: x}); b.addEventListener('click', () => { $('q').value = x; runSearch(x, true); });
        const del = el('button', {class: 'chip', type: 'button', text: '×', title: 'Remove this saved search', 'aria-label': 'Remove saved search: ' + x});
        del.addEventListener('click', () => { try { localStorage.setItem('pf-saved', JSON.stringify(savedList().filter((y) => y !== x))); } catch (e) { /* private mode */ } drawSaved(); });
        return [b, del];
      })));
    };
    $('save').addEventListener('click', () => { if (!current || !current.q) return; const list = savedList().filter((y) => y !== current.q); list.unshift(current.q); try { localStorage.setItem('pf-saved', JSON.stringify(list.slice(0, 12))); } catch (e) { /* private mode */ } drawSaved(); });
    $('copylink').addEventListener('click', () => {
      if (!current || !current.q) return;
      const h = host(), p = new URLSearchParams(h.location.search); p.delete('embed'); p.set('q', current.q);
      const url = h.location.origin + h.location.pathname + '?' + p;
      const done = () => { $('copylink').textContent = 'Link copied'; };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, () => { prompt('Copy this link', url); }); else prompt('Copy this link', url);
    });
    drawSaved();
    $('refresh').addEventListener('click', refreshNow);
    }
    render();
    drawFresh();
    if (first && qs.get('q')) { $('q').value = qs.get('q'); runSearch(qs.get('q'), false); }
    window.__pf = {parse, all: () => ALL, M, P, view: () => VIEW};
  };
  const fail = (e) => {
    $('scope').textContent = e.message || 'The report data could not be loaded.';
    document.querySelectorAll('.view').forEach((v) => { v.hidden = true; });
    $('controls').classList.add('loadfail');
    console.error(e);
  };

  // ---------- freshness and the Refresh button ----------
  const ago = (iso) => {
    const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
    return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago';
  };
  const drawFresh = () => {
    const at = META.refreshedAt;
    $('fresh').textContent = at ? 'Read from the sheet ' + ago(at) : 'Data as of ' + longDate(META.asOf);
  };
  const refreshNow = () => {
    const b = $('refresh');
    b.disabled = true; b.textContent = 'Reading the sheet…';
    fetch(DATA_URL.replace(/\/data$/, '/refresh'), {method: 'POST', credentials: 'same-origin'})
      .then((r) => r.json().catch(() => ({})).then((j) => ({ok: r.ok && j.ok !== false, j})))
      .then(({ok, j}) => {
        if (!ok) throw new Error(j.error || 'The sheet could not be read.');
        return getData().then(start);
      })
      .catch((e) => { $('fresh').textContent = e.message; })
      .then(() => { b.disabled = false; b.textContent = 'Refresh from sheet'; });
  };

  getData().then(start).catch(fail);
})();
