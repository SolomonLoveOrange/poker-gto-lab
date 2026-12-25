import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCards, parseCard, parseRange, CLASS_NAMES } from '../src/engine/poker.js';
import { buildTree, makeHands, treeBytes, Solver } from '../src/engine/postflop.js';
import { Coordinator, LocalHelper, estimate } from '../src/solver/coordinator.js';
import { actionMix } from './helpers.js';

const solver = (cfg, r0, r1) => new Solver(buildTree(cfg), makeHands(cfg.board, [parseRange(r0), parseRange(r1)]));
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

// Classic toy game: OOP has the nuts (65) or air (AQ), IP has a bluff-catcher (KK), one pot-size bet.
// Theory: OOP bets all nuts and bluffs half its air (1 bluff per 2 value bets); IP calls half the time.
test('river toy game reaches the textbook solution', () => {
  const cfg = { board: parseCards('Ts8d4c3h2s'), pot: 100, stack: 100, oopBets: [100], ipBets: [], raises: [], maxRaises: 0 };
  const s = solver(cfg, '65, AQ', 'KK');
  s.iterate(600);
  const root = s.report([]);
  const bet = root.actions.findIndex(a => a.kind !== 'check'); // the pot-size bet is all-in here
  const of = name => root.hands.filter(h => CLASS_NAMES[h.cls].startsWith(name));
  close(actionMix(root, of('65'))[bet], 1, 0.02, 'nuts always bet');
  close(actionMix(root, of('AQ'))[bet], 0.5, 0.05, 'air bluffs half the time');
  const facing = s.report([{ a: bet }]);
  const call = facing.actions.findIndex(a => a.kind === 'call');
  close(actionMix(facing)[call], 0.5, 0.05, 'bluff-catcher calls half the time');
  assert.ok(s.exploitability() < 0.5, `exploitability ${s.exploitability()}%`);
});

const turn = {
  cfg: { board: parseCards('Kh7d2c5s'), pot: 11, stack: 89, oopBets: [50], ipBets: [50, 100], raises: [60], maxRaises: 1, addAllIn: true },
  oop: '88, 66, 44, 33, K9s, K8s, A5s, A4s, Q9s, J9s, T9s, 98s, 87s, 76s, 65s, 54s, A9o, 98o, 87o',
  ip: 'KTs-KQs, KTo-KQo:0.5, 99, 88, A9s, A7s, A5s, QJs, JTs, T9s, 98s, 87s, 76s, A9o, 87o',
};

test('turn spot: accuracy improves as it solves, and strategies are valid', () => {
  const s = solver(turn.cfg, turn.oop, turn.ip);
  s.iterate(5); const early = s.exploitability();
  s.iterate(45); const late = s.exploitability();
  assert.ok(late < early, `${late} < ${early}`);
  for (const path of [[], [{ a: 0 }], [{ a: 0 }, { a: 0 }, { c: parseCard('9h') }]]) {
    const rep = s.report(path);
    assert.equal(rep.type, 'player');
    for (const h of rep.hands) close(h.strat.reduce((a, b) => a + b, 0), 1, 1e-6, 'strategy sums to 1');
    for (const h of rep.hands) assert.ok(h.equity >= 0 && h.equity <= 1);
  }
});

test('a dealt card that is already on the board is refused', () => {
  const s = solver(turn.cfg, turn.oop, turn.ip);
  s.iterate(1);
  assert.throws(() => s.report([{ a: 0 }, { a: 0 }, { c: parseCard('Kh') }]), /not available/);
});

