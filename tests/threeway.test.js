// Pots with three players: the betting, the values against a full count, the solver, and a hand from the preflop table to the showdown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { CLASS_NAMES, COMBOS, classWeights, parseCard, parseCards, parseRange } from '../src/engine/poker.js';
import { Solver, boardKey, buildTree, makeHands, parseSizes, treeBytes } from '../src/engine/postflop.js';
import { POST, SEATS, STACK, buildTable, decodeTable, flopSpot, rangesAt } from '../src/engine/table.js';
import { Coordinator, LocalHelper, estimate } from '../src/solver/coordinator.js';
import { GpuSolver } from '../src/solver/gpu.js';
import { BET_SIZES, flopSizes, laterSizes, spotJob } from '../src/ui/setup.js';
import { actionMix } from './helpers.js';

const solver = (cfg, ...ranges) => new Solver(buildTree(cfg), makeHands(cfg.board, ranges.map(parseRange)));
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`), sum = l => l.reduce((a, b) => a + b, 0);
const kinds = n => n.actions.map(a => a.kind), take = (n, kind) => n.children[kinds(n).indexOf(kind)];
const RANGES = ['88, K9s, A5s, 76s, 98s, J9s, T9o', 'AKs, KQs, QQ, 77, A9s, QJs', 'KTs, JTs, 99, 55, A8s, T8s'];
const turn = { board: parseCards('Kh7d2c5s'), pot: 9, stack: 40, bets: [[50], [50], [50]], raises: [60], maxRaises: 1 };

test('the betting goes round until everyone has answered, and a player who folded is skipped', () => {
  const root = buildTree(turn).root; let n = root;
  assert.deepEqual([n.player, n.left, kinds(n)], [0, [0, 1, 2], ['check', 'bet']]);
  n = take(n, 'check'); assert.equal(n.player, 1);
  n = take(n, 'bet'); assert.deepEqual([n.player, n.left, n.contrib, kinds(n)], [2, [2, 0], [0, 4.5, 0], ['fold', 'call', 'raise']], 'both others must answer');
  const called = take(n, 'call'); assert.deepEqual([called.player, called.left, called.contrib], [0, [0], [0, 4.5, 4.5]]); assert.equal(take(called, 'call').type, 'chance');
  const raised = take(n, 'raise'); assert.deepEqual([raised.player, raised.left, kinds(raised)], [0, [0, 1], ['fold', 'call']], 'only one raise');
  const two = take(n, 'fold'); assert.deepEqual([two.player, two.out], [0, [false, false, true]]);
  const last = take(two, 'fold'); assert.deepEqual([last.type, last.winner, last.contrib], ['fold', 1, [0, 4.5, 0]]);
  const next = take(two, 'call'); assert.equal(next.type, 'chance'); const river = next.children[0]; assert.deepEqual([river.player, river.left, river.out], [0, [0, 1], [false, false, true]], 'two players go on');
  assert.equal(take(take(take(root, 'check'), 'check'), 'check').type, 'chance', 'three checks end the street');
});

test('starting in the middle of a street keeps who has folded and who still has to act', () => {
  const s = solver({ ...turn, start: { player: 2, c: [0, 4.5, 0], bets: 1, left: [2, 0], out: [false, false, false], to: 15 } }, ...RANGES), at = s.report([]);
  assert.deepEqual([at.player, at.left, at.pot, at.actions.map(a => a.label)], [2, [2, 0], 13.5, ['Fold', 'Call 4.5', 'Raise to 15']]);
  assert.equal(s.report([{ a: 1 }]).player, 0); assert.deepEqual(s.report([{ a: 2 }]).left, [0, 1]);
  const gone = solver({ ...turn, start: { player: 0, c: [0, 4.5, 0], bets: 1, left: [0], out: [false, false, true], to: 15 } }, ...RANGES).report([{ a: 2 }]);
  assert.deepEqual([gone.player, gone.left, gone.out], [1, [1], [false, false, true]]);
});

test('what a hand wins against two others is close to a full count of all their hands', () => {
  const board = parseCards('Kh7d2c5s9h'), key = boardKey(board), s = solver({ board, pot: 10, stack: 0, bets: [[], [], []], raises: [], maxRaises: 0 }, 'KQs, KJs, 77, A5s, QJs, 98s, T9o', 'JJ+, A9s+, K9s+, QTs+, AQo+', 'K8s+, 76s, 98s, 99, ATs+, J9s, KTo+'), H = s.H, strong = s.showdownData(board, key);
  const reach = H.map((h, p) => Float64Array.from(h.w, (w, i) => w * (0.2 + 0.8 * Math.abs(Math.sin(i * 7 + p))))), hit = (A, i, B, j) => [A.c1[i], A.c2[i]].some(c => c === B.c1[j] || c === B.c2[j]);
  for (const [out, limit] of [[[false, false, false], 0.12], [[false, true, false], 0.1], [[false, false, true], 0.1]]) for (const T of [0, 1, 2]) {
    if (out[T]) continue;
    const contrib = out.map(x => (x ? 1 : 3)), pot = 10 + sum(contrib), [j, k] = [0, 1, 2].filter(p => p !== T), v = s.terminal({ type: 'show', board, key, contrib, out }, T, reach, new Float64Array(H[T].n)), m = s.mass(T, reach, new Float64Array(H[T].n)); let W = 0, off = 0;
    for (let h = 0; h < H[T].n; h++) {
      let all = 0, won = 0; const mine = strong[T].str[h];
      for (let a = 0; a < H[j].n; a++) if (!hit(H[T], h, H[j], a)) for (let b = 0; b < H[k].n; b++) {
        if (hit(H[T], h, H[k], b) || hit(H[j], a, H[k], b)) continue;
        const w = reach[j][a] * reach[k][b], x = out[j] ? -1 : strong[j].str[a], y = out[k] ? -1 : strong[k].str[b]; all += w; if (mine >= x && mine >= y) won += w / (1 + (mine === x) + (mine === y));
      }
      if (all) { W += reach[T][h] * all; off += reach[T][h] * all * Math.abs(won * pot / all - contrib[T] - v[h] / m[h]); }
    }
    assert.ok(off / W < limit, `player ${T}, folded ${out}: ${off / W} bb away on average, in a pot of ${pot}`);
  }
});

// The toy game of postflop.test.js with one more player, who can never win: the answer stays the same.
test('a third player who can never win changes nothing', () => {
  const s = solver({ board: parseCards('Ts8d4c3h2s'), pot: 100, stack: 100, bets: [[100], [], []], raises: [], maxRaises: 0 }, '65, AQ', 'KK', 'J9s, J7s'); s.iterate(800);
  const root = s.report([]), of = name => root.hands.filter(h => CLASS_NAMES[h.cls].startsWith(name));
  close(actionMix(root, of('65'))[1], 1, 0.02, 'the nuts always bet'); close(actionMix(root, of('AQ'))[1], 0.5, 0.05, 'air bluffs half the time'); close(actionMix(s.report([{ a: 1 }]))[1], 0.5, 0.05, 'kings call half the time');
  for (const a of [0, 1]) close(actionMix(s.report([{ a: 1 }, { a }]))[0], 1, 0.03, 'the third player folds'); assert.ok(s.exploitability() < 0.5);
});

test('a turn with three players: it gets more exact, and what they win adds up to the pot', () => {
  const s = solver(turn, ...RANGES); s.iterate(5); const early = s.exploitability(); s.iterate(75); const late = s.exploitability(); assert.ok(late < 1.5 && late < early / 4, `${early}% to ${late}%`);
  close(sum(s.rootValues().map((v, T) => s.average(T, v.ev.map((x, h) => x * v.mass[h] || 0)))), turn.pot, 0.02 * turn.pot, 'all values together');
  const end = s.report([{ a: 0 }, { a: 1 }, { a: 0 }, { a: 1 }]); assert.deepEqual([end.type, end.out, end.pot], ['chance', [false, false, true], 18]);
  const show = s.report([{ a: 0 }, { a: 0 }, { a: 0 }, { c: parseCard('9h') }, { a: 0 }, { a: 0 }, { a: 0 }]); assert.equal(show.type, 'show'); close(sum(show.share), 1, 1e-9, 'the whole pot'); assert.ok(show.share.every(x => x > 0));
});

test('helper threads give the same answer with three players, and the memory estimate is right', async () => {
  const weights = RANGES.map(parseRange), ref = solver(turn, ...RANGES), c = new Coordinator(turn, weights, [new LocalHelper(), new LocalHelper()]); await c.start();
  ref.iterate(6); for (let i = 0; i < 6; i++) await c.iterateAsync();
  close(await c.exploitabilityAsync(), ref.exploitability(), 1e-6, 'accuracy'); const path = [{ a: 0 }, { a: 1 }, { a: 1 }, { a: 1 }, { c: parseCard('9h') }, { a: 0 }];
  const [a, b] = [await c.reportAsync(path), ref.report(path)]; assert.equal(a.player, 1); actionMix(a).forEach((x, i) => close(x, actionMix(b)[i], 1e-6, 'a decision on the river'));
  assert.equal(estimate(turn, weights).bytes, treeBytes(buildTree(turn).root, ...ref.H.map(h => h.n)));
});

test('on the graphics card, every number of three players has a place of its own', () => {
  const s = new GpuSolver(turn, RANGES.map(parseRange), { size: 2, max: 2 ** 31 - 256 }), n = s.H.map(h => h.n), used = [new Set(), new Set(), new Set()];
  const put = (set, i, size) => { assert.ok(i < size && !set.has(i), `place ${i} of ${size}`); set.add(i); };
  for (const t of s.plan.nodes) {
    const boards = s.plan.boards[t.street].length; if (t.size) for (let i = 0; i < t.size; i++) put(used[0], t.at + i * t.by, s.sizes.pieces[0]);
    for (let i = 0; i < boards * s.wide; i++) put(used[1], t.value.at + i * t.value.by, s.sizes.value / 4); if (t.own) for (let i = 0; i < boards * n[t.parent.n.player]; i++) put(used[2], t.own.at + i * t.own.by, s.sizes.reach / 4);
  }
  assert.equal(used[0].size, s.plan.numbers);
  for (const [street, G] of s.groups.entries()) {                                                     // every player gets a value at every end: worked out, or known because they folded
    const ends = s.plan.nodes.filter(t => t.street === street && t.type === 'show');
    for (const p of [0, 1, 2]) assert.equal(sum(G.show.filter(g => !g.out[p]).map(g => g.nodes.length)), ends.filter(t => !t.n.out[p]).length);
  }
});

// ---------------- from the preflop table ----------------
const table = decodeTable(buildTable(), new Uint8Array(gunzipSync(readFileSync(new URL('../data/table6.bin', import.meta.url)))));
const walk = (...labels) => labels.reduce((x, l) => x.children[x.actions.findIndex(q => q.label.startsWith(l))], table.root);

test('every flop that three players reach has the right pot, order and ranges', () => {
  const ends = table.ends.filter(e => e.type === 'flop' && e.alive.length === 3); assert.equal(ends.length, 1004);
  for (const e of ends) {
    const s = flopSpot(e), ranges = rangesAt(e); assert.ok(s.seats.every((p, i) => !i || POST[p] > POST[s.seats[i - 1]])); assert.deepEqual(s.names, s.seats.map(p => SEATS[p]));
    close(s.pot, e.pot, 1e-9, 'pot'); for (const p of s.seats) close(s.stack, STACK - e.c[p], 1e-9, 'everyone has the same stack');
    s.ranges.forEach((text, i) => { if (text) classWeights(parseRange(text)).forEach((w, h) => { const x = ranges[s.seats[i]][h]; close(w, x < 0.05 ? 0 : x, 0.0051, `hand ${h}`); }); });
  }
  const s = flopSpot(walk('Fold', 'Fold', 'Raise', 'Call', 'Fold', 'Call')); assert.deepEqual([s.names, s.names[s.raiser], s.pot, s.stack], [['BB', 'CO', 'BTN'], 'CO', 8, 97.5]);
});

test('bet sizes with three players: only the raiser gets all of them, and a flop can be made lighter', () => {
  const pot = flopSpot(walk('Fold', 'Fold', 'Raise', 'Call', 'Fold', 'Call')), board = ['Kh', '7d', '2c'], job = light => spotJob({ ...pot, ...flopSizes(pot, [33, 75], light), board });
  assert.deepEqual(job(0).cfg.bets, [[[33], [75], [75]], [[33, 75], [75], [75]], [[33], [75], [75]]]); assert.deepEqual([job(1).cfg.bets[1], job(1).cfg.maxRaises], [[[33, 75], [75, 260], []], 1]); assert.deepEqual(job(2).cfg.bets[1], [[33, 75], [75], []]); assert.equal(job(2).cfg.maxRaises, 0);
  const need = [0, 1, 2].map(light => { const { cfg, weights } = job(light); return new GpuSolver(cfg, weights, { size: 2, max: 2 ** 32 - 256 }, { limit: 4e9 }).bytes / 1e9; });
  assert.ok(need[0] > 2 * need[1] && need[1] > need[2] && need[1] < 4 && need[2] < 2.5, `${need} GB`);
  assert.deepEqual(laterSizes('river', null, 3).bs.map(parseSizes), [BET_SIZES, BET_SIZES, BET_SIZES]); assert.equal(laterSizes('river').bs, undefined, 'two players as before');
});

test('a hand with three players goes on to the river, and with two once somebody folds', () => {
  const pot = flopSpot(walk('Fold', 'Fold', 'Raise', '3-bet', 'Fold', 'Call', 'Call')); assert.deepEqual([pot.names, pot.level], [['BB', 'CO', 'BTN'], 2]);
  const thin = pot.ranges.map(text => { const w = parseRange(text); return w.map((x, i) => (i % 4 ? 0 : x)); }), start = spotJob({ ...pot, ...laterSizes('turn', null, 3), weights: thin, board: ['Kh', '7d', '2c', '5s'] }), first = new Solver(buildTree({ ...start.cfg, bets: [[], [50], [75]] }), makeHands(start.cfg.board, start.weights)); first.iterate(4);
  const path = [{ a: 0 }, { a: 1 }], facing = first.report(path); assert.deepEqual([facing.player, kinds(facing)], [2, ['fold', 'call', 'raise']]);
  const card = parseCard('9h'), next = rest => { // the river as the page solves it: only those who are still in, with everybody's chips in the pot
    const end = first.report([...path, ...rest]), on = [0, 1, 2].filter(p => !end.out[p]); assert.equal(end.type, 'chance');
    const { cfg, weights } = spotJob({ board: ['Kh', '7d', '2c', '5s', '9h'], pot: end.pot, stack: pot.stack - Math.max(...end.contrib), weights: on.map(p => end.combos[p].map((x, i) => (COMBOS[i].includes(card) ? 0 : x))), ...laterSizes('river', null, on.length) });
    const s = new Solver(buildTree(cfg), makeHands(cfg.board, weights)); s.iterate(60); return { s, on, end };
  };
  const all = next([{ a: 1 }, { a: 1 }]); assert.deepEqual([all.on, all.s.P], [[0, 1, 2], 3]); close(all.end.pot, pot.pot + 3 * facing.contrib[1], 1e-9, 'three put in the bet'); assert.ok(all.s.exploitability() < 3, `${all.s.exploitability()}`);
  const two = next([{ a: 0 }, { a: 1 }]); assert.deepEqual([two.on, two.s.P], [[0, 1], 2]); close(two.end.pot, pot.pot + 2 * facing.contrib[1], 1e-9, 'two put in the bet'); assert.ok(two.s.exploitability() < 2, `${two.s.exploitability()}`);
  for (const { s } of [all, two]) assert.equal(s.report([]).player, 0);
});
