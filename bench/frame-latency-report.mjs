// bench/frame-latency.mjs's report: each run's stages from a view change (drawn; in Chrome also swapped and on screen),
// pooled per case and platform as best / mean / p99 / worst, written as summary.txt and a self-contained report.html
// that shows every case's screenshots and per-frame latency side by side.
// usage: node bench/frame-latency-report.mjs <results dir>
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const STAGES = [['drawn', 'Changed to drawn'], ['swapped', 'Changed to swapped'], ['shown', 'Changed to on screen']];
const quantile = (a, k) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(k * s.length))]; };
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

/**
 * Per view change, microseconds to the end of the first draw after it, and in Chrome to that draw's frame's swap and
 * presentation; with a low-latency canvas (its own presents), to the first present after the draw.
 */
export function stagesOf({ changes, draws, frames, presents = [] }) {
  const sorted = [...frames].sort((a, b) => a[1] - b[1]), out = { drawn: [], swapped: [], shown: [] };
  let d = 0, f = 0;
  for (const change of changes) {
    while (d < draws.length && draws[d][0] < change) d++;
    if (d >= draws.length) break;
    const end = draws[d][1];
    out.drawn.push(end - change);
    if (presents.length) {
      const present = presents.find((t) => t >= end);
      if (present) out.swapped.push(present - change);
      continue;
    }
    while (f < sorted.length && sorted[f][1] < end) f++;
    const frame = sorted.slice(f, f + 4).find((x) => x[0] <= end) ?? sorted[f];
    if (!frame) continue;
    out.swapped.push(frame[2] - change);
    out.shown.push(frame[3] - change);
  }
  return out;
}

const summarize = (values) => values.length && { best: Math.min(...values), mean: mean(values), p99: quantile(values, 0.99), worst: Math.max(...values) };

function collect(dir) {
  const platforms = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(platformOrder);
  const cases = new Map();
  for (const platform of platforms) for (const file of readdirSync(join(dir, platform)).filter((f) => /-\d+\.json$/.test(f))) {
    const name = file.replace(/-\d+\.json$/, ''), data = JSON.parse(readFileSync(join(dir, platform, file), 'utf8'));
    const entry = cases.get(name) ?? cases.set(name, new Map()).get(name);
    const runs = entry.get(platform) ?? entry.set(platform, { renderer: data.renderer, size: data.size, runs: [] }).get(platform);
    const stages = stagesOf(data), seconds = (data.draws.at(-1)?.[0] - data.draws[0]?.[0]) / 1e6;
    runs.runs.push({ stages, fps: data.draws.length / seconds, selfTime: data.selfTime });
  }
  for (const entry of cases.values()) for (const p of entry.values()) {
    p.summary = Object.fromEntries(STAGES.map(([k]) => [k, summarize(p.runs.flatMap((r) => r.stages[k]))]));
    p.runMeans = Object.fromEntries(STAGES.map(([k]) => [k, p.runs.map((r) => r.stages[k].length ? mean(r.stages[k]) : null)]));
    p.fps = mean(p.runs.map((r) => r.fps));
    p.selfTime = profiled(p.runs.map((r) => r.selfTime).filter(Boolean));
  }
  const loads = platforms.filter((p) => existsSync(join(dir, p, 'loads.json'))).map((p) => ({ platform: p, loads: JSON.parse(readFileSync(join(dir, p, 'loads.json'), 'utf8')) }));
  return { platforms, cases, loads };
}

// Blender first, then Chrome by GPU and backend, the cache case last: the order colors are assigned in.
function platformOrder(a, b) {
  const rank = (p) => ['blender', 'chrome', 'cold', 'reloaded'].findIndex((x) => p.startsWith(x));
  return rank(a) - rank(b) || a.localeCompare(b);
}

const ms = (us) => (us / 1000).toFixed(1);
const label = (platform) => platform.replace(/^chrome-/, 'Chrome ').replace(/^blender-/, 'Blender ').replace(/^cold-/, 'Chrome cold start ').replace(/^reloaded-/, 'Chrome reloaded ')
  .replace('low-power', 'low-power GPU').replace('high-performance', 'high-performance GPU').replace(/-compositor$/, ', through the compositor').replace(/-webgl2/, ', WebGL 2').replace(/-webgpu/, ', WebGPU');

// The runs' CPU self time (bench/frame-latency.mjs --profile), each file's and function's share averaged over them.
function profiled(profiles) {
  if (!profiles.length) return null;
  const average = (kind) => {
    const shares = new Map();
    for (const p of profiles) for (const [key, share] of p[kind]) shares.set(key, (shares.get(key) ?? 0) + share / profiles.length);
    return [...shares].sort((a, b) => b[1] - a[1]).slice(0, 10);
  };
  return { files: average('files'), functions: average('functions') };
}
const percent = (share) => `${(share * 100).toFixed(1)}%`;

