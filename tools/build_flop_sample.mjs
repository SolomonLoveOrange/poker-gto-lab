// Picks the fixed flop sample used to calibrate the preflop model, and writes src/engine/flop-sample.js.
//   node tools/build_flop_sample.mjs
// There are 1,755 different flops once suits are renamed. A sample is good when it looks like all of them
// together, so flops and weights are chosen to match, over all 22,100 deals:
//   - suits, pairs, the high card, the ranks that appear, and straight-friendly flops;
//   - every hand class's average equity against a random hand, and how spread out that equity is.
// No solver results, EVs or published charts are used here. Same seed, same answer. Takes about 15 seconds.
import { writeFileSync } from 'node:fs';
import { COMBOS, CLASS_OF_COMBO, CLASS_SIZE, cardStr, evalHand } from '../src/engine/poker.js';

const SIZES = [12, 24, 48], TINY = 3, RUNOUTS = 30, RESTARTS = 60;
let seed = 20261223;
const rnd = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 4294967296 * n); };

// ---- the distinct flops and how many deals each stands for ----
const PERMS = [0, 1, 2, 3].flatMap(a => [0, 1, 2, 3].filter(b => b !== a).flatMap(b => [0, 1, 2, 3].filter(c => c !== a && c !== b).map(c => [a, b, c, 6 - a - b - c])));
const seen = new Map();
for (let a = 2; a < 52; a++) for (let b = 1; b < a; b++) for (let c = 0; c < b; c++) {
  let key = -1, best = null;
  for (const p of PERMS) {
    const f = [a, b, c].map(x => (x & ~3) + p[x & 3]).sort((x, y) => y - x), k = f[0] * 2704 + f[1] * 52 + f[2];
    if (k > key) { key = k; best = f; }
  }
  const s = seen.get(key); if (s) s.n++; else seen.set(key, { cards: best, n: 1 });
}
const flops = [...seen.values()], F = flops.length, DEALS = flops.reduce((s, f) => s + f.n, 0);

// ---- features of each flop, in groups that count equally ----
const groups = [];
const group = (name, fn, share = 1) => groups.push({ name, share, rows: flops.map(fn) });
const ranks = f => [...new Set(f.cards.map(c => c >> 2))].sort((a, b) => b - a), suits = f => new Set(f.cards.map(c => c & 3)).size;
const flags = (n, fn) => f => Array.from({ length: n }, (_, k) => (fn(f, k) ? 1 : 0));
const straighty = f => { const r = ranks(f), low = r.map(x => (x === 12 ? -1 : x)).sort((a, b) => b - a); return r.length === 3 && (r[0] - r[2] <= 4 || low[0] - low[2] <= 4); };
group('suits', flags(3, (f, k) => suits(f) === k + 1));
group('pairs', flags(2, (f, k) => ranks(f).length === k + 1));
group('high card', flags(13, (f, k) => ranks(f)[0] === k));
group('ranks', flags(13, (f, k) => ranks(f).includes(k)));
group('straights', flags(1, straighty));
// equity of every class against a random hand, from sampled runouts
const eqRows = flops.map(f => {
  const eq = new Float64Array(1326), cnt = new Float64Array(1326), str = new Float64Array(1326);
  for (let k = 0; k < RUNOUTS; k++) {
    const b = [...f.cards]; while (b.length < 5) { const c = rnd(52); if (!b.includes(c)) b.push(c); }
    const live = []; for (let i = 0; i < 1326; i++) { const [x, y] = COMBOS[i]; if (!b.includes(x) && !b.includes(y)) { str[i] = evalHand([x, y, ...b]); live.push(i); } }
    const sorted = Float64Array.from(live, i => str[i]).sort(), at = new Map();
    for (let i = 0; i < sorted.length;) { let j = i; while (j < sorted.length && sorted[j] === sorted[i]) j++; at.set(sorted[i], (i + j) / 2 / sorted.length); i = j; }
    for (const i of live) { eq[i] += at.get(str[i]); cnt[i]++; }
  }
  const m = new Float64Array(169), q = new Float64Array(169), n = new Float64Array(169);
  for (let i = 0; i < 1326; i++) if (cnt[i]) { const e = eq[i] / cnt[i], c = CLASS_OF_COMBO[i]; m[c] += e; q[c] += e * e; n[c]++; }
  return { m: Array.from(m, (x, c) => (n[c] ? x / n[c] : NaN)), q: Array.from(q, (x, c) => (n[c] ? x / n[c] : NaN)) };
});
group('average equity', (f, i) => eqRows[i].m, 3);
group('equity spread', (f, i) => eqRows[i].q, 3);

