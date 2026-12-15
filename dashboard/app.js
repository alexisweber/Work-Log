/* ==========================================================================
   Work log dashboard · app.js

   Charts the Work Log database: how logged time splits by Stage, Category or Type
   for a day, week, month or quarter. Read-only. Data comes from the same
   Cloudflare Worker as the work log widget (GET /logs).

   Embed URL:  …/dashboard/#api=<worker url>&key=<WIDGET_KEY>[&theme=dark]

   1. Config           5. Grouping and colors     9. Bar charts
   2. Taxonomy         6. Data                   10. Legend, tooltip, table
   3. State            7. Periods                11. Events and init
   4. Dates            8. Pie chart
   ========================================================================== */

'use strict';

/* 1. Config ---------------------------------------------------------------- */

const hash = new URLSearchParams(location.hash.slice(1));
const CONFIG = {
  api: (hash.get('api') || '').replace(/\/+$/, ''),
  key: hash.get('key') || '',
  theme: hash.get('theme') || '',
  storageKey: 'worklog-dashboard:prefs:v1',
  themeKey: 'worklog-widget:theme',          // shared with the work log widget
};


/* 2. Taxonomy ---------------------------------------------------------------
   Three ways to color the charts: by Stage, Category or Type. Each list is the
   fixed order slices, stacks, legends and the table follow, so a color always
   means the same thing. Every group belongs to a color family (a CSS token in
   style.css); groups sharing a family get shades of it, darkest first.
   An entry with the property left empty counts as "NA". */

const NONE = 'NA';

const GROUPINGS = {
  stage: {
    label: 'Stage',
    families: [
      ['--c-red',    ['Planning']],
      ['--c-orange', ['Execution']],
      ['--c-yellow', ['Assessment']],
      ['--c-green',  ['Finalize']],
    ],
  },
  cat: {
    label: 'Category',
    families: [
      ['--c-blue',   ['Experiment']],
      ['--c-purple', ['Analysis']],
      ['--c-green2', ['Dissemination']],
      ['--c-pink',   ['Support']],
      ['--c-gray',   ['Participation']],
    ],
  },
  type: {
    label: 'Type',
    families: [
      ['--c-blue',    ['Sample Selection', 'Sectioning', 'Co-embedding', 'Imaging', 'FACS', 'Spatial Sequencing', 'scRNA-seq']],
      ['--c-purple',  ['Pipeline Dev', 'QC', 'Data Integration', 'Spatial Data Preparation', 'scRNA-seq Data Preparation',
                       'Cell-Type Annotation', 'DE', 'Multi-Modal Integration', 'Modeling']],
      ['--c-yellow',  ['Optimization', 'Troubleshoot']],
      ['--c-green2',  ['Figures', 'Slides', 'Writing', 'Speech']],
      ['--c-gray',    ['Meeting']],
      ['--c-orange',  ['Data Management']],
    ],
  },
};

/** Older spellings that should count as the listed name. */
const ALIASES = { 'Spatial-Sequencing': 'Spatial Sequencing' };

/* An entry with no Type is shown under its Category in Type view, in that
   Category's color (Support, Participation). */
const CATEGORY_FAMILY = Object.fromEntries(GROUPINGS.cat.families.flatMap(([v, names]) => names.map((n) => [n, v])));

/* 3. State -------------------------------------------------------------------- */

const VIEWS = ['day', 'week', 'month', 'quarter'];

function loadPrefs() {
  const base = { view: 'day', shape: 'pie', unit: 'time', group: 'cat', collapsed: false };
  try {
    const saved = JSON.parse(localStorage.getItem(CONFIG.storageKey) || '{}');
    return {
      view: VIEWS.includes(saved.view) ? saved.view : base.view,
      shape: saved.shape === 'bar' ? 'bar' : 'pie',
      unit: saved.unit === 'pct' ? 'pct' : 'time',
      group: ['cat', 'type', 'stage'].includes(saved.group) ? saved.group : 'cat',
      collapsed: saved.collapsed === true,
    };
  } catch {
    return base;
  }
}

const prefs = loadPrefs();
let anchor = startOfDay(new Date());     // the day the current period contains
const cache = new Map();                 // "from|to" → Promise<log[]>
let renderToken = 0;

const $ = (id) => document.getElementById(id);
const el = {
  dash: $('dash'),
  sideToggle: $('side-toggle'),
  viewBtns: document.querySelectorAll('[data-view]'),
  shapeBtns: document.querySelectorAll('[data-shape]'),
  unitBtns: document.querySelectorAll('[data-unit]'),
  groupBtns: document.querySelectorAll('[data-group]'),
  prev: $('prev'),
  next: $('next'),
  period: $('period'),
  legend: $('legend'),
  chart: $('chart'),
  tip: $('tip'),
  table: $('table'),
  sync: $('sync'),
  reload: $('reload'),
  themeLight: $('theme-light'),
  themeDark: $('theme-dark'),
};