function text({ cases, loads }) {
  const lines = ['Frame timeliness from a view change, ms: best / mean / p99 / worst (Blender: to drawn only)', ''];
  for (const [name, entry] of cases) {
    lines.push(name);
    for (const [platform, p] of entry) for (const [key, title] of STAGES) {
      const s = p.summary[key];
      if (s) lines.push(`  ${label(platform).padEnd(44)} ${title.padEnd(22)} ${[s.best, s.mean, s.p99, s.worst].map(ms).map((v) => v.padStart(6)).join(' ')}   runs ${p.runMeans[key].map((v) => ms(v)).join(' ')}${key === 'drawn' ? `   ${p.fps.toFixed(0)} fps` : ''}`);
    }
    for (const [platform, p] of entry) if (p.selfTime) {
      lines.push(`  ${label(platform)} CPU self time by file: ${p.selfTime.files.slice(0, 6).map(([k, v]) => `${k} ${percent(v)}`).join(', ')}`);
      for (const [k, v] of p.selfTime.functions.slice(0, 8)) lines.push(`    ${percent(v).padStart(6)} ${k}`);
    }
  }
  for (const { platform, loads: l } of loads) lines.push('', `${label(platform)} load to first frame, ms: cold ${l.map((x) => x.cold).join(' ')}, warm ${l.map((x) => x.warm).join(' ')}`);
  return lines.join('\n');
}

/** Writes summary.txt and report.html into `dir`; gives the summary. @param {string} dir */
export function report(dir) {
  const data = collect(dir), summary = text(data);
  writeFileSync(join(dir, 'summary.txt'), summary);
  const series = (p) => [...data.cases.values()].flatMap((e) => [...e.keys()]).filter((x, i, a) => a.indexOf(x) === i);
  const order = series().sort(platformOrder);
  const payload = {
    order, labels: Object.fromEntries(order.map((p) => [p, label(p)])),
    cases: [...data.cases].map(([name, entry]) => ({ name, platforms: [...entry].map(([platform, p]) => ({
      platform, renderer: p.renderer, size: p.size, fps: p.fps, selfTime: p.selfTime, summary: p.summary, runMeans: p.runMeans,
      shot: existsSync(join(dir, platform, `${name}.png`)) ? `${platform}/${name}.png` : null,
      first: Object.fromEntries(STAGES.map(([k]) => [k, p.runs[0].stages[k].map((v) => Math.round(v / 10) / 100)])),
    })) })),
    loads: data.loads, stages: STAGES,
  };
  writeFileSync(join(dir, 'report.html'), page(payload));
  return summary;
}

