import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRange, classWeights, classIdByName } from '../src/engine/poker.js';
import { PreflopSolver } from '../src/engine/preflop.js';
import { DEFAULT_RFI } from '../src/open-charts.js';
import { loadEquityTable } from './helpers.js';

loadEquityTable();
const spot = edge => ({ opener: 'BTN', defender: 'BB', stack: 100, open: 2.5, threeBet: 11, fourBet: 24, antes: 0, edge,
  openRange: classWeights(parseRange(DEFAULT_RFI.BTN)) });
const solve = edge => { const s = new PreflopSolver(spot(edge)); s.iterate(1200); return s; };
const mix = rep => {
  const tot = rep.actions.map(() => 0); let W = 0;
  rep.classes.forEach(c => { c.strat.forEach((x, a) => (tot[a] += x * c.weight)); W += c.weight; });
  return Object.fromEntries(rep.actions.map((a, i) => [a.kind, tot[i] / W]));
};

test('big blind vs button open converges and gives valid strategies', () => {
  const s = solve(0.4);
  assert.ok(s.exploitability() < 0.05, `exploitability ${s.exploitability()} bb`);
  const rep = s.report([]);
  for (const c of rep.classes) if (c.weight > 0) assert.ok(Math.abs(c.strat.reduce((a, b) => a + b, 0) - 1) < 1e-6);
  const aa = rep.classes[classIdByName('AA')], k2o = rep.classes[classIdByName('72o')];
  assert.ok(aa.strat[0] < 0.01, 'never fold aces');
  assert.ok(k2o.strat[0] > 0.9, 'mostly fold 72o');
});

test('a bigger position edge makes the out-of-position big blind call less', () => {
  const calls = [0.25, 0.55].map(e => mix(solve(e).report([])).call);
  assert.ok(calls[1] < calls[0], `call ${calls[1]} < ${calls[0]}`);
});