function savePrefs() {
  try { localStorage.setItem(CONFIG.storageKey, JSON.stringify(prefs)); } catch { /* private mode */ }
}


/* 4. Dates ------------------------------------------------------------------- */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];
const MONTH_ABBR = ['Jan.', 'Feb.', 'Mar.', 'Apr.', 'May', 'Jun.', 'Jul.', 'Aug.', 'Sep.', 'Oct.', 'Nov.', 'Dec.'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_MS = 86400000;

function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
function mondayOf(d) { return addDays(d, -((d.getDay() + 6) % 7)); }
function daysInMonth(y, m) { return new Date(y, m + 1, 0).getDate(); }

/** Move by whole months, keeping the day where it exists (Jan 31 → Feb 28). */
function addMonths(d, n) {
  const y = d.getFullYear();
  const m = d.getMonth() + n;
  const target = new Date(y, m, 1);
  return new Date(target.getFullYear(), target.getMonth(),
    Math.min(d.getDate(), daysInMonth(target.getFullYear(), target.getMonth())));
}

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const mdy = (d) => `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(2)}`;
const sameDay = (a, b) => ymd(a) === ymd(b);

/** "9 AM", "12 PM" */
function hourLabel(minutesOfDay) {
  const h = Math.floor(minutesOfDay / 60) % 24;
  return `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "9:05 AM" */
function clockLabel(date) {
  const h = date.getHours();
  return `${h % 12 || 12}:${pad(date.getMinutes())} ${h < 12 ? 'AM' : 'PM'}`;
}

/**
 * Durations: under an hour in minutes ("45 min"), otherwise hours and the
 * leftover minutes ("6 hr 55 min", "2 hr"). `short` is the compact form for
 * narrow bar totals ("6h 55m").
 */
function fmtMin(m, short = false) {
  const total = Math.round(m);
  if (total < 60) return short ? `${total}m` : `${total} min`;
  const h = Math.floor(total / 60);
  const rest = total % 60;
  if (short) return rest ? `${h.toLocaleString()}h ${rest}m` : `${h.toLocaleString()}h`;
  return rest ? `${h.toLocaleString()} hr ${rest} min` : `${h.toLocaleString()} hr`;
}
const fmtPct = (p) => `${p >= 10 || p === 0 ? Math.round(p) : p.toFixed(1)}%`;


/* 5. Grouping and colors ------------------------------------------------------ */

const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** What a log counts toward in the current grouping. */
function groupOf(log) {
  if (prefs.group === 'stage') return log.stage || NONE;
  if (prefs.group === 'cat') return log.category || NONE;
  const type = ALIASES[log.type] || log.type;
  return type || log.category || NONE;
}

/** Position in the fixed order; names not in the lists go after, A–Z; NA last. */
function groupRank(name) {
  let i = 0;
  for (const [, names] of GROUPINGS[prefs.group].families) {
    for (const n of names) {
      if (n === name) return i;
      i++;
    }
  }
  if (prefs.group === 'type' && CATEGORY_FAMILY[name]) return 200 + Object.keys(CATEGORY_FAMILY).indexOf(name);
  return name === NONE ? 9999 : 1000;
}

const byRank = (a, b) => groupRank(a) - groupRank(b) || a.localeCompare(b);

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}
function rgbToHex(rgb) {
  return `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
}
/** Mix toward white (f > 0) or black (f < 0). */
function shade(hex, f) {
  const target = f > 0 ? 255 : 0;
  return rgbToHex(hexToRgb(hex).map((v) => v + (target - v) * Math.abs(f)));
}

/**
 * A group's color: its family's color, or a shade of it when the family has
 * several members (e.g. the blue Types run dark to light in list order), so
 * neighbors in a stack stay tellable apart. Unlisted names and NA are gray.
 */
function colorOf(name) {
  if (name === NONE) return cssVar('--c-na');
  for (const [token, names] of GROUPINGS[prefs.group].families) {
    const i = names.indexOf(name);
    if (i < 0) continue;
    const base = cssVar(token);
    if (names.length === 1) return base;
    return shade(base, -0.28 + (0.62 * i) / (names.length - 1));
  }
  if (prefs.group === 'type' && CATEGORY_FAMILY[name]) return cssVar(CATEGORY_FAMILY[name]);
  return cssVar('--c-na');
}

/** Ink that reads on a fill: dark text on light fills, white on dark ones. */
function inkOn(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.36 ? '#1E2A2F' : '#FFFFFF';
}


/* 6. Data ------------------------------------------------------------------- */

/** Work Log entries whose Start falls on a local day in [from, to]. */
async function getLogs(from, to) {
  const key = `${ymd(from)}|${ymd(to)}`;
  if (!cache.has(key)) {
    // A day either side: Notion compares dates in UTC, this widget in local time.
    const req = fetchLogs(addDays(from, -1), addDays(to, 1)).then((logs) => logs
      .map((l) => ({ ...l, s: new Date(l.start), e: new Date(l.stop) }))
      .filter((l) => l.s >= from && l.s < addDays(to, 1) && l.e > l.s)
      .map((l) => ({ ...l, min: (l.e - l.s) / 60000 })));
    req.catch(() => cache.delete(key));
    cache.set(key, req);
  }
  return cache.get(key);
}

async function fetchLogs(from, to) {
  if (!CONFIG.api || !CONFIG.key) {
    throw new Error('Add #api=<worker url>&key=<WIDGET_KEY> to the embed URL.');
  }
  let res;
  try {
    res = await fetch(`${CONFIG.api}/logs?from=${ymd(from)}&to=${ymd(to)}`, {
      headers: { 'X-Widget-Key': CONFIG.key },
    });
  } catch {
    throw new Error('Could not reach the Worker. Check api= in the embed URL and ALLOWED_ORIGIN.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(res.status === 404
      ? 'The Worker has no /logs route yet. Paste the updated worker.js into Cloudflare.'
      : data.error || `Worker error ${res.status}`);
  }
  return data.logs || [];
}

/** Sum minutes per group. → { total, groups: [{name, min, pct}] } in fixed order. */
function summarize(logs) {
  const sums = new Map();
  for (const l of logs) sums.set(groupOf(l), (sums.get(groupOf(l)) || 0) + l.min);
  const total = [...sums.values()].reduce((a, b) => a + b, 0);
  const groups = [...sums.keys()].sort(byRank).map((name) => ({
    name, min: sums.get(name), pct: total ? (sums.get(name) / total) * 100 : 0,
  }));
  return { total, groups };
}


/* 7. Periods -----------------------------------------------------------------
   period() says what's on screen: the days to load, the heading and how far
   an arrow moves. Pie shows one day/week/month/quarter. Bars show a set of
   them: Daily → the days of a week, Weekly → the weeks of a month, Monthly →
   the months of a year, Quarterly → the quarters of a year. */

function weekLabel(monday, logs) {
  // Monday–Friday, stretched to Saturday or Sunday when there's weekend work.
  let end = addDays(monday, 4);
  for (const l of logs || []) {
    const d = startOfDay(l.s);
    if (d > end && d <= addDays(monday, 6)) end = d;
  }
  return `${mdy(monday)}-${mdy(end)}`;
}

function period() {
  const a = anchor;
  const y = a.getFullYear();
  const pie = prefs.shape === 'pie';

  if (pie) {
    switch (prefs.view) {
      case 'day':
        return { from: a, to: a, step: (n) => addDays(a, n),
          label: () => `${WEEKDAYS[a.getDay()]}, ${MONTH_ABBR[a.getMonth()]} ${a.getDate()} ${y}` };
      case 'week': {
        const mon = mondayOf(a);
        return { from: mon, to: addDays(mon, 6), step: (n) => addDays(a, 7 * n),
          label: (logs) => weekLabel(mon, logs) };
      }
      case 'month':
        return { from: new Date(y, a.getMonth(), 1), to: new Date(y, a.getMonth() + 1, 0),
          step: (n) => addMonths(a, n), label: () => `${MONTHS[a.getMonth()]}, ${y}` };
      default: {
        const q = Math.floor(a.getMonth() / 3);
        return { from: new Date(y, q * 3, 1), to: new Date(y, q * 3 + 3, 0),
          step: (n) => addMonths(a, 3 * n), label: () => `Q${q + 1}, ${y}` };
      }
    }
  }

  switch (prefs.view) {
    case 'day': {
      const mon = mondayOf(a);
      return { from: mon, to: addDays(mon, 6), step: (n) => addDays(a, 7 * n),
        label: (logs) => weekLabel(mon, logs) };
    }
    case 'week': {
      const first = new Date(y, a.getMonth(), 1);
      const last = new Date(y, a.getMonth() + 1, 0);
      // Week1 is the first week with a weekday in this month (so a month that
      // starts on a weekend doesn't open with last month's week).
      let from = mondayOf(first);
      if (addDays(from, 4) < first) from = addDays(from, 7);
      return { from, to: addDays(mondayOf(last), 6), step: (n) => addMonths(a, n),
        label: () => `${MONTHS[a.getMonth()]}, ${y}` };
    }
    default:
      return { from: new Date(y, 0, 1), to: new Date(y, 11, 31), step: (n) => addMonths(a, 12 * n),
        label: () => String(y) };
  }
}

/** The bars for Weekly / Monthly / Quarterly: each a label and a day range. */
function barUnits(p) {
  const y = anchor.getFullYear();
  if (prefs.view === 'week') {
    const units = [];
    for (let mon = p.from, i = 1; mon <= p.to; mon = addDays(mon, 7), i++) {
      units.push({ label: `Week${i}`, sub: `${mdy(mon)}-${mdy(addDays(mon, 4))}`, from: mon, to: addDays(mon, 6) });
    }
    return units;
  }
  if (prefs.view === 'month') {
    return MONTHS.map((name, m) => ({ label: name, short: name.slice(0, 3), from: new Date(y, m, 1), to: new Date(y, m + 1, 0) }));
  }
  return [0, 1, 2, 3].map((q) => ({ label: `Q${q + 1}`, from: new Date(y, q * 3, 1), to: new Date(y, q * 3 + 3, 0) }));
}


/* 8. Pie chart ---------------------------------------------------------------- */

const SVG_NS = 'http://www.w3.org/2000/svg';
function svgEl(name, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

function arcPath(cx, cy, r, a0, a1) {
  if (a1 - a0 >= Math.PI * 2 - 1e-6) {   // a full circle can't be one arc
    return `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r} Z`;
  }
  const p = (a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const [x0, y0] = p(a0);
  const [x1, y1] = p(a1);
  return `M ${cx} ${cy} L ${x0} ${y0} A ${r} ${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${x1} ${y1} Z`;
}

function renderPie(logs) {
  const W = el.chart.clientWidth || 600;
  const narrow = W < 520;                       // too tight for leader labels
  const H = narrow ? 280 : 340;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, height: H });
  const cx = W / 2;
  const cy = H / 2;
  const r = narrow ? Math.min(120, W / 2 - 20) : Math.min(H / 2 - 36, (W - 340) / 2, 140);

  const { total, groups } = summarize(logs);

  if (!total) {
    svg.append(svgEl('circle', { cx, cy, r, class: 'shadow' }));
    svg.append(svgEl('text', { x: cx, y: cy + 6, 'text-anchor': 'middle', class: 'empty-title' }, 'No Logs'));
    el.chart.replaceChildren(svg);
    el.chart.setAttribute('aria-label', 'No logs in this period');
    renderLegend([], false);
    renderTable([]);
    return;
  }

  let a = -Math.PI / 2;
  const labels = [];
  for (const g of groups) {
    const span = (g.min / total) * Math.PI * 2;
    const color = colorOf(g.name);
    const path = svgEl('path', { d: arcPath(cx, cy, r, a, a + span), fill: color, class: 'mark', tabindex: 0 });
    attachTip(path, color, () => [g.name, `${fmtMin(g.min)} · ${fmtPct(g.pct)}`]);
    svg.append(path);

    const mid = a + span / 2;
    const roomy = span * r * 0.62 > 64 && span > 0.7 && r > 80;   // text fits inside
    if (roomy) {                                 // minutes and percent inside
      const tx = cx + Math.cos(mid) * r * 0.62;
      const ty = cy + Math.sin(mid) * r * 0.62;
      const ink = inkOn(color);
      svg.append(svgEl('text', { x: tx, y: ty - 3, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 600, style: `fill:${ink}` }, fmtMin(g.min)));
      svg.append(svgEl('text', { x: tx, y: ty + 12, 'text-anchor': 'middle', 'font-size': 11, style: `fill:${ink}` }, fmtPct(g.pct)));
    }
    labels.push({ g, mid, roomy });
    a += span;
  }

  if (!narrow) placeLeaderLabels(svg, labels, cx, cy, r, H);
  el.chart.replaceChildren(svg);
  el.chart.setAttribute('aria-label', `Pie chart of ${fmtMin(total)} logged: `
    + groups.map((g) => `${g.name} ${fmtPct(g.pct)}`).join(', '));
  renderLegend(groups, narrow, true);            // narrow: the legend names the slices
  renderTable([{ unit: '', ...summarize(logs) }]);
}

/** Names outside the pie on leader lines, nudged apart so none overlap. */
function placeLeaderLabels(svg, labels, cx, cy, r, H) {
  const sides = { left: [], right: [] };
  for (const l of labels) {
    const right = Math.cos(l.mid) >= 0;
    l.lines = l.roomy ? 1 : 2;                   // small slices carry their numbers outside
    l.y = cy + Math.sin(l.mid) * (r + 18);
    (right ? sides.right : sides.left).push(l);
  }
  for (const [side, list] of Object.entries(sides)) {
    list.sort((p, q) => p.y - q.y);
    for (let i = 1; i < list.length; i++) {
      const min = list[i - 1].y + list[i - 1].lines * 14 + 4;
      if (list[i].y < min) list[i].y = min;
    }
    const overflow = list.length ? list[list.length - 1].y + list[list.length - 1].lines * 14 - (H - 4) : 0;
    if (overflow > 0) {                           // pushed off the bottom: shift the run up
      for (let i = list.length - 1; i >= 0; i--) {
        list[i].y -= overflow;
        if (i && list[i - 1].y + list[i - 1].lines * 14 + 4 <= list[i].y) break;
      }
    }
    const dir = side === 'right' ? 1 : -1;
    for (const l of list) {
      const x0 = cx + Math.cos(l.mid) * (r + 2);
      const y0 = cy + Math.sin(l.mid) * (r + 2);
      const x1 = cx + Math.cos(l.mid) * (r + 14);
      const xText = cx + dir * (r + 30);
      const yLine = l.y - 4;
      svg.append(svgEl('path', { class: 'leader', d: `M ${x0} ${y0} L ${x1} ${yLine} L ${xText - dir * 4} ${yLine}` }));
      svg.append(svgEl('rect', { x: dir > 0 ? xText : xText - 8, y: yLine - 4, width: 8, height: 8, rx: 2, fill: colorOf(l.g.name) }));
      const anchor = dir > 0 ? 'start' : 'end';
      const tx = xText + dir * 12;
      svg.append(svgEl('text', { x: tx, y: l.y, 'text-anchor': anchor, 'font-size': 12, 'font-weight': 500 }, l.g.name));
      if (l.lines === 2) {
        svg.append(svgEl('text', { x: tx, y: l.y + 14, 'text-anchor': anchor, 'font-size': 11, class: 't-muted' },
          `${fmtMin(l.g.min)} · ${fmtPct(l.g.pct)}`));
      }
    }
  }
}


/* 9. Bar charts -------------------------------------------------------------- */

/** Round a maximum up to 1, 2 or 5 × 10ⁿ and give ~4 ticks. */
function niceScale(max) {
  if (max <= 0) return { max: 60, ticks: [0, 15, 30, 45, 60] };
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const top = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(v);
  return { max: top, ticks };
}

function barFrame(n, { bottom = 36 } = {}) {
  const W = el.chart.clientWidth || 600;
  const H = 340;
  const m = { top: 38, right: 10, bottom, left: 58 };
  const plotW = W - m.left - m.right;
  const band = plotW / n;
  const barW = Math.max(10, Math.min(56, band * 0.62));
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, height: H });
  return { W, H, m, plotH: H - m.top - m.bottom, band, barW, svg, x: (i) => m.left + band * i + (band - barW) / 2 };
}

