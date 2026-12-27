// The six-handed preflop table: its rules, the solver that prepares its ranges, and the data file the page loads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { CLASS_SIZE, classIdByName, classWeights, parseRange } from '../src/engine/poker.js';
import { LIMP, MAX_WAY, SEATS, STACK, buildTable, canLimp, chance, decodeLimps, decodeTable, encodeTable, flopSpot, leastRaise, rangesAt, weakLimps } from '../src/engine/table.js';
import { DEFAULT_RFI } from '../src/open-charts.js';
import { TableSolver, decodeThree, encodeThree, raiseTree, solveRaise } from '../src/engine/table-solver.js';
import { loadEquityTable, readData } from './helpers.js';

loadEquityTable();
const N = 169, tree = buildTable(), unzip = name => new Uint8Array(gunzipSync(readFileSync(new URL(`../data/${name}`, import.meta.url)))), solved = decodeTable(buildTable(), unzip('table6.bin'));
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
  walk(tree.root, 'Fold', 'Fold', 'Fold', 'Raise to 2.5', 'Fold', '3-bet to 11.5', '4-bet to 25.5', 'All-in', 'Call');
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

test('with only the button and big blind playing, it matches a separate two-player solver', () => {
  const open = classWeights(parseRange(DEFAULT_RFI.BTN)), only = (n, a) => { const s = new Float64Array(n.actions.length * N); s.fill(1, a * N, (a + 1) * N); return s; };
  const lock = n => { if (n.level === 0 && n.player === 3) { const s = new Float64Array(2 * N); open.forEach((w, h) => { s[h] = 1 - w; s[N + h] = w; }); return s; } return n.player === 4 ? only(n, 0) : null; };
  const s = new TableSolver({ first: 3, lock }); s.iterate(400); const c = s.check(), bb = walk(s.t.root, 'Raise', 'Fold');
  // That solver was part of the app until version 3.4.0. Its answer to the same spot, within 0.0001 bb of perfect:
  const all = new Float64Array(N).fill(1), want = { fold: 0.3077, call: 0.6206, raise: 0.0717 };
  assert.deepEqual(bb.actions.map(a => a.kind), Object.keys(want));
  bb.actions.forEach((a, i) => { const x = share(all, h => bb.now[i * N + h]); assert.ok(Math.abs(x - want[a.kind]) < 0.01, `${a.label}: ${x} vs ${want[a.kind]}`); });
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
  const file = readFileSync(new URL('../data/table6.bin', import.meta.url)), t = solved, id = classIdByName;
  assert.ok(file.length < 1.5e6, `${file.length} bytes`);
  for (const n of t.nodes) for (let h = 0; h < N; h++) { let left = 1; for (let a = 0; a < n.actions.length; a++) { const x = chance(n, a, h); assert.ok(x >= 0 && x <= 1); left -= x; } assert.ok(Math.abs(left) < 1e-9); }
  const opens = []; for (let n = t.root, p = 0; p < 5; p++, n = n.children[0]) { opens.push(share(new Float64Array(N).fill(1), h => chance(n, 1, h))); assert.equal(chance(n, 1, id('AA')), 1); if (p < 3) assert.equal(chance(n, 1, id('72o')), 0); }
  assert.ok(opens[0] < opens[1] && opens[1] < opens[2] && opens[2] < opens[3], `later seats open more: ${opens}`);
  // follow every line that comes up at least once in 10,000 hands: aces never fold
  const visit = (n, often) => { if (n.type !== 'node' || often < 1e-4) return; const r = rangesAt(n)[n.player]; if (r[id('AA')] > 0.05) assert.ok(chance(n, 0, id('AA')) < 0.03, 'aces fold'); n.children.forEach((c, a) => visit(c, often * share(r, h => chance(n, a, h)))); };
  visit(t.root, 1);
});

