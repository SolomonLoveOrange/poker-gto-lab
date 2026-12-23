// The six-handed preflop table: its rules, the solver that prepares its ranges, and the data file the page loads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { CLASS_SIZE, classIdByName, classWeights, parseRange } from '../src/engine/poker.js';
import { PreflopSolver, defaultSizes } from '../src/engine/preflop.js';
import { MAX_WAY, SEATS, STACK, buildTable, chance, decodeTable, encodeTable, rangesAt } from '../src/engine/table.js';
import { DEFAULT_RFI } from '../src/open-charts.js';
import { TableSolver } from '../tools/table-solver.mjs';
import { loadEquityTable } from './helpers.js';

loadEquityTable();
const N = 169, tree = buildTable();
const walk = (n, ...labels) => labels.reduce((x, l) => { const a = x.actions.findIndex(q => q.label.startsWith(l)); assert.ok(a >= 0, `${SEATS[x.player]} can ${l}`); return x.children[a]; }, n);
const share = (w, f = () => 1) => { let s = 0, t = 0; w.forEach((x, h) => { s += x * CLASS_SIZE[h] * f(h); t += x * CLASS_SIZE[h]; }); return s / t; };

test('the table follows the rules of poker', () => {
  for (const e of tree.ends) {
    assert.ok(e.c.every(c => c <= STACK) && Math.abs(e.pot - e.c.reduce((a, b) => a + b, 0)) < 1e-9);
    if (e.type !== 'win') assert.equal(new Set(e.alive.map(p => e.c[p])).size, 1, 'everyone still in has paid the same');
    if (e.type === 'flop') assert.ok(e.alive.length <= MAX_WAY);
    if (e.type === 'allin') assert.equal(e.c[e.alive[0]], STACK);
  }
  for (const n of tree.nodes) {
    assert.ok(!n.folded[n.player] && n.actions[0].kind === 'fold' && n.actions.length > 1);
    if (n.bet >= STACK) assert.deepEqual(n.actions.map(a => a.kind), ['fold', 'call'], 'an all-in can always be called');
  }
  const walkover = walk(tree.root, 'Fold', 'Fold', 'Fold', 'Fold', 'Fold');
  assert.deepEqual([walkover.type, walkover.alive, walkover.pot], ['win', [5], 1.5]);
  const flop = walk(tree.root, 'Fold', 'Fold', 'Fold', 'Raise to 2.5', 'Fold', 'Call 1.5');
  assert.deepEqual([flop.type, flop.alive, flop.pot], ['flop', [3, 5], 5.5]);
  const d = defaultSizes('BTN', 100); // the same sizes as the big blind page
  walk(tree.root, 'Fold', 'Fold', 'Fold', `Raise to ${d.open}`, 'Fold', `3-bet to ${d.threeBet}`, `4-bet to ${d.fourBet}`, 'All-in', 'Call');
  const back = walk(tree.root, 'Raise', 'Fold', 'Fold', '3-bet', 'Fold', 'Fold');
  assert.equal(SEATS[back.player], 'UTG', 'a raise gives earlier players another turn');
});

test('ranges survive being saved and loaded', () => {
  const t = buildTable({ first: 3 }), want = new Map();
  t.nodes.forEach((n, i) => { const k = n.actions.length, s = new Float64Array(k * N); for (let h = 0; h < N; h++) { const x = Array.from({ length: k }, (_, a) => ((i * 7 + h * 13 + a * 29) % 17) + 0.1), sum = x.reduce((a, b) => a + b); x.forEach((v, a) => { s[a * N + h] = v / sum; }); } want.set(n, s); });
  const bytes = encodeTable(t, n => want.get(n)), got = decodeTable(buildTable({ first: 3 }), bytes);
  got.nodes.forEach((n, i) => { const s = want.get(t.nodes[i]); for (let h = 0; h < N; h += 11) { let sum = 0; n.actions.forEach((_, a) => { sum += chance(n, a, h); assert.ok(Math.abs(chance(n, a, h) - s[a * N + h]) <= 0.0051); }); assert.ok(Math.abs(sum - 1) < 1e-9); } });
  assert.throws(() => decodeTable(buildTable(), bytes), /does not fit/);
});