test('splitting the work across helper threads gives the same answer', async () => {
  const weights = [parseRange(turn.oop), parseRange(turn.ip)];
  const ref = new Solver(buildTree(turn.cfg), makeHands(turn.cfg.board, weights));
  ref.iterate(15);
  const c = new Coordinator(turn.cfg, weights, [new LocalHelper(), new LocalHelper(), new LocalHelper()]);
  await c.start();
  for (let i = 0; i < 15; i++) await c.iterateAsync();
  close(await c.exploitabilityAsync(), ref.exploitability(), 1e-6, 'exploitability');
  const path = [{ a: 0 }, { a: 0 }, { c: parseCard('9h') }, { a: 1 }];
  const [a, b] = [await c.reportAsync(path), ref.report(path)];
  actionMix(a).forEach((x, i) => close(x, actionMix(b)[i], 1e-6, 'deep node strategy'));
});

test('the memory estimate matches the real tree', () => {
  const weights = [parseRange(turn.oop), parseRange(turn.ip)];
  const H = makeHands(turn.cfg.board, weights);
  assert.equal(estimate(turn.cfg, weights).bytes, treeBytes(buildTree(turn.cfg).root, H[0].n, H[1].n));
});

test('exact equity: the nuts on the river wins every time', () => {
  const board = parseCards('AsKsQsJs2d');
  const s = new Solver({ root: null, pot: 1 }, makeHands(board, [parseRange('Ts9s'), parseRange('AA, KK, 22')]));
  const eq = s.equity(board, 0, s.H.map(h => h.w));
  for (let h = 0; h < s.H[0].n; h++) close(eq[h], 1, 1e-9, 'royal flush');
});

// ---------------- a bet of any size ----------------
test('starting at a decision with one size gives the same answers as a normal solve with that size', () => {
  const river = { board: parseCards('Ts8d4c3h2s'), pot: 100, stack: 300, ipBets: [50], raises: [100], maxRaises: 2, allInAt: 0.67 }, r = ['88, T9s, 65, AQ, KQ, A5s', 'KK, QQ, JTs, 98s, 44, A3s'];
  const full = solver({ ...river, oopBets: [40] }, ...r), own = solver({ ...river, oopBets: [75, 150], start: { player: 0, c: [0, 0], bets: 0, to: 40 } }, ...r);
  full.iterate(100); own.iterate(100);
  for (const path of [[], [{ a: 1 }], [{ a: 0 }], [{ a: 1 }, { a: 2 }]]) {
    const a = full.report(path), b = own.report(path); assert.deepEqual(a.actions.map(x => x.label), b.actions.map(x => x.label)); actionMix(a).forEach((x, i) => close(x, actionMix(b)[i], 1e-9, 'same answer'));
  }
});

test('starting in the middle of a street keeps the bets that are already there', () => {
  const cfg = { ...turn.cfg, maxRaises: 2 }, s = solver({ ...cfg, start: { player: 0, c: [0, 5.5], bets: 1, to: 17.25 } }, turn.oop, turn.ip); s.iterate(40);
  const at = s.report([]), next = s.report([{ a: 2 }]), river = s.report([{ a: 2 }, { a: 1 }]);
  assert.deepEqual(at.actions.map(a => a.label), ['Fold', 'Call 5.5', 'Raise to 17.25']); assert.deepEqual([at.player, at.pot, at.bets, at.stack], [0, 16.5, 1, 89]);
  assert.deepEqual([next.player, next.pot, next.bets, next.contrib], [1, 33.75, 2, [17.25, 5.5]]); assert.deepEqual(next.actions.map(a => a.kind), ['fold', 'call', 'raise'], 'the answer has the usual size');
  assert.deepEqual([river.type, river.pot], ['chance', 45.5]); assert.ok(s.exploitability() < 3, `${s.exploitability()}`);
  assert.equal(at.combos.length, 2); close(at.combos[0].reduce((a, b) => a + b, 0), at.ranges[0].reduce((a, b) => a + b, 0), 1e-6, 'the hands to go on with');
  const all = solver({ ...cfg, start: { player: 1, c: [0, 0], bets: 0, to: 500 } }, turn.oop, turn.ip); assert.deepEqual(all.report([]).actions.map(a => a.label), ['Check', 'All-in 89'], 'never more than the stack');
});