// ---------------- a raise of any size ----------------
const mix = n => { const r = rangesAt(n)[n.player]; return n.actions.map((_, a) => share(r, h => chance(n, a, h))); };
const extra = () => { const { srp, '3bet': threeBet } = JSON.parse(readData('data/table-bonuses.json')); return { measured: { srp, '3bet': threeBet }, three: decodeThree(unzip('three-way.bin')) }; };

test('the smallest raise follows the rules', () => {
  const least = (...l) => leastRaise(walk(tree.root, ...l));
  assert.equal(least(), 2); assert.equal(least('Fold', 'Fold', 'Fold', 'Fold'), 2, 'also for the small blind');
  assert.equal(least('Raise to 2.5'), 4, '2.5 is 1.5 more than the blind'); assert.equal(least('Raise', 'Fold', '3-bet to 7.5'), 12.5);
});

test('after a raise of another size, the table goes on by the same rules', () => {
  const at = walk(solved.root, 'Fold', 'Fold', 'Fold'), { t, job } = raiseTree(at, 4.25); decodeTable(t, solveRaise(job, {}, undefined, 20)); const bb = walk(t.root, 'Raise to 4.25', 'Fold');
  assert.deepEqual(t.root.actions.map(a => a.label), ['Fold', 'Raise to 4.25'], 'only that size');
  assert.deepEqual(bb.actions.map(a => a.label), ['Fold', 'Call 3.25', '3-bet to 19'], 'the answers have the usual sizes: 4.5 times the raise'); assert.equal(leastRaise(bb), 7.5);
  assert.deepEqual([walk(bb, 'Call').type, walk(bb, 'Call').pot], ['flop', 9]);
  const again = raiseTree(bb, 12).t; assert.deepEqual(again.root.actions.map(a => a.label), ['Fold', 'Call 3.25', '3-bet to 12']); assert.equal(walk(again.root, '3-bet').actions[2].label, '4-bet to 26.5');
  for (const e of again.ends) if (e.type !== 'win') assert.equal(new Set(e.alive.map(p => e.c[p])).size, 1);
  assert.deepEqual(raiseTree(bb, STACK).t.root.actions.map(a => a.kind), ['fold', 'call', 'allin']);
  // whoever acted before keeps the hands they have at that point
  const cut = walk(solved.root, 'Raise', 'Fold', 'Fold'), three = raiseTree(cut, 9).t; assert.deepEqual(rangesAt(three.root), rangesAt(cut));
});

test('solving the usual size again gives the answers of the table', () => {
  const at = walk(solved.root, 'Fold', 'Fold', 'Fold'), data = extra(), solve = to => { const { t, job } = raiseTree(at, to); return decodeTable(t, solveRaise(job, data, undefined, 600)); };
  const usual = solve(2.5), big = solve(5), table = mix(at), again = mix(usual.root); assert.ok(Math.abs(table[1] - again[1]) < 0.01, `${again}`);
  const answers = (n, ...l) => mix(walk(n, 'Raise', 'Fold', ...l)); let was = answers(at);
  answers(usual.root).forEach((x, a) => assert.ok(Math.abs(x - was[a]) < 0.02, `big blind: ${x} vs ${was[a]}`));
  const now = answers(big.root); assert.ok(now[0] > was[0] + 0.2 && now[1] < was[1] / 3, `twice the price, so the big blind folds far more: ${now} vs ${was}`);
  assert.ok(Math.abs(now[0] - 0.806) < 0.03, 'as in a solve that ran ten times as long');
});

// ---------------- the first player in only calls ----------------
const limps = decodeLimps(solved, unzip('limps-all.bin')), weak = decodeLimps(solved, unzip('limps-weak.bin')), labels = n => n.actions.map(a => a.label);