function drawYAxis(f, ticks, toY, fmt, title) {
  const g = svgEl('g', { class: 'grid' });
  const labels = svgEl('g');
  for (const t of ticks) {
    const y = toY(t);
    g.append(svgEl('line', { x1: f.m.left, x2: f.W - f.m.right, y1: y, y2: y }));
    labels.append(svgEl('text', { x: f.m.left - 8, y: y + 4, 'text-anchor': 'end', 'font-size': 11, class: 't-muted' }, fmt(t)));
  }
  f.svg.append(g, labels);
  if (title) {
    f.svg.append(svgEl('text', { x: 4, y: f.m.top - 14, 'font-size': 11, class: 't-muted' }, title));
  }
}

function drawXLabel(f, i, label, sub) {
  const cx = f.m.left + f.band * i + f.band / 2;
  const y = f.H - f.m.bottom + 16;
  f.svg.append(svgEl('text', { x: cx, y, 'text-anchor': 'middle', 'font-size': 12 }, label));
  if (sub) f.svg.append(svgEl('text', { x: cx, y: y + 14, 'text-anchor': 'middle', 'font-size': 10, class: 't-muted' }, sub));
}

function drawTotal(f, i, minutes) {
  if (!minutes) return;
  const x = f.m.left + f.band * i + f.band / 2;
  const attrs = { x, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 600 };
  if (f.band >= 92) {
    f.svg.append(svgEl('text', { ...attrs, y: f.m.top - 10 }, fmtMin(minutes)));
    return;
  }
  // Narrow bars: compact form, hours over minutes ("86h" / "20m").
  const [hours, rest] = fmtMin(minutes, true).split(' ');
  if (rest) {
    f.svg.append(svgEl('text', { ...attrs, y: f.m.top - 21 }, hours));
    f.svg.append(svgEl('text', { ...attrs, y: f.m.top - 9 }, rest));
  } else {
    f.svg.append(svgEl('text', { ...attrs, y: f.m.top - 10 }, hours));
  }
}

