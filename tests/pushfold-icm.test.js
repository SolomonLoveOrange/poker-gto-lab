import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classIdByName } from '../src/engine/poker.js';
import { equity, solvePushFold, solveGeneral } from '../src/engine/pushfold.js';
import { icmEquity, icmOutcomes } from '../src/engine/icm.js';
import { loadEquityTable } from './helpers.js';

loadEquityTable();
const id = name => classIdByName(name);
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

test('equity table matches known all-in matchups', () => {
  close(equity(id('AA'), id('KK')), 0.8195, 0.003, 'AA vs KK');
  close(equity(id('AKs'), id('QQ')), 0.4605, 0.006, 'AKs vs QQ');
  close(equity(id('22'), id('AKo')), 0.5264, 0.006, '22 vs AKo');
  close(equity(id('AA'), id('KK')) + equity(id('KK'), id('AA')), 1, 0.002, 'equities add up');
});

test('10 bb push/fold matches the known equilibrium', () => {
  const r = solvePushFold(10, 0);
  close(r.pushPct, 0.583, 0.01, 'small blind shoves');
  close(r.callPct, 0.375, 0.01, 'big blind calls');
  assert.ok(r.exploit < 1e-3, `close to equilibrium (${r.exploit})`);
  assert.equal(r.push[id('AA')], 1);
  assert.equal(r.call[id('72o')], 0);
});

test('shorter stacks shove wider', () => {
  const p = [5, 10, 20].map(s => solvePushFold(s, 0).pushPct);
  assert.ok(p[0] > p[1] && p[1] > p[2], p.join(' > '));
});

test('ICM shares add up to the prize pool and favour bigger stacks', () => {
  const eq = icmEquity([20, 10, 10, 5], [50, 30, 20]);
  close(eq.reduce((a, b) => a + b, 0), 100, 1e-9, 'total');
  assert.ok(eq[0] > eq[1] && eq[1] === eq[2] && eq[2] > eq[3]);
  icmEquity([10, 10, 10], [50, 30, 20]).forEach(x => close(x, 100 / 3, 1e-9, 'equal stacks'));
});

test('winner-take-all ICM is the same as chip EV', () => {
  const wta = solveGeneral(icmOutcomes({ sb: 10, bb: 10, others: [], payouts: [100] }), 'test-wta');
  const chip = solvePushFold(10, 0);
  close(wta.pushPct, chip.pushPct, 0.005, 'push');
  close(wta.callPct, chip.callPct, 0.005, 'call');
});

test('on the bubble, calls get much tighter than chip EV', () => {
  const bubble = solveGeneral(icmOutcomes({ sb: 10, bb: 10, others: [10, 10], payouts: [50, 30, 20] }), 'test-bubble');
  assert.ok(bubble.callPct < solvePushFold(10, 0).callPct * 0.8, `call ${bubble.callPct}`);
});
