// Practice: the first question, which is on the table before the spot is solved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMBOS, COMBO_INDEX, comboStr, parseCards, parseRange } from '../src/engine/poker.js';
import { USUAL, drawHand, firstQuestion, rangeAfter } from '../src/engine/practice.js';
import { Coordinator, LocalHelper } from '../src/solver/coordinator.js';

const all = [50, 100, 150], ranges = [parseRange('88, 54s, KJo, A5s, 76s'), parseRange('KQs, 77, A9s, JTs, 87s')], flat = x => [x, x, x];
const cfgOf = (cards, more) => ({ board: parseCards(cards), pot: 5.5, stack: 97.5, raises: [60], maxRaises: 1, bets: [all, all], ...more });
// As on the page: on the flop the big blind always checks first
const flop = ib => ({ bets: [[[], [75], [75]], [ib, [75], [75]]], raises: [[60], [], []] });
const spots = { flop: cfgOf('Kh7d2c', flop([33, 75, 150])), 'flop with less memory': cfgOf('Kh7d2c', flop([33])), turn: cfgOf('Kh7d2c5s'), river: cfgOf('Kh7d2c5s9h') };
const solved = Object.fromEntries(await Promise.all(Object.entries(spots).map(async ([name, cfg]) => { const c = new Coordinator(cfg, ranges, [new LocalHelper()]); await c.start(); for (let i = 0; i < (cfg.board.length > 3 ? 20 : 2); i++) await c.iterateAsync(); return [name, c]; })));

test('the question before the solve is the one the solver has at that point', async () => {
  let seen = 0;
  for (const [name, cfg] of Object.entries(spots)) for (const seat of [0, 1]) {
    const done = new Set();
    for (let i = 0; i < 60; i++) {
      const hero = drawHand(ranges[seat], cfg.board), q = firstQuestion(cfg, seat, hero), key = q.steps.map(s => s.label || 'card').join(); if (done.has(key)) continue; done.add(key); seen++;
      const r = await solved[name].reportAsync(q.path, 'br'), what = `${name}, seat ${seat}, after ${key || 'nothing'}`;
      assert.equal(r.type, 'player', what); assert.equal(r.player, seat, what); assert.ok(r.actions.length > 1, what);
      assert.deepEqual(q.actions, r.actions.map(({ label, kind, amt }) => ({ label, kind, amt })), what);
      assert.deepEqual([q.pot, [...q.contrib], [...q.board]], [r.pot, [...r.contrib], [...r.board]], what);
      assert.ok(r.hands.some(h => h.combo === comboStr(COMBO_INDEX[hero[0] * 52 + hero[1]])), `your hand is possible: ${what}`);
      for (const [k, s] of q.steps.entries()) if (s.label) { const x = await solved[name].reportAsync(q.path.slice(0, k)); assert.deepEqual([x.player, x.actions[q.path[k].a].label, x.actions.length], [s.player, s.label, s.choices], what); }
    }
  }
  assert.ok(seen >= 15, `${seen} different questions`);
});

test('the first action comes as often as it should, and new cards are never your own', () => {
  const N = 6000, hero = parseCards('8h8d');
  for (const [name, seat, at, cfg] of [['flop', 0, 1, spots.flop], ['turn', 1, 0, spots.turn], ['river', 1, 0, spots.river]]) {
    const often = USUAL[cfg.board.length], count = often.map(() => 0); assert.ok(Math.abs(often.reduce((a, b) => a + b) - 1) < 1e-9);
    for (let i = 0; i < N; i++) { const q = firstQuestion(cfg, seat, hero); count[q.path[at].a]++; for (const { c } of q.path) if (c != null) assert.ok(!hero.includes(c) && !cfg.board.includes(c)); }
    often.forEach((x, a) => assert.ok(Math.abs(count[a] / N - x) < 5 * Math.sqrt(x / N), `${name}, action ${a}: ${count[a] / N} instead of ${x}`));
  }
  const few = Array.from({ length: 300 }, () => firstQuestion(spots['flop with less memory'], 0, hero).path[1].a);
  assert.deepEqual([...new Set(few)].sort(), [0, 1], 'with one size there is only a check and that bet');
});

test('the other player gets a hand that plays the way they did', async () => {
  for (const [name, seat] of [['turn', 1], ['river', 1], ['flop', 0]]) {
    const c = solved[name], report = path => c.reportAsync(path), before = name === 'flop' ? [{ a: 0 }] : [], root = await report(before);
    for (const a of root.actions.keys()) {
      const steps = [...before.map(() => ({ player: 0, choices: 1 })), { player: 1 - seat, choices: root.actions.length }], range = await rangeAfter({ steps, path: [...before, { a }] }, seat, ranges[1 - seat], report);
      root.hands.forEach(h => assert.ok(Math.abs(range[COMBOS.findIndex((_, i) => comboStr(i) === h.combo)] - h.weight * h.strat[a]) < 1e-9, `${name} ${h.combo}`));
      const total = range.reduce((x, y) => x + y, 0), hands = root.hands.reduce((s, h) => s + h.weight * h.strat[a], 0); assert.ok(Math.abs(total - hands) < 1e-6 && total > 0);
    }
  }
  assert.equal(await rangeAfter({ steps: [], path: [] }, 0, ranges[1], () => assert.fail('nothing to look up')), ranges[1]);
  const w = new Float64Array(1326), at = t => { const [a, b] = parseCards(t); return COMBO_INDEX[a * 52 + b]; }; w[at('AhAd')] = 3; w[at('KhKd')] = 1; w[at('QhQd')] = 5;
  let aces = 0; for (let i = 0; i < 4000; i++) { const h = drawHand(w, parseCards('Qh')); assert.ok(!h.includes(parseCards('Qh')[0])); if (COMBO_INDEX[h[0] * 52 + h[1]] === at('AhAd')) aces++; }
  assert.ok(Math.abs(aces / 4000 - 0.75) < 0.04); assert.equal(drawHand(w, parseCards('QhKhAh')), undefined, 'no hand is left');
});