function segment(f, x, y, h, color, tip) {
  const rect = svgEl('rect', { x, y, width: f.barW, height: Math.max(1.5, h), rx: 3, fill: color, class: 'mark', tabindex: 0 });
  attachTip(rect, color, tip);
  f.svg.append(rect);
}

function shadowBar(f, i) {
  f.svg.append(svgEl('rect', { x: f.x(i), y: f.m.top, width: f.barW, height: f.plotH, rx: 3, class: 'shadow' }));
}

/** Daily bars: one per weekday, each entry drawn at its real time of day. */
function renderDayBars(logs, p) {
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(p.from, i);
    const dayLogs = logs.filter((l) => sameDay(l.s, d));
    if (i < 5 || dayLogs.length) days.push({ d, logs: dayLogs });   // weekends only when worked
  }
  const f = barFrame(days.length);
  const anyLogs = logs.length > 0;

  if (prefs.unit === 'time') {
    // Y runs from the week's earliest Start to its latest Stop, on the hour.
    const mins = (date, base) => (date - base) / 60000;
    let lo = 9 * 60;
    let hi = 17 * 60;
    if (anyLogs) {
      lo = Math.min(...logs.map((l) => mins(l.s, startOfDay(l.s))));
      hi = Math.max(...logs.map((l) => mins(l.e, startOfDay(l.s))));
      lo = Math.floor(lo / 60) * 60;
      hi = Math.max(lo + 60, Math.ceil(hi / 60) * 60);
    }
    const toY = (m) => f.m.top + ((m - lo) / (hi - lo)) * f.plotH;   // earliest at the top
    const stepH = (hi - lo) / 60 > 10 ? 120 : 60;
    const ticks = [];
    for (let t = lo; t <= hi; t += stepH) ticks.push(t);
    drawYAxis(f, ticks, toY, hourLabel);

    days.forEach((day, i) => {
      drawXLabel(f, i, WEEKDAYS[day.d.getDay()], mdy(day.d));
      if (!day.logs.length) { shadowBar(f, i); return; }
      for (const block of mergeBlocks(day.logs)) {
        const y0 = toY(mins(block.s, day.d));
        const y1 = toY(mins(block.e, day.d));
        const color = colorOf(block.group);
        segment(f, f.x(i), y0, y1 - y0, color, () => [
          block.names.join(', '),
          `${block.group} · ${fmtMin(block.min)}`,
          `${clockLabel(block.s)} – ${clockLabel(block.e)}`,
        ]);
      }
      drawTotal(f, i, day.logs.reduce((a, l) => a + l.min, 0));
    });
  } else {
    const toY = (pct) => f.m.top + f.plotH - (pct / 100) * f.plotH;
    drawYAxis(f, [0, 25, 50, 75, 100], toY, (t) => `${t}%`);
    days.forEach((day, i) => {
      drawXLabel(f, i, WEEKDAYS[day.d.getDay()], mdy(day.d));
      if (!day.logs.length) { shadowBar(f, i); return; }
      stack(f, i, summarize(day.logs), toY, 'pct');
      drawTotal(f, i, day.logs.reduce((a, l) => a + l.min, 0));
    });
  }

  el.chart.replaceChildren(f.svg);
  el.chart.setAttribute('aria-label', `Stacked bars by day for ${p.label(logs)}`);
  renderLegend(summarize(logs).groups, true);
  renderTable(days.map((day) => ({ unit: `${WEEKDAYS[day.d.getDay()].slice(0, 3)} ${mdy(day.d)}`, ...summarize(day.logs) })));
}

