// The solver on the graphics card, as far as it can be checked without one: suits that play the same, the plan of the tree, where
// every number is kept, and what happens on a computer that has no such card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardStr, parseCards, parseRange } from '../src/engine/poker.js';
import { makeHands } from '../src/engine/postflop.js';
import { moveCard, swaps } from '../src/engine/suits.js';
import { boardEquity } from '../src/solver/coordinator.js';
import { GpuSolver, gpu, makePlan } from '../src/solver/gpu.js';
import { SolverClient } from '../src/solver/client.js';
import { WebWorker } from './web-worker.js';

const ranges = ['66+, A9s+, KTs+, QJs, T9s, AJo+', '22-99, ATs, 87s, 76s, KQo:0.5'].map(parseRange), card = { size: 2, max: 2 ** 31 - 256 };
const spot = (board, extra) => ({ board: parseCards(board), pot: 10, stack: 60, oopBets: [[33], [75], [75]], ipBets: [[33, 75], [75], [75]], raises: [[60], [], []], maxRaises: 1, ...extra });
const plan = (board, w = ranges, once = true) => { const cfg = spot(board); return makePlan(cfg, makeHands(cfg.board, w), once); };

test('suits that play the same are found, and only then', () => {
  const count = (board, w = ranges) => swaps(parseCards(board), makeHands(parseCards(board), w)).length;
  assert.deepEqual(['Kh7d2c', 'Kh7h2c', 'Kh7h2h', '7s7h2c', 'Kh7h2c5s'].map(b => count(b)), [1, 2, 6, 2, 1]);
  assert.equal(count('Kh7h2h', [parseRange('AhKs, QQ'), ranges[1]]), 2, 'one exact hand: only the two other suits can still swap');
  assert.equal(count('Kh7h2h', [parseRange('AsAd, AcKd'), ranges[1]]), 1);
});

test('every turn and river card leads to a board that is solved, and most boards are solved once', () => {
  const boards = (b, once) => plan(b, ranges, once).boards.map(l => l.length);
  assert.deepEqual(boards('Kh7d2c'), [1, 49, 2352]); assert.deepEqual(boards('Kh7h2c'), [1, 36, 1429]); assert.deepEqual(boards('Kh7h2h'), [1, 23, 675]);
  assert.deepEqual(boards('Kh7h2h', false), [1, 49, 2352], 'without that saving'); assert.deepEqual(boards('Kh7h2c5s9d'), [1]);
  const p = plan('Kh7h2h');
  p.boards.slice(0, -1).forEach((l, street) => l.forEach((b, i) => {
    assert.equal(b.deals.length, 52 - b.board.length);
    for (const d of b.deals) { // the swap turns the real board into the one that is solved
      const to = p.boards[street + 1][d.at]; assert.equal(to.parent, i);
      assert.deepEqual([...b.board, d.card].map(c => moveCard(d.swap.order, c)).sort(), [...to.board].sort());
    }
  }));
});

test('a hand with its suits swapped wins just as often on the swapped board', () => {
  const p = plan('Kh7h2c'), H = makeHands(parseCards('Kh7h2c'), ranges), text = h => cardStr(h[0]) + cardStr(h[1]); let seen = 0;
  const equity = board => boardEquity(board, ranges).map(l => new Map(l.map(h => [h.combo, h.eq]))), same = (a, b) => assert.ok(a === b || Math.abs(a - b) < 1e-9 || (Number.isNaN(a) && Number.isNaN(b)), `${a} vs ${b}`);
  for (const d of p.boards[0][0].deals.filter(d => d.card !== d.solve).slice(0, 4)) {
    const real = equity([...parseCards('Kh7h2c'), d.card]), solved = equity([...parseCards('Kh7h2c'), d.solve]);
    for (const k of [0, 1]) H[k].idx.forEach((_, h) => { const to = d.swap.hands[k][h], a = real[k].get(text([H[k].c1[h], H[k].c2[h]])); if (a === undefined) return; same(a, solved[k].get(text([H[k].c1[to], H[k].c2[to]]))); seen++; });
  }
  assert.ok(seen > 400);
});

test('the plan can begin at a decision with a size of its own', () => {
  const cfg = spot('Kh7h2c5s', { raises: [[60], [60], []], start: { player: 1, c: [0, 0], bets: 0, to: 4.2 } }), [root, ...rest] = makePlan(cfg, makeHands(cfg.board, ranges), true).nodes;
  assert.deepEqual([root.n.player, root.n.actions.map(a => a.label)], [1, ['Check', 'Bet 4.2']]); assert.deepEqual(root.kids[1].n.actions.map(a => a.kind), ['fold', 'call', 'raise']); assert.ok(rest.length > 10);
});

test('every number on the card has a place of its own', () => {
  const s = new GpuSolver(spot('Kh7h2c5s', { stack: 30 }), ranges, card), n = s.H.map(h => h.n), used = [new Set(), new Set(), new Set()];
  const take = (set, i, size) => { assert.ok(i < size && !set.has(i), `place ${i} of ${size}`); set.add(i); };
  for (const t of s.plan.nodes) {
    const boards = s.plan.boards[t.street].length;
    if (t.size) { assert.equal(t.piece, 0); for (let i = 0; i < t.size; i++) take(used[0], t.at + i * t.by, s.sizes.pieces[0]); }
    for (let i = 0; i < boards * s.wide; i++) take(used[1], t.value.at + i * t.value.by, s.sizes.value / 4);
    if (t.own) for (let i = 0; i < boards * n[t.parent.n.player]; i++) take(used[2], t.own.at + i * t.own.by, s.sizes.reach / 4);
  }
  assert.equal(used[0].size, s.plan.numbers);
});

test('a smaller memory limit gives smaller batches, down to what must be remembered', () => {
  const make = limit => new GpuSolver(spot('Kh7d2c'), ranges, card, { limit }), all = make(Infinity), half = make(all.bytes * 0.6), least = make(1), kept = all.plan.numbers * 2 * card.size;
  assert.equal(all.batches.length, 1); assert.ok(half.batches.length > 1 && half.bytes <= all.bytes * 0.6); assert.equal(least.batches.length, 49); assert.ok(least.bytes > kept && least.bytes < half.bytes);
  for (const s of [half, least]) { assert.equal(s.batches.reduce((x, b) => x + b[1], 0), 49, 'every turn card once'); assert.equal(s.batches.reduce((x, b) => x + b[3], 0), 2352, 'and every river card'); }
});

test('without a graphics card the processor solves', async () => {
  globalThis.Worker = WebWorker; const c = new SolverClient();
  try {
    assert.equal(await gpu(), null); assert.equal(await c.card(), null);
    const done = await c.solve(spot('Kh7d2c5s9h'), ranges, { target: 1, maxSeconds: 20, maxIters: 500, memLimit: 500, threads: 1, card: { work: 1e9 } });
    assert.ok(done.converged && !done.card);
  } finally { c.dispose(); delete globalThis.Worker; }
});