// ---- distance of a weighted sample from all flops: w' G w, with G built from standardised features ----
const G = new Float64Array(F * F);
for (const g of groups) {
  const D = g.rows[0].length;
  for (let k = 0; k < D; k++) {
    let mean = 0, n = 0; flops.forEach((f, i) => { const x = g.rows[i][k]; if (Number.isFinite(x)) { mean += f.n * x; n += f.n; } }); mean /= n;
    let v = 0; flops.forEach((f, i) => { const x = g.rows[i][k]; if (Number.isFinite(x)) v += f.n * (x - mean) ** 2; }); v /= n;
    if (!v) continue;
    const isEq = D === 169, z = Float64Array.from(g.rows, r => (Number.isFinite(r[k]) ? r[k] - mean : 0)), c = g.share * (isEq ? CLASS_SIZE[k] / 1326 : 1 / D) / v;
    for (let i = 0; i < F; i++) { if (!z[i]) continue; const zi = z[i] * c, row = i * F; for (let j = 0; j < F; j++) G[row + j] += zi * z[j]; }
  }
}
const dist = (S, w) => { let d = 0; S.forEach((a, i) => S.forEach((b, j) => { d += w[i] * w[j] * G[a * F + b]; })); return d; };
const pick = () => { let x = rnd(DEALS); for (let i = 0; i < F; i++) { x -= flops[i].n; if (x < 0) return i; } return F - 1; };

// Weights for a sample: non-negative, adding up to 1, none far from an equal share
function weigh(S) {
  const N = S.length, lo = 0.4 / N, hi = 2.2 / N; let w = S.map(() => 1 / N);
  const fit = v => { let a = -1, b = 1; for (let k = 0; k < 60; k++) { const m = (a + b) / 2, s = v.reduce((t, x) => t + Math.min(hi, Math.max(lo, x + m)), 0); if (s > 1) b = m; else a = m; } return v.map(x => Math.min(hi, Math.max(lo, x + a))); };
  const step = 0.4 / Math.max(...S.map(a => S.reduce((s, b) => s + Math.abs(G[a * F + b]), 0)));
  for (let k = 0; k < 3000; k++) w = fit(w.map((x, i) => x - step * S.reduce((s, b, j) => s + G[S[i] * F + b] * w[j], 0)));
  return w;
}
// Best swaps from a random start, keeping the first `keep` flops
function search(start, keep) {
  let S = [...start], best = Infinity;
  const equal = T => dist(T, T.map(() => 1 / T.length));
  for (let improved = true; improved;) {
    improved = false; best = equal(S);
    for (let p = keep; p < S.length; p++) {
      const rest = S.filter((_, i) => i !== p), base = rest.reduce((s, a) => s + rest.reduce((t, b) => t + G[a * F + b], 0), 0); let top = S[p], score = best * S.length ** 2;
      for (let f = 0; f < F; f++) { if (rest.includes(f)) continue; let c = base + G[f * F + f]; for (const a of rest) c += 2 * G[f * F + a]; if (c < score - 1e-12) { score = c; top = f; } }
      if (top !== S[p]) { S[p] = top; best = score / S.length ** 2; improved = true; }
    }
  }
  return { S, best };
}
function grow(base, N) {
  let win = null;
  for (let r = 0; r < Math.max(6, Math.round(RESTARTS * 12 / N)); r++) {
    const S = [...base]; while (S.length < N) { const f = pick(); if (!S.includes(f)) S.push(f); }
    const s = search(S, base.length); if (!win || s.best < win.best) win = s;
  }
  return win.S;
}
let order = [];
for (const N of SIZES) {
  order = grow(order, N);
  if (N === SIZES[0]) { // the first few flops double as a quick test sample
    let top = null; for (let a = 0; a < N; a++) for (let b = a + 1; b < N; b++) for (let c = b + 1; c < N; c++) { const S = [a, b, c].map(i => order[i]), d = dist(S, [1, 1, 1].map(x => x / 3)); if (!top || d < top.d) top = { S, d }; }
    order = [...top.S, ...order.filter(f => !top.S.includes(f))];
  }
}
const name = i => flops[i].cards.map(cardStr).join('');
const weights = Object.fromEntries([TINY, ...SIZES].map(N => [N, weigh(order.slice(0, N)).map(x => +x.toFixed(4))]));