/**
 * Back-to-back entries of the same group (no gap) become one block, so a run
 * of related work reads as one piece. Gaps stay empty.
 */
function mergeBlocks(logs) {
  const blocks = [];
  for (const l of [...logs].sort((a, b) => a.s - b.s)) {
    const group = groupOf(l);
    const last = blocks[blocks.length - 1];
    if (last && last.group === group && l.s - last.e <= 60000 && l.s >= last.s) {
      if (l.e > last.e) last.e = l.e;
      last.min += l.min;
      if (!last.names.includes(l.name)) last.names.push(l.name || 'Untitled');
    } else {
      blocks.push({ group, s: l.s, e: l.e, min: l.min, names: [l.name || 'Untitled'] });
    }
  }
  return blocks;
}

/** One stacked bar: groups bottom-up in fixed order. */
function stack(f, i, summary, toY, unit) {
  let acc = 0;
  for (const g of summary.groups) {
    const v = unit === 'pct' ? g.pct : g.min;
    const y0 = toY(acc + v);
    const y1 = toY(acc);
    const color = colorOf(g.name);
    segment(f, f.x(i), y0, y1 - y0, color, () => [
      g.name, unit === 'pct' ? `${fmtPct(g.pct)} of logged time` : fmtMin(g.min),
    ]);
    acc += v;
  }
}