test('with only the button and big blind playing, it matches the big blind page', () => {
  const open = classWeights(parseRange(DEFAULT_RFI.BTN)), only = (n, a) => { const s = new Float64Array(n.actions.length * N); s.fill(1, a * N, (a + 1) * N); return s; };
  const lock = n => { if (n.level === 0 && n.player === 3) { const s = new Float64Array(2 * N); open.forEach((w, h) => { s[h] = 1 - w; s[N + h] = w; }); return s; } return n.player === 4 ? only(n, 0) : null; };
  const s = new TableSolver({ first: 3, lock }); s.iterate(400); const c = s.check(), bb = walk(s.t.root, 'Raise', 'Fold');
  const p = new PreflopSolver({ opener: 'BTN', defender: 'BB', stack: 100, ...defaultSizes('BTN', 100), antes: 0, edge: 0.4, openRange: open }), root = p.g.root, k = root.actions.findIndex(a => a.kind === 'allin');
  root.actions.splice(k, 1); root.children.splice(k, 1); p.iterate(800); // the table has no all-in straight over a raise
  const rep = p.report([]), all = new Float64Array(N).fill(1);
  bb.actions.forEach((a, i) => { const x = share(all, h => bb.now[i * N + h]), y = share(all, h => rep.classes[h].strat[i]); assert.equal(a.kind, rep.actions[i].kind); assert.ok(Math.abs(x - y) < 0.01, `${a.label}: ${x} vs ${y}`); });
  assert.ok(Math.abs(c.ev.reduce((a, b) => a + b, 0)) < 0.005, 'what one player wins, another loses');
  assert.ok(Math.max(...c.gain) < 0.02);
});

test('three-player pots share out exactly one pot', () => {
  const three = new Float32Array(N ** 3).fill(1 / 3), s = new TableSolver({ first: 3, edge: 0.4, three }); s.iterate(30); s.forward(true, 0.002); s.threeWay(); s.back('ev');
  const pots = s.t.ends.filter(e => e.type === 'flop' && e.alive.length === 3 && e.eq); assert.ok(pots.length > 0);
  for (const e of pots.slice(0, 5)) {
    let won = 0; for (const p of e.alive) { const r = s.r[e.ver[p]]; let v = 0, w = 0; for (let h = 0; h < N; h++) { let m = r[h] * CLASS_SIZE[h]; for (const q of e.alive) if (q !== p) m *= s.A[e.ver[q]][h]; w += m; if (m) v += m * (e.v[p][h] / (e.v[p][h] === 0 ? 1 : m / (r[h] * CLASS_SIZE[h]))); } won += v / w; }
    const f = SEATS.reduce((x, _, p) => (e.alive.includes(p) ? x : x * s.gone[e.ver[p]]), 1); assert.ok(Math.abs(won / f + e.c[e.alive[0]] * 3 - e.pot) < 1e-6, `${won / f}`);
  }
});

test('the ranges the page loads are complete and make sense', () => {
  const file = readFileSync(new URL('../data/table6.bin', import.meta.url)), t = decodeTable(buildTable(), new Uint8Array(gunzipSync(file))), id = classIdByName;
  assert.ok(file.length < 1.5e6, `${file.length} bytes`);
  for (const n of t.nodes) for (let h = 0; h < N; h++) { let left = 1; for (let a = 0; a < n.actions.length; a++) { const x = chance(n, a, h); assert.ok(x >= 0 && x <= 1); left -= x; } assert.ok(Math.abs(left) < 1e-9); }
  const opens = []; for (let n = t.root, p = 0; p < 5; p++, n = n.children[0]) { opens.push(share(new Float64Array(N).fill(1), h => chance(n, 1, h))); assert.equal(chance(n, 1, id('AA')), 1); if (p < 3) assert.equal(chance(n, 1, id('72o')), 0); }
  assert.ok(opens[0] < opens[1] && opens[1] < opens[2] && opens[2] < opens[3], `later seats open more: ${opens}`);
  // follow every line that comes up at least once in 10,000 hands: aces never fold
  const visit = (n, often) => { if (n.type !== 'node' || often < 1e-4) return; const r = rangesAt(n)[n.player]; if (r[id('AA')] > 0.05) assert.ok(chance(n, 0, id('AA')) < 0.03, 'aces fold'); n.children.forEach((c, a) => visit(c, often * share(r, h => chance(n, a, h)))); };
  visit(t.root, 1);
});