test('a limp follows the rules', () => {
  assert.ok(canLimp(tree.root) && canLimp(walk(tree.root, 'Fold', 'Fold', 'Fold', 'Fold')) && !canLimp(walk(tree.root, 'Raise')), 'only while nobody has come in');
  const hj = walk(limps[0].root, 'Limp'); assert.ok(!canLimp(hj)); assert.equal(leastRaise(hj), 2);
  assert.deepEqual([SEATS[hj.player], ...labels(hj)], ['HJ', 'Fold', 'Call 1', 'Raise to 4']);
  const co = walk(hj, 'Call'); assert.ok(co.full); assert.deepEqual(labels(co), ['Fold', 'Raise to 5'], 'with the big blind, three players are in already');
  const alone = walk(hj, 'Fold', 'Fold', 'Fold'), bb = walk(alone, 'Fold'); assert.deepEqual(labels(alone), ['Fold', 'Call 0.5', 'Raise to 5'], 'the small blind is out of position'); assert.deepEqual(labels(bb), ['Check', 'Raise to 5']);
  const flop = walk(bb, 'Check'); assert.deepEqual([flop.type, flop.level, flop.alive, flop.pot], ['flop', 0, [0, 5], 2.5]);
  const back = walk(bb, 'Raise'); assert.equal(SEATS[back.player], 'UTG', 'the limper has to answer a raise'); assert.deepEqual(labels(back), ['Fold', 'Call 4', '3-bet to 15']);
  assert.deepEqual(labels(walk(limps[4].root, 'Limp')), ['Check', 'Raise to 4'], 'against the small blind, the big blind acts last');
  for (const t of limps) for (const e of t.ends) { if (e.type !== 'win') assert.equal(new Set(e.alive.map(p => e.c[p])).size, 1); if (e.type === 'flop') assert.ok(e.alive.length <= MAX_WAY); }
  // a typed raise over a limp goes on by the same rules
  const big = raiseTree(hj, 6).t; assert.deepEqual(labels(big.root), ['Fold', 'Call 1', 'Raise to 6']); assert.deepEqual(labels(walk(big.root, 'Raise')), ['Fold', 'Call 6', '3-bet to 18']); assert.deepEqual(rangesAt(big.root), rangesAt(hj));
});

test('the answers to a limp are complete and make sense', () => {
  const id = classIdByName, often = limps.map(t => mix(t.root)[1]); assert.ok(often.every((x, i) => !i || x > often[i - 1]), `later seats limp more: ${often}`);
  assert.throws(() => decodeLimps(solved, unzip('limps-all.bin').subarray(0, -1)), /does not fit/);
  const visit = (n, x) => {
    if (n.type !== 'node') return; for (let h = 0; h < N; h += 3) { let left = 1; n.actions.forEach((_, a) => { const p = chance(n, a, h); assert.ok(p >= 0 && p <= 1); left -= p; }); assert.ok(Math.abs(left) < 1e-9); }
    if (x < 1e-3) return; const r = rangesAt(n)[n.player]; if (r[id('AA')] > 0.05 && n.actions[0].kind === 'fold') assert.ok(chance(n, 0, id('AA')) < 0.03, 'aces fold');
    n.children.forEach((c, a) => visit(c, x * share(r, h => chance(n, a, h))));
  };
  for (const trees of [limps, weak]) trees.forEach((t, seat) => { assert.equal(t.root.player, seat); assert.equal(chance(t.root, 1, id('AA')), trees === limps ? 1 : 0); visit(walk(t.root, 'Limp'), 1); });
  // a weak limper has what the button opens and UTG doesn't, so everyone behind raises far more often
  const w0 = weakLimps(solved), btn = walk(solved.root, 'Fold', 'Fold', 'Fold');
  for (const t of weak) for (let h = 0; h < N; h++) { assert.ok(Math.abs(chance(t.root, 1, h) - w0[N + h]) < 0.0051); assert.ok(Math.abs(w0[h] + w0[N + h] - 1) < 1e-9 && w0[N + h] <= chance(btn, 1, h)); }
  for (let seat = 0; seat < 5; seat++) for (let x = walk(limps[seat].root, 'Limp'), y = walk(weak[seat].root, 'Limp'); x.type === 'node'; x = x.children[0], y = y.children[0]) assert.ok(mix(y).at(-1) > 1.5 * mix(x).at(-1), `${SEATS[x.player]} raises ${mix(y).at(-1)} vs ${mix(x).at(-1)}`);
  // solved again from nothing: the small blind limps, and the big blind answers
  const at = walk(solved.root, 'Fold', 'Fold', 'Fold', 'Fold'), s = new TableSolver({ ...extra(), typed: { at, to: LIMP }, start: rangesAt(at) }); s.iterate(1500); assert.ok(Math.max(...s.check().gain) < 0.001);
  const w = new Float64Array(N).fill(1), bb = walk(s.t.root, 'Limp'); assert.ok(Math.abs(share(w, h => s.t.root.now[N + h]) - often[4]) < 0.01); assert.ok(Math.abs(share(w, h => bb.now[N + h]) - mix(walk(limps[4].root, 'Limp'))[1]) < 0.01);
});