/** Weekly / Monthly / Quarterly bars: minutes or percent per group. */
function renderUnitBars(logs, p) {
  const units = barUnits(p).map((u) => ({
    ...u, ...summarize(logs.filter((l) => l.s >= u.from && l.s < addDays(u.to, 1))),
  }));
  const f = barFrame(units.length, { bottom: prefs.view === 'week' ? 48 : 36 });
  const short = prefs.view === 'month' && f.band < 62;

  let toY;
  if (prefs.unit === 'time') {
    // Ticks on whole hours once the tallest bar passes two hours.
    const most = Math.max(0, ...units.map((u) => u.total));
    const inHours = most > 120;
    const scale = niceScale(inHours ? most / 60 : most);
    const k = inHours ? 60 : 1;
    const max = scale.max * k;
    toY = (v) => f.m.top + f.plotH - (v / max) * f.plotH;
    drawYAxis(f, scale.ticks.map((t) => t * k), toY, (t) => (t === 0 ? '0' : fmtMin(t, true)));
  } else {
    toY = (v) => f.m.top + f.plotH - (v / 100) * f.plotH;
    drawYAxis(f, [0, 25, 50, 75, 100], toY, (t) => `${t}%`);
  }

  units.forEach((u, i) => {
    drawXLabel(f, i, short ? u.short : u.label, u.sub);
    if (!u.total) { shadowBar(f, i); return; }
    stack(f, i, u, toY, prefs.unit);
    drawTotal(f, i, u.total);
  });

  el.chart.replaceChildren(f.svg);
  el.chart.setAttribute('aria-label', `Stacked bars for ${p.label(logs)}`);
  renderLegend(summarize(logs).groups, true);
  renderTable(units.map((u) => ({ unit: u.sub ? `${u.label} (${u.sub})` : u.label, total: u.total, groups: u.groups })));
}