// ---- report ----
const avg = (S, w, fn) => S.reduce((s, f, i) => s + w[i] * fn(f), 0), all = [...flops.keys()], allW = flops.map(f => f.n / DEALS), pc = x => (100 * x).toFixed(1).padStart(5) + '%';
const eqErr = (S, w) => { let s = 0; for (let c = 0; c < 169; c++) { const ok = S.map((f, i) => [f, w[i]]).filter(([f]) => Number.isFinite(eqRows[f].m[c])), W = ok.reduce((t, x) => t + x[1], 0); s += CLASS_SIZE[c] / 1326 * Math.abs(ok.reduce((t, [f, x]) => t + x * eqRows[f].m[c], 0) / W - avg(all, allW, f => (Number.isFinite(eqRows[f].m[c]) ? eqRows[f].m[c] : 0)) / avg(all, allW, f => (Number.isFinite(eqRows[f].m[c]) ? 1 : 0))); } return s; };
const line = (label, S, w) => console.log(label.padEnd(22), 'distance', dist(S, w).toFixed(4).padStart(7), '| equity error', pc(eqErr(S, w)), '| rainbow', pc(avg(S, w, f => +(suits(flops[f]) === 3))), 'one suit', pc(avg(S, w, f => +(suits(flops[f]) === 1))), 'paired', pc(avg(S, w, f => +(ranks(flops[f]).length === 2))), 'ace high', pc(avg(S, w, f => +(ranks(flops[f])[0] === 12))));
line('all 1,755 flops', all, allW);
for (const N of [TINY, ...SIZES]) {
  line(`${N} chosen flops`, order.slice(0, N), weights[N]);
  let d = 0, e = 0; for (let r = 0; r < 40; r++) { const S = Array.from({ length: N }, pick), w = S.map(() => 1 / N); d += dist(S, w) / 40; e += eqErr(S, w) / 40; }
  console.log(`  ${N} random flops`.padEnd(22), 'distance', d.toFixed(4).padStart(7), '| equity error', pc(e), '(average of 40 draws)');
}
const rows = a => { const out = []; for (let i = 0; i < a.length; i += 12) out.push('  ' + a.slice(i, i + 12).join(', ') + ','); return out.join('\n'); };
writeFileSync(new URL('../src/engine/flop-sample.js', import.meta.url), `// Generated by tools/build_flop_sample.mjs. Do not edit by hand.
// A fixed set of flops that together look like all 1,755 different flops (suits, pairs, high cards, ranks,
// straights and every hand's equity). Each size starts with the smaller ones, so finished flops can be reused.
const ORDER = [
${rows(order.map(i => `'${name(i)}'`))}
];
// How much each flop counts, for each sample size (adds up to 1)
const WEIGHTS = {
${[TINY, ...SIZES].map(N => `  ${N}: [\n${rows(weights[N]).replace(/^/gm, '  ')}\n  ],`).join('\n')}
};
export const FLOP_COUNTS = [${SIZES.join(', ')}];   // offered on the page; ${TINY} is for quick tests only
export function flopSample(n) {
  const w = WEIGHTS[n];
  if (!w) throw new Error(\`No flop sample of size \${n}\`);
  const total = w.reduce((a, b) => a + b, 0);
  return w.map((x, i) => ({ flop: ORDER[i], weight: x / total }));
}
`);