test('a limped pot can be played after the flop', () => {
  const two = flopSpot(walk(limps[4].root, 'Limp', 'Check')); assert.deepEqual([two.names, two.pot, two.stack, two.raiser, two.level], [['SB', 'BB'], 2, 99, null, 0]); assert.ok(two.oop && two.ip);
  const three = flopSpot(walk(limps[3].root, 'Limp', 'Call', 'Check')); assert.deepEqual([three.names, three.pot, three.raiser, three.ranges.length], [['SB', 'BB', 'BTN'], 3, null, 3]);
  const raised = flopSpot(walk(limps[3].root, 'Limp', 'Fold', 'Raise', 'Call')); assert.deepEqual([raised.names[raised.raiser], raised.pot, raised.level], ['BB', 10.5, 1]);
});

test('the equities for three players are complete', () => {
  const bytes = unzip('three-way.bin'), T = decodeThree(bytes), at = (a, b, c) => T[(classIdByName(b) * N + classIdByName(c)) * N + classIdByName(a)];
  assert.throws(() => decodeThree(bytes.subarray(1)), /not complete/);
  for (let i = 0; i < N; i += 3) for (let j = 0; j < N; j += 2) for (let k = 0; k < N; k++) {
    const a = T[(j * N + k) * N + i], b = T[(i * N + k) * N + j], c = T[(i * N + j) * N + k];
    if (a < 0) assert.ok(b < 0 && c < 0); else assert.ok(b >= 0 && c >= 0 && Math.abs(a + b + c - 1) < 0.045, `${i} ${j} ${k}: ${a} ${b} ${c}`);
  }
  assert.ok(Math.abs(at('AA', 'KK', 'QQ') - 0.67) < 0.05, `${at('AA', 'KK', 'QQ')}`); assert.ok(Math.abs(at('AKs', 'AKs', 'AKs') - 1 / 3) < 0.05); assert.equal(at('AA', 'AA', 'AA'), -1, 'six aces do not exist');
  const again = decodeThree(new Uint8Array(encodeThree(T).buffer)); for (let i = 0; i < T.length; i += 7) assert.ok(Math.abs(T[i] - again[i]) < 0.045, 'and survive being saved again');
});

test('the short way to count what a range leaves for others is exact', () => {
  const s = new TableSolver({ first: 4 }), w = Float64Array.from({ length: N }, (_, h) => ((h * 37) % 101) / 100), b = w.map((_, h) => Math.sin(h)), out = new Float64Array(N);
  for (const times of [undefined, b]) { s.facing(w, out, times); for (let i = 0; i < N; i++) { let x = 0; for (let j = 0; j < N; j++) x += w[j] * (times ? times[j] : 1) * s.M0[j * N + i]; assert.ok(Math.abs(x - out[i]) < 1e-12); } }
});