/* 10. Legend, tooltip, table ------------------------------------------------- */

function renderLegend(groups, show, withNumbers = false) {
  el.legend.replaceChildren(...(show ? groups : []).map((g) => {
    const item = document.createElement('span');
    item.className = 'legend__item';
    const sw = document.createElement('span');
    sw.className = 'legend__swatch';
    sw.style.background = colorOf(g.name);
    item.append(sw, withNumbers ? `${g.name} · ${fmtMin(g.min)} · ${fmtPct(g.pct)}` : g.name);
    return item;
  }));
}

/** Hover or focus a mark → a box tinted with its color, beside the pointer. */
function attachTip(node, color, lines) {
  const show = (x, y) => {
    const [head, ...rest] = lines();
    el.tip.style.setProperty('--tip', color);
    el.tip.replaceChildren(
      Object.assign(document.createElement('div'), { className: 'tip__head', textContent: head }),
      ...rest.map((t) => Object.assign(document.createElement('div'), { className: 'tip__sub', textContent: t })),
    );
    el.tip.hidden = false;
    const w = el.tip.offsetWidth;
    const h = el.tip.offsetHeight;
    const left = x + 14 + w > innerWidth ? x - w - 14 : x + 14;
    el.tip.style.left = `${Math.max(4, left)}px`;
    el.tip.style.top = `${Math.min(innerHeight - h - 4, Math.max(4, y - h / 2))}px`;
  };
  node.addEventListener('pointermove', (e) => show(e.clientX, e.clientY));
  node.addEventListener('pointerleave', hideTip);
  node.addEventListener('focus', () => {
    const r = node.getBoundingClientRect();
    show(r.right, r.top + r.height / 2);
  });
  node.addEventListener('blur', hideTip);
}

function hideTip() { el.tip.hidden = true; }

/** The same numbers as a table, for reading exact values. */
function renderTable(rows) {
  const lines = rows.flatMap((r) => r.groups.map((g) => [r.unit, g.name, Math.round(g.min), fmtPct(g.pct)]));
  if (!lines.length) {
    el.table.textContent = 'No logs in this period.';
    return;
  }
  const hasUnit = rows.some((r) => r.unit);
  const table = document.createElement('table');
  const head = table.createTHead().insertRow();
  for (const [text, num] of [...(hasUnit ? [['Period']] : []), [GROUPINGS[prefs.group].label], ['Time', 1], ['Share', 1]]) {
    const th = document.createElement('th');
    th.textContent = text;
    if (num) th.className = 'num';
    head.append(th);
  }
  const body = table.createTBody();
  for (const [unit, name, min, pct] of lines) {
    const row = body.insertRow();
    for (const [v, num] of [...(hasUnit ? [[unit]] : []), [name], [fmtMin(min), 1], [pct, 1]]) {
      const td = row.insertCell();
      td.textContent = v;
      if (num) td.className = 'num';
    }
  }
  el.table.replaceChildren(table);
}


/* 11. Events and init -------------------------------------------------------- */

