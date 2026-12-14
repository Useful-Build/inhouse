# Starter page

Copy this into `outputs/<name>.html`, then fill `DATA` from your working and change the cards. The helpers draw SVG with the page's colour tokens, so charts follow light and dark on their own. Keep what you use, delete what you don't.

```html
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Weekly sales</title>
<style>
  :root {
    --page: #F6F7F9; --card: #FFFFFF; --text: #1F2328; --muted: #5B6470; --grid: #E5E7EB;
    --s1: #3B5BDB; --s2: #E8590C; --s3: #0C8599; --s4: #C2255C; --s5: #7048E8; --s6: #5C940D;
    --up: #2B8A3E; --down: #C92A2A;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --page: #15181D; --card: #1D2127; --text: #E6E8EB; --muted: #9AA3AE; --grid: #2C313A;
      --s1: #748FFC; --s2: #FF922B; --s3: #3BC9DB; --s4: #F06595; --s5: #9775FA; --s6: #94D82D;
      --up: #51CF66; --down: #FF6B6B;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--page); color: var(--text); font: 14px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
  main { max-width: 1200px; margin: 0 auto; padding: 32px 24px 48px; }
  h1 { font-size: 28px; line-height: 1.2; margin: 0 0 4px; font-weight: 650; }
  .source { color: var(--muted); font-size: 12px; margin: 0 0 24px; }
  .grid { display: grid; gap: 24px; grid-template-columns: repeat(12, 1fr); }
  .card { grid-column: span 12; background: var(--card); border: 1px solid var(--grid); border-radius: 12px; padding: 20px 24px; min-width: 0; }
  .card h2 { font-size: 16px; font-weight: 600; margin: 0; }
  .card .sub { color: var(--muted); font-size: 12px; margin: 2px 0 12px; }
  .kpis { grid-column: span 12; display: grid; gap: 24px; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); }
  .kpis .card { grid-column: auto; }
  .kpi .label { color: var(--muted); font-size: 13px; }
  .kpi .value { font-size: 32px; font-weight: 650; line-height: 1.2; margin: 4px 0; }
  .delta.up { color: var(--up); } .delta.down { color: var(--down); } .delta { font-size: 13px; }
  .num, .value, td.n { font-variant-numeric: tabular-nums; }
  table { width: 100%; border-collapse: collapse; }
  th { color: var(--muted); font-size: 12px; font-weight: 500; text-align: left; padding: 8px 8px 8px 0; border-bottom: 1px solid var(--grid); }
  td { padding: 8px 8px 8px 0; border-bottom: 1px solid var(--grid); }
  th.n, td.n { text-align: right; }
  svg text { fill: var(--muted); font-size: 12px; }
  @media (min-width: 900px) { .span-8 { grid-column: span 8; } .span-6 { grid-column: span 6; } .span-4 { grid-column: span 4; } }
</style>
</head>
<body>
<main>
  <h1>Weekly sales</h1>
  <p class="source">Shopify orders, Nov 3 to Nov 30 2026, taken Dec 1 at 08:00.</p>
  <div class="grid">
    <section class="kpis" id="kpis"></section>
    <section class="card span-8"><h2>Revenue grew every week in November</h2><p class="sub">Revenue per week, EUR</p><div id="trend"></div></section>
    <section class="card span-4"><h2>Email brings the most orders</h2><p class="sub">Orders by channel, November</p><div id="channels"></div></section>
    <section class="card"><h2>Top products</h2><p class="sub">November, by revenue</p><table id="top"></table></section>
  </div>
</main>
<script>
const DATA = {
  kpis: [
    { label: 'Revenue', value: 48210, prev: 43050, vs: 'October', money: true },
    { label: 'Orders', value: 912, prev: 868, vs: 'October' },
    { label: 'Refunds', value: 31, prev: 24, vs: 'October', badWhenUp: true },
  ],
  weeks: ['Nov 3', 'Nov 10', 'Nov 17', 'Nov 24'],
  revenue: [10400, 11650, 12380, 13780],
  channels: [['Email', 342], ['Organic search', 251], ['Paid social', 188], ['Direct', 131]],
  top: [['Linen shirt', 84, 6720], ['Canvas tote', 152, 4560]],
};

const NS = 'http://www.w3.org/2000/svg'; // the SVG namespace name, not a load
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const fmt = (n, money) => (money ? '€' : '') + (Math.abs(n) >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : Math.abs(n) >= 1e4 ? (n / 1e3).toFixed(1) + 'k' : n.toLocaleString('en'));
const el = (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent && parent.appendChild(e); return e; };
const text = (parent, x, y, s, anchor = 'start') => { const t = el('text', { x, y, 'text-anchor': anchor }, parent); t.textContent = s; return t; };
const niceMax = v => { const p = Math.pow(10, Math.floor(Math.log10(v || 1))); return [1, 2, 2.5, 5, 10].map(m => m * p).find(m => m >= v); };

function kpis(root, items) {
  for (const k of items) {
    const ch = (k.value - k.prev) / k.prev, good = k.badWhenUp ? ch <= 0 : ch >= 0;
    const card = document.createElement('div'); card.className = 'card kpi';
    card.innerHTML = '<div class="label"></div><div class="value"></div><div class="delta"></div>';
    card.children[0].textContent = k.label;
    card.children[1].textContent = fmt(k.value, k.money);
    card.children[2].textContent = (ch >= 0 ? '▲ ' : '▼ ') + Math.abs(ch * 100).toFixed(1) + '% vs ' + k.vs;
    card.children[2].classList.add(good ? 'up' : 'down');
    root.appendChild(card);
  }
}

// A line (or columns) over time. series: [{ name, values, color }] with color a token such as '--s1'.
function lineChart(root, labels, series, { height = 260, columns = false, money = false } = {}) {
  const w = root.clientWidth || 600, pad = { l: 48, r: series.length > 1 ? 96 : 16, t: 8, b: 28 };
  const svg = el('svg', { width: '100%', height, viewBox: `0 0 ${w} ${height}`, role: 'img' }, root);
  const max = niceMax(Math.max(...series.flatMap(s => s.values))), iw = w - pad.l - pad.r, ih = height - pad.t - pad.b;
  const x = i => pad.l + (columns ? (i + 0.5) * iw / labels.length : labels.length > 1 ? i * iw / (labels.length - 1) : iw / 2);
  const y = v => pad.t + ih - v / max * ih;
  for (let i = 0; i <= 4; i++) {
    const v = max * i / 4;
    el('line', { x1: pad.l, x2: w - pad.r, y1: y(v), y2: y(v), stroke: css('--grid') }, svg);
    text(svg, pad.l - 8, y(v) + 4, fmt(v, money), 'end');
  }
  labels.forEach((l, i) => text(svg, x(i), height - 8, l, 'middle'));
  for (const s of series) {
    const c = css(s.color || '--s1');
    if (columns) {
      const bw = iw / labels.length * 0.6;
      s.values.forEach((v, i) => el('rect', { x: x(i) - bw / 2, y: y(v), width: bw, height: y(0) - y(v), fill: c, rx: 2 }, svg));
    } else {
      el('polyline', { points: s.values.map((v, i) => `${x(i)},${y(v)}`).join(' '), fill: 'none', stroke: c, 'stroke-width': 2.5, 'stroke-linejoin': 'round' }, svg);
      if (series.length > 1) text(svg, x(s.values.length - 1) + 8, y(s.values.at(-1)) + 4, s.name).style.fill = c;
    }
  }
}

// Horizontal bars, sorted largest first, each value at the end of its bar. Pass highlight to colour one bar only.
function barChart(root, rows, { highlight = null, money = false } = {}) {
  rows = [...rows].sort((a, b) => b[1] - a[1]);
  const w = root.clientWidth || 400, bh = 22, gap = 12, labelW = Math.min(140, w * 0.35), h = rows.length * (bh + gap);
  const svg = el('svg', { width: '100%', height: h, viewBox: `0 0 ${w} ${h}`, role: 'img' }, root);
  const max = Math.max(...rows.map(r => r[1])), iw = w - labelW - 56;
  rows.forEach(([name, v], i) => {
    const y0 = i * (bh + gap);
    text(svg, 0, y0 + bh / 2 + 4, name);
    el('rect', { x: labelW, y: y0, width: Math.max(1, v / max * iw), height: bh, rx: 3, fill: css(highlight === null || highlight === name ? '--s1' : '--grid') }, svg);
    text(svg, labelW + v / max * iw + 6, y0 + bh / 2 + 4, fmt(v, money));
  });
}

function table(root, head, rows, numeric) {
  const tr = document.createElement('tr');
  head.forEach((h, i) => { const th = document.createElement('th'); th.textContent = h; if (numeric[i]) th.className = 'n'; tr.appendChild(th); });
  root.appendChild(tr);
  for (const r of rows) {
    const row = document.createElement('tr');
    r.forEach((c, i) => { const td = document.createElement('td'); td.textContent = typeof c === 'number' ? c.toLocaleString('en') : c; if (numeric[i]) td.className = 'n'; row.appendChild(td); });
    root.appendChild(row);
  }
}

function draw() {
  for (const id of ['kpis', 'trend', 'channels', 'top']) document.getElementById(id).replaceChildren();
  kpis(document.getElementById('kpis'), DATA.kpis);
  lineChart(document.getElementById('trend'), DATA.weeks, [{ name: 'Revenue', values: DATA.revenue }], { columns: true, money: true });
  barChart(document.getElementById('channels'), DATA.channels);
  table(document.getElementById('top'), ['Product', 'Units', 'Revenue (EUR)'], DATA.top, [false, true, true]);
}
draw();
// Redraw when the size or the light/dark setting changes, so the SVG colours and widths follow.
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', draw);
addEventListener('resize', () => { clearTimeout(draw.t); draw.t = setTimeout(draw, 150); });
</script>
</body>
</html>
```

## Notes

- `lineChart(root, labels, [{ name, values, color: '--s2' }, ...])` draws lines; `{ columns: true }` draws columns for one series. Give each series a token, and the same token to the same thing on every chart.
- `barChart(root, rows, { highlight: 'Email' })` colours only that bar and draws the others in the grid colour.
- A sparkline is `lineChart` with `height: 48` inside a tile; drop its grid and labels by deleting those two loops in a copy.
- Write the numbers into `DATA` from your working; never type them twice.