const page = (payload) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Frame Latency Report</title><style>
:root{--surface:#fff;--panel:#f6f6f6;--text:#1a1a1a;--muted:#5e5e5e;--grid:#e2e2e2;--s1:#257de0;--s2:#f47230;--s3:#00b894;--s4:#f2a600;--s5:#ee7fac;--s6:#008a17;--s7:#6a4ce2;--s8:#ec4647;color-scheme:light}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--surface:#191919;--panel:#222;--text:#efefef;--muted:#9c9c9c;--grid:#333;--s1:#338ced;--s2:#e76624;--s3:#00a888;--s4:#d28e05;--s5:#e24d8b;--s6:#0aac23;--s7:#9887ef;--s8:#eb6263;color-scheme:dark}}
body{margin:0;background:var(--surface);color:var(--text);font:14px/1.45 system-ui,sans-serif}main{max-width:1200px;margin:auto;padding:16px}
h1{font-size:22px;margin:8px 0}h2{font-size:17px;margin:28px 0 8px}p{color:var(--muted);margin:4px 0 12px}
.legend{display:flex;flex-wrap:wrap;gap:6px 16px;margin:8px 0}.key{display:flex;align-items:center;gap:6px}.sw{width:12px;height:12px;border-radius:3px}
.shots{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px}.shots figure{margin:0;background:var(--panel);border-radius:6px;padding:6px}
.shots img{width:100%;border-radius:4px;display:block}.shots figcaption{font-size:12px;color:var(--muted);margin-top:4px}
svg{display:block;width:100%;height:auto;overflow:visible}svg text{fill:var(--muted);font-size:11px}.tip{position:fixed;pointer-events:none;background:var(--panel);border:1px solid var(--grid);border-radius:6px;padding:6px 8px;font-size:12px;display:none;z-index:2}
table{border-collapse:collapse;font-size:12px;width:100%}td,th{padding:3px 6px;border-bottom:1px solid var(--grid);text-align:right}td:first-child,th:first-child,td:nth-child(2),th:nth-child(2){text-align:left}
details{margin:12px 0}.wrap{overflow-x:auto}
</style></head><body><main>
<h1>Frame latency: Bylonder in Chrome and Blender</h1>
<p>Each run turns the 3D View every 4 ms from inside the app, 600 times. Every change is timed to the end of the first frame drawn after it, and in Chrome also to that frame's swap and presentation, from Chrome's trace. Blender can be timed only to drawn without administrator rights. Lower is better.</p>
<div id="legend" class="legend"></div><div id="cases"></div><div id="cache"></div>
<details><summary>Table</summary><div class="wrap" id="table"></div></details>
</main><div class="tip" id="tip"></div>
<script>
const D = ${JSON.stringify(payload)};
const step = (max) => [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find((s) => max / s <= 6);
const color = (p) => 'var(--s' + (D.order.indexOf(p) % 8 + 1) + ')', ms = (v) => (v / 1000).toFixed(1);
const el = (tag, attrs = {}, html = '') => Object.assign(document.createElement(tag), attrs, html ? { innerHTML: html } : {});
const tip = document.getElementById('tip');
const show = (e, html) => { tip.innerHTML = html; tip.style.display = 'block'; tip.style.left = Math.min(e.clientX + 12, innerWidth - 240) + 'px'; tip.style.top = e.clientY + 12 + 'px'; };
const hide = () => { tip.style.display = 'none'; };
document.getElementById('legend').append(...D.order.map((p) => el('span', { className: 'key' }, '<span class="sw" style="background:' + color(p) + '"></span>' + D.labels[p])));

// Best to worst as a thin line, p99 as a tick, the mean as a dot, one row per platform and stage.
function ranges(c) {
  const rows = c.platforms.flatMap((p) => D.stages.filter(([k]) => p.summary[k]).map(([k, t]) => ({ p, k, t, s: p.summary[k] })));
  const max = Math.max(...rows.map((r) => r.s.worst)) / 1000, W = 760, L = 300, H = rows.length * 22 + 26, x = (v) => L + (v / 1000 / max) * (W - L - 20);
  let svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Latency ranges for ' + c.name + '">';
  for (let t = 0; t <= max; t += step(max)) svg += '<line x1="' + x(t * 1000) + '" x2="' + x(t * 1000) + '" y1="0" y2="' + (H - 20) + '" stroke="var(--grid)"/><text x="' + x(t * 1000) + '" y="' + (H - 6) + '" text-anchor="middle">' + t + ' ms</text>';
  rows.forEach((r, i) => {
    const y = i * 22 + 11, s = r.s;
    svg += '<g data-i="' + i + '"><rect x="0" y="' + (y - 11) + '" width="' + W + '" height="22" fill="transparent"/><text x="0" y="' + (y + 4) + '">' + D.labels[r.p.platform] + ' · ' + r.t.replace('Changed to ', '') + '</text>'
      + '<line x1="' + x(s.best) + '" x2="' + x(s.worst) + '" y1="' + y + '" y2="' + y + '" stroke="' + color(r.p.platform) + '" stroke-width="2" stroke-linecap="round"/>'
      + '<line x1="' + x(s.p99) + '" x2="' + x(s.p99) + '" y1="' + (y - 6) + '" y2="' + (y + 6) + '" stroke="' + color(r.p.platform) + '" stroke-width="2"/>'
      + '<circle cx="' + x(s.mean) + '" cy="' + y + '" r="5" fill="' + color(r.p.platform) + '" stroke="var(--surface)" stroke-width="2"/></g>';
  });
  const box = el('div', {}, svg + '</svg>');
  box.querySelectorAll('g[data-i]').forEach((g) => { const r = rows[+g.dataset.i]; g.onmousemove = (e) => show(e, '<b>' + D.labels[r.p.platform] + '</b><br>' + r.t + '<br>best ' + ms(r.s.best) + ' · mean ' + ms(r.s.mean) + ' · p99 ' + ms(r.s.p99) + ' · worst ' + ms(r.s.worst) + ' ms<br>run means ' + r.p.runMeans[r.k].map((v) => ms(v)).join(', ') + ' ms<br>' + r.p.renderer); g.onmouseleave = hide; });
  return box;
}

// Each change of the first run, its latency to drawn (and to on screen, dashed, where measured), with a crosshair.
function frames(c) {
  const lines = c.platforms.flatMap((p) => [['drawn', ''], ['shown', '4 3']].filter(([k]) => p.first[k].length).map(([k, dash]) => ({ p, k, dash, v: p.first[k] })));
  const n = Math.max(...lines.map((l) => l.v.length)), max = Math.min(Math.max(...lines.flatMap((l) => l.v)), 4 * Math.max(...lines.map((l) => l.v.slice().sort((a, b) => a - b)[Math.floor(l.v.length * 0.95)])));
  const W = 760, H = 220, x = (i) => 40 + (i / (n - 1)) * (W - 50), y = (v) => H - 24 - (Math.min(v, max) / max) * (H - 34);
  let svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Per-frame latency for ' + c.name + '">';
  for (let t = 0; t <= max; t += step(max)) svg += '<line x1="40" x2="' + W + '" y1="' + y(t) + '" y2="' + y(t) + '" stroke="var(--grid)"/><text x="34" y="' + (y(t) + 4) + '" text-anchor="end">' + t + '</text>';
  svg += '<text x="' + W / 2 + '" y="' + (H - 4) + '" text-anchor="middle">view change (first run), ms on the left; solid to drawn, dashed to on screen</text>';
  for (const l of lines) svg += '<polyline fill="none" stroke="' + color(l.p.platform) + '" stroke-width="1.5" stroke-dasharray="' + l.dash + '" points="' + l.v.map((v, i) => x(i).toFixed(1) + ',' + y(v).toFixed(1)).join(' ') + '"/>';
  svg += '<line class="cross" y1="10" y2="' + (H - 24) + '" stroke="var(--muted)" visibility="hidden"/></svg>';
  const box = el('div', {}, svg), s = box.querySelector('svg'), cross = s.querySelector('.cross');
  s.onmousemove = (e) => {
    const r = s.getBoundingClientRect(), i = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) * W / r.width - 40) / (W - 50) * (n - 1))));
    cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');
    show(e, '<b>change ' + (i + 1) + '</b><br>' + lines.filter((l) => l.v[i] != null).map((l) => '<span style="color:' + color(l.p.platform) + '">■</span> ' + D.labels[l.p.platform] + (l.k === 'shown' ? ' on screen ' : ' drawn ') + l.v[i].toFixed(1) + ' ms').join('<br>'));
  };
  s.onmouseleave = () => { cross.setAttribute('visibility', 'hidden'); hide(); };
  return box;
}