function renderControls() {
  el.dash.classList.toggle('is-collapsed', prefs.collapsed);
  el.sideToggle.setAttribute('aria-expanded', String(!prefs.collapsed));
  el.sideToggle.title = prefs.collapsed ? 'Expand panel' : 'Collapse panel';
  for (const b of el.viewBtns) b.setAttribute('aria-pressed', String(b.dataset.view === prefs.view));
  for (const b of el.shapeBtns) b.setAttribute('aria-pressed', String(b.dataset.shape === prefs.shape));
  for (const b of el.groupBtns) {
    b.setAttribute('aria-checked', String(b.dataset.group === prefs.group));
    b.tabIndex = b.dataset.group === prefs.group ? 0 : -1;
  }
  // The pie already shows minutes and percent, so the clock / % toggle rests.
  for (const b of el.unitBtns) {
    b.setAttribute('aria-pressed', String(b.dataset.unit === prefs.unit));
    b.disabled = prefs.shape === 'pie';
  }
}

async function render() {
  renderControls();
  hideTip();
  const token = ++renderToken;
  const p = period();
  el.period.textContent = p.label([]);

  let logs;
  try {
    el.sync.textContent = 'Loading…';
    el.sync.classList.remove('is-error');
    logs = await getLogs(p.from, p.to);
  } catch (err) {
    if (token !== renderToken) return;
    el.sync.textContent = err.message;
    el.sync.classList.add('is-error');
    el.chart.replaceChildren(Object.assign(document.createElement('div'), { className: 'chart__msg', textContent: err.message }));
    el.legend.replaceChildren();
    el.table.replaceChildren();
    return;
  }
  if (token !== renderToken) return;           // a newer click won

  el.period.textContent = p.label(logs);
  el.sync.textContent = `${logs.length} ${logs.length === 1 ? 'entry' : 'entries'}`;

  if (prefs.shape === 'pie') renderPie(logs);
  else if (prefs.view === 'day') renderDayBars(logs, p);
  else renderUnitBars(logs, p);
}

function bindToggle(buttons, key) {
  for (const b of buttons) {
    b.addEventListener('click', () => {
      if (b.disabled || prefs[key] === b.dataset[key]) return;
      prefs[key] = b.dataset[key];
      savePrefs();
      render();
    });
  }
}

bindToggle(el.viewBtns, 'view');
bindToggle(el.shapeBtns, 'shape');
bindToggle(el.unitBtns, 'unit');
bindToggle(el.groupBtns, 'group');

// The dots are a radio group: arrow keys move the choice.
for (const b of el.groupBtns) {
  b.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    const list = [...el.groupBtns];
    const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
    const next = list[(list.indexOf(b) + step + list.length) % list.length];
    next.click();
    next.focus();
  });
}

el.sideToggle.addEventListener('click', () => {
  prefs.collapsed = !prefs.collapsed;
  savePrefs();
  render();                                    // the chart's width changed
});

el.prev.addEventListener('click', () => { anchor = period().step(-1); render(); });
el.next.addEventListener('click', () => { anchor = period().step(1); render(); });
el.period.addEventListener('click', () => { anchor = startOfDay(new Date()); render(); });
el.reload.addEventListener('click', () => { cache.clear(); render(); });

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea')) return;
  if (e.key === 'ArrowLeft') el.prev.click();
  if (e.key === 'ArrowRight') el.next.click();
  if (e.key === 'Escape') hideTip();
});

// Redraw on resize (the SVG is laid out to the chart's width).
let resizeTimer;
let lastWidth = 0;
new ResizeObserver(() => {
  const w = el.chart.clientWidth;
  if (Math.abs(w - lastWidth) < 4) return;
  lastWidth = w;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(render, 120);
}).observe(el.chart);

/* Theme: system by default; footer toggle pins one (clicking the active half
   returns to the system). Shared with the work log widget's saved choice. */
function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
  el.themeLight.setAttribute('aria-pressed', String(theme === 'light'));
  el.themeDark.setAttribute('aria-pressed', String(theme === 'dark'));
}

function initTheme() {
  let saved = '';
  try { saved = localStorage.getItem(CONFIG.themeKey) || ''; } catch { /* ignore */ }
  applyTheme(saved || CONFIG.theme);
  for (const [btn, theme] of [[el.themeLight, 'light'], [el.themeDark, 'dark']]) {
    btn.addEventListener('click', () => {
      const current = document.documentElement.dataset.theme || '';
      const next = current === theme ? '' : theme;
      try {
        if (next) localStorage.setItem(CONFIG.themeKey, next);
        else localStorage.removeItem(CONFIG.themeKey);
      } catch { /* ignore */ }
      applyTheme(next);
      render();                                  // series colors differ per theme
    });
  }
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => render());
}

initTheme();
render();
