import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parseRange, parseCards, classWeights, classIdByName } from '../src/engine/poker.js';
import { PreflopSolver, defaultSizes, postflopSpot, sizesOk } from '../src/engine/preflop.js';
import { buildTree, makeHands } from '../src/engine/postflop.js';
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

test('default sizes work for every opener and every stack, however short', () => {
  for (const opener of Object.keys(DEFAULT_RFI)) for (const stack of [10, 11, 12, 15, 20, 25, 25.5, 26, 30, 40, 60, 100, 200]) {
    const sizes = defaultSizes(opener, stack), s = { ...spot(0.4), opener, stack, ...sizes }, name = `${opener} ${stack}bb ${JSON.stringify(sizes)}`;
    assert.ok(sizesOk(s), name);
    if (opener !== 'BTN' && opener !== 'SB') continue;
    const p = new PreflopSolver(s); p.iterate(300);
    assert.ok(p.exploitability() < 0.1, `${name}: ${p.exploitability()} bb`);
    for (const n of p.g.nodes) assert.ok(n.contrib.every(c => c <= stack), `${name}: nobody bets more than the stack`);
  }
  assert.deepEqual(defaultSizes('BTN', 100), { open: 2.5, threeBet: 11.5, fourBet: 25.5 });
  assert.deepEqual(defaultSizes('SB', 100), { open: 3, threeBet: 9, fourBet: 20 });
});

test('sizes that make no sense are refused', () => {
  const ok = x => sizesOk({ stack: 100, open: 2.5, threeBet: 11.5, fourBet: 25.5, ...x });
  assert.ok(ok({}) && ok({ fourBet: 100 }) && ok({ threeBet: 100, fourBet: 100 }));
  for (const bad of [{ open: 0.5 }, { threeBet: 2.5 }, { fourBet: 11.5 }, { fourBet: 101 }, { threeBet: 101, fourBet: 101 }, { stack: 20 }, { stack: 0 }, { open: NaN }]) assert.ok(!ok(bad), JSON.stringify(bad));
});

test('a preflop pot becomes a postflop spot with the right players, pot, stacks and ranges', () => {
  for (const [opener, stack] of [['BTN', 100], ['SB', 100], ['BTN', 25]]) {
    const s = new PreflopSolver({ ...spot(0.4), opener, stack, antes: 0.5, openRange: classWeights(parseRange(DEFAULT_RFI[opener])), ...defaultSizes(opener, stack) }); s.iterate(400);
    const pots = s.flopSpots(), dead = 0.5 + (opener === 'SB' ? 0 : 0.5), inPosition = opener === 'SB' ? 1 : 0; // [opener, big blind]
    assert.equal(pots[0].kind, 'srp');
    for (const f of pots) {
      const p = postflopSpot(f), H = { oop: f.ranges[1 - inPosition], ip: f.ranges[inPosition] };
      assert.ok(Math.abs(p.pot + 2 * p.stack - 2 * stack - dead) < 1e-9, 'every chip is in the pot or behind');
      for (const side of ['oop', 'ip']) classWeights(parseRange(p[side])).forEach((w, i) => assert.ok(Math.abs(w - H[side][i]) <= 0.0101, `${f.kind} ${side} hand ${i}`));
      if (p.oop && p.ip) assert.ok(buildTree({ board: parseCards('Kh7d2c5s9h'), pot: p.pot, stack: p.stack, oopBets: [33], ipBets: [33], raises: [], maxRaises: 0 }).root && makeHands(parseCards('Kh7d2c5s9h'), [parseRange(p.oop), parseRange(p.ip)]).every(h => h.n > 0));
    }
  }
});

test('the page loads nothing from other servers', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8'), at = p => new URL('../' + p, import.meta.url);
  assert.deepEqual(html.match(/(?:src|href)="(?:https?:)?\/\/[^"]*"|url\((?:https?:)?\/\/[^)]*\)/g), null);
  const files = [...html.matchAll(/<(?:link|script)[^>]*(?:src|href)="([^"#]+)"|url\(([^)]+)\)/g)].map(m => m[1] || m[2]);
  assert.ok(files.includes('assets/fonts/inter-latin.woff2'));
  for (const f of files) assert.ok(existsSync(at(f)), f);
});