for (const c of D.cases) {
  const section = el('section');
  section.append(el('h2', { textContent: c.name.replace(/-/g, ' · ') }), ranges(c), frames(c));
  const shots = el('div', { className: 'shots' });
  for (const p of c.platforms) if (p.shot) shots.append(el('figure', {}, '<img loading="lazy" src="' + p.shot + '" alt="' + D.labels[p.platform] + ', ' + c.name + '"><figcaption>' + D.labels[p.platform] + ' · ' + p.fps.toFixed(0) + ' fps' + (p.size ? ' · ' + p.size.join(' x ') + ' px' : '') + '</figcaption>'));
  section.append(shots);
  for (const p of c.platforms) if (p.selfTime) {
    const rows = (list) => list.map(([k, v]) => '<tr><td>' + k.replace(/</g, '&lt;') + '</td><td>' + (v * 100).toFixed(1) + '%</td></tr>').join('');
    section.append(el('details', {}, '<summary>' + D.labels[p.platform] + ': CPU self time</summary><div class="wrap"><table><tr><th>File</th><th>share</th></tr>' + rows(p.selfTime.files)
      + '</table><table><tr><th>Function</th><th>share</th></tr>' + rows(p.selfTime.functions) + '</table></div>'));
  }
  document.getElementById('cases').append(section);
}
if (D.loads.length) {
  const box = document.getElementById('cache');
  box.append(el('h2', { textContent: 'Chrome cold start and reload' }), el('p', { textContent: 'Cold: a fresh profile, measured as soon as the 3D View draws. Warm: the settled scene reloaded in the same profile. Load is from navigation to the first frame.' }));
  for (const { platform, loads } of D.loads) box.append(el('p', { innerHTML: D.labels[platform] + ': load cold ' + loads.map((l) => l.cold).join(', ') + ' ms; warm ' + loads.map((l) => l.warm).join(', ') + ' ms' }));
}
let rows = '<table><tr><th>Case</th><th>Platform</th><th>Stage</th><th>best</th><th>mean</th><th>p99</th><th>worst</th><th>fps</th></tr>';
for (const c of D.cases) for (const p of c.platforms) for (const [k, t] of D.stages) if (p.summary[k]) rows += '<tr><td>' + c.name + '</td><td>' + D.labels[p.platform] + '</td><td>' + t + '</td><td>' + ms(p.summary[k].best) + '</td><td>' + ms(p.summary[k].mean) + '</td><td>' + ms(p.summary[k].p99) + '</td><td>' + ms(p.summary[k].worst) + '</td><td>' + p.fps.toFixed(0) + '</td></tr>';
document.getElementById('table').innerHTML = rows + '</table>';
</script></body></html>`;

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(report(process.argv[2]));
