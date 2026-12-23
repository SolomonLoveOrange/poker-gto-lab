// Push/fold from every seat: one player shoves, and everyone behind can call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classWeights, parseRange } from '../src/engine/poker.js';
import { solveGeneral, solvePushFold, tables } from '../src/engine/pushfold.js';
import { icmOutcomes } from '../src/engine/icm.js';
import { ORDERS, dealBoards, finish, settle, solveShove, threeWay, worth } from '../src/engine/shove.js';
import { loadEquityTable } from './helpers.js';

loadEquityTable();
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`), sum = l => [...l].reduce((a, b) => a + b, 0);
const pcts = r => [r.push, ...r.calls].map(x => x.pct * 100);

test('small blind against big blind gives the same answer as the exact solver', () => {
  const a = solvePushFold(10, 0), b = solveShove({ shover: 'SB', stacks: 10 });
  close(b.push.pct, a.pushPct, 0.003, 'shoves'); close(b.calls[0].pct, a.callPct, 0.003, 'calls'); a.pushEV.forEach((x, h) => close(b.push.ev[h], x, 0.01, `hand ${h}`));
  const u = icmOutcomes({ sb: 10, bb: 14, others: [10, 6], payouts: [50, 30, 20], dead: 1 }), pc = k => ({ sb: u[k].sb * 100, bb: u[k].bb * 100 });
  const c = solveGeneral({ sbFold: pc('sbFold'), bbFold: pc('bbFold'), sbWin: pc('sbWin'), bbWin: pc('bbWin') }, 'test-icm-sb'), d = solveShove({ shover: 'SB', stacks: { SB: 10, BB: 14 }, others: [10, 6], payouts: [50, 30, 20], dead: 1 });
  close(d.push.pct, c.pushPct, 0.005, 'shoves with ICM'); close(d.calls[0].pct, c.callPct, 0.005, 'calls with ICM');
});

test('the earlier the seat, the fewer hands shove, and nobody can gain by playing differently', () => {
  let last = 0;
  for (const shover of ['UTG', 'CO', 'BTN']) {
    const r = solveShove({ shover, stacks: 10 }), [shove, ...calls] = pcts(r);
    assert.ok(shove > last + 3, `${shover} ${shove}`); last = shove; assert.ok(calls.at(-1) === Math.max(...calls), 'the big blind calls most: it already paid 1 bb');
    r.left.forEach((x, i) => assert.ok(x > -1e-6 && x < 0.002, `${r.seats[i]} could still win ${x} bb a hand`));
  }
});

// Worked out once by a separate, much slower program that lets any number of players call
test('two callers at most is close to the full game from 5 bb up', () => {
  for (const [shover, stacks, dead, full] of [['CO', 10, 0, [25.8, 12.3, 14.3, 18.4]], ['CO', 5, 1, [43.7, 32.5, 44.1, 69.3]]]) pcts(solveShove({ shover, stacks, dead })).forEach((x, i) => close(x, full[i], 2.5, `${shover} ${stacks} bb, player ${i}`));
});

test('three players all-in: every finishing order is counted, and the best hands win most', () => {
  const { EQ, PAIRS } = tables(), against = w => new Float64Array(169).map((_, h) => { let a = 0, b = 0; w.forEach((x, j) => { const n = PAIRS[h * 169 + j] * x; a += n * EQ[h * 169 + j]; b += n; }); return a / b; });
  const R = ['AA', 'KK', 'QQ'].map(t => Float64Array.from(classWeights(parseRange(t)))), res = finish(threeWay(R, [[0, 1, 2]], dealBoards(600), true, against))[0], id = R.map(r => r.indexOf(1));
  const first = [0, 1, 2].map(me => { const p = res[me].map(o => o[id[me]]); close(sum(p), 1, 1e-9, 'all orders together'); return sum(p.filter((_, k) => ORDERS[k][0] === me)); });
  assert.ok(first[0] > 0.6 && first[0] < 0.72 && first[1] < 0.25 && first[2] < 0.2, first.join(' ')); close(sum(first), 1, 0.03, 'somebody wins');
});

test('side pots and prizes go to the right players', () => {
  // the shover has 10 bb, the small blind 5, the big blind 20, and there is 1 bb of antes
  assert.deepEqual(settle([10, 5, 20], [0, 0.5, 1], 1, [0, 1, 2]), [26, 0, 10]); assert.deepEqual(settle([10, 5, 20], [0, 0.5, 1], 1, [1, 2, 0]), [0, 16, 20]); assert.deepEqual(settle([10, 5, 20], [0, 0.5, 1], 1, [2, 1, 0]), [0, 0, 36]);
  assert.deepEqual(settle([10, 8, 20], [0, 0.5, 1], 0, [2, 0]), [0, 7.5, 30.5], 'the small blind folded');
  const two = worth([10, 5, 20, 10], [0, 0, 35, 10], [50, 30, 20]); close(two[0], 20, 1e-9, 'out at the same time: the bigger stack finishes higher'); assert.equal(two[1], 0); close(sum(two), 100, 1e-9, 'all prizes');
  assert.deepEqual([...worth([10, 10, 20], [0, 0, 40], [50, 30, 20])], [25, 25, 50], 'equal stacks share the two places');
});

test('ICM from the button: one prize is the same as chips, and near the prizes players call with fewer hands', () => {
  const stacks = { BTN: 10, SB: 10, BB: 10 }, chip = solveShove({ shover: 'BTN', stacks }), one = solveShove({ shover: 'BTN', stacks, payouts: [100], boards: 600 }), bubble = solveShove({ shover: 'BTN', stacks, others: [10], payouts: [50, 30, 20] });
  pcts(chip).forEach((x, i) => close(pcts(one)[i], x, 1, `one prize, player ${i}`)); bubble.calls.forEach((c, i) => assert.ok(c.pct < chip.calls[i].pct * 0.5, `${c.seat} calls ${c.pct}`));
  close(sum(bubble.next.values()), 100, 0.01, 'all prizes together');
});
