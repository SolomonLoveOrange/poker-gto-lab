// Practice: the price of a decision, and the reasons given for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMBOS, cardStr, parseCard, parseCards, parseRange } from '../src/engine/poker.js';
import { Solver, buildTree, makeHands } from '../src/engine/postflop.js';
import { explain, goodChoices, handText, reply } from '../src/engine/explain.js';
import { Coordinator, LocalHelper, boardEquity } from '../src/solver/coordinator.js';

test('hands are described correctly', () => {
  const is = (hand, board, text) => assert.equal(handText(parseCards(hand), parseCards(board)), text, `${hand} on ${board}`);
  is('KdQs', 'Kh7d2c', 'top pair of kings with a queen kicker'); is('7c6c', 'Kh7d2c', 'second pair of sevens with a six kicker'); is('Ac2d', 'Kh7d2c', 'bottom pair of twos with an ace kicker');
  is('AhAd', 'Kh7d2c', 'a pocket pair higher than the board (aces)'); is('9h9d', 'Kh7d2c', 'a pocket pair in the middle of the board (nines)'); is('2h2d', 'Kh7d5c', 'a pocket pair lower than the board (twos)');
  is('7h7c', 'Kh7d2c', 'a set of sevens'); is('Kd7s', 'Kh7d2c', 'two pair with both your cards'); is('8d7s', 'KhKd7c', 'a pair of sevens and a pair on the board'); is('KsQs', 'KhKd7c', 'three kings');
  is('AsQd', 'KhKd7c', 'no pair of your own, only the pair on the board, and ace high'); is('AsQd', 'Jh7d2c', 'only ace high, but two cards higher than the board'); is('9d8c', 'Kh7d2c', 'no pair');
  is('Ah5h', 'Kh7h2c', 'only ace high, but a flush draw'); is('JhTh', '9h8h2c', 'no pair, but two cards higher than the board, a flush draw and an open straight draw'); is('QdJs', 'Kh9d2c', 'no pair, but a gutshot straight draw');
  is('5d4d', 'Ah3d2c', 'a straight'); is('5d4d', 'Ah3d9c', 'no pair, but a gutshot straight draw'); is('KhQh', '7h5h2h', 'a flush'); is('Kd9h', '7h5h2h', 'no pair, but two cards higher than the board and a flush draw'); is('Kd9s', '7h5h2h', 'no pair, but two cards higher than the board'); is('KsKd', 'Kh7d7c', 'a full house');
  is('Kh5h', 'KdQdTd4c4s', 'a pair of kings and a pair on the board'); is('3h2h', 'AdKdQhJcTs', 'nothing better than the straight on the board'); is('QhJh', 'Kh7d2c5s9h', 'no pair');
});

const cfg = { board: parseCards('Kh7d2c5s'), pot: 11, stack: 40, oopBets: [50, 100], ipBets: [50, 100], raises: [60], maxRaises: 1 };
const weights = [parseRange('88, 66, 54s, K9s, KJo, A5s, 76s, 65s, A9o'), parseRange('KQs, KTo, 77, 99, A9s, A7s, JTs, 87s, 64s')];
const solver = new Solver(buildTree(cfg), makeHands(cfg.board, weights)); solver.iterate(60);

test('the price of an action counts on good play afterwards', async () => {
  const c = new Coordinator(cfg, weights, [new LocalHelper(), new LocalHelper()]); await c.start(); for (let i = 0; i < 60; i++) await c.iterateAsync();
  let better = 0;
  for (const path of [[], [{ a: 0 }], [{ a: 1 }], [{ a: 0 }, { a: 0 }, { c: parseCard('9h') }]]) {
    const plain = solver.report(path), good = solver.report(path, 'br'), split = await c.reportAsync(path, 'br');
    good.hands.forEach((h, k) => h.actEV.forEach((v, a) => {
      if (!Number.isFinite(v)) return;
      assert.ok(v >= plain.hands[k].actEV[a] - 1e-6, 'playing well is never worse'); better = Math.max(better, v - plain.hands[k].actEV[a]);
      assert.ok(Math.abs(v - split.hands[k].actEV[a]) < 1e-3, 'the same when the work is split over threads');
    }));
    assert.deepEqual(good.hands.map(h => h.strat), plain.hands.map(h => h.strat), 'the strategy shown does not change');
  }
  assert.ok(better > 0.2, `it matters for actions the solver never takes (${better.toFixed(2)} bb)`);
});

// Every explanation the practice page can give in this spot
const at = new Map(COMBOS.map(([a, b], i) => [cardStr(a) + cardStr(b), i])), all = [];
for (const path of [[], [{ a: 0 }], [{ a: 1 }], [{ a: 0 }, { a: 2 }], [{ a: 0 }, { a: 0 }, { c: parseCard('9h') }], [{ a: 0 }, { a: 0 }, { c: parseCard('9h') }, { a: 1 }]]) {
  const r = solver.report(path, 'br'), seat = r.player, call = r.contrib[1 - seat] - r.contrib[seat];
  const next = r.actions.map((a, i) => (a.ends || ['fold', 'call'].includes(a.kind) ? null : solver.report([...path, { a: i }]))).map(x => (x?.type === 'player' ? x : null)), theirs = next.find(Boolean);
  for (const h of r.hands.filter((x, i) => x.weight > 1e-3 && i % 3 === 0)) {
    const hand = h.combo.match(/../g).map(parseCard), only = new Float64Array(1326), other = new Float64Array(1326); let after = r.actions.map(() => null);
    if (theirs) { only[at.get(h.combo)] = 1; theirs.hands.forEach(x => { other[at.get(x.combo)] = x.weight; }); const wins = new Map(boardEquity(r.board, [only, other])[1].map(x => [x.combo, x.eq])); after = next.map(x => x && reply(x, h.combo.match(/../g), wins)); }
    const ev = h.actEV.map(v => v + r.contrib[seat]), base = { hand, board: r.board, them: 'the button', pot: r.pot, call, last: r.board.length === 5, actions: r.actions, ev, wins: h.equity, after };
    r.actions.forEach((_, chosen) => { for (const mix of [h.strat, null]) all.push({ ...base, h, mix, chosen, x: explain({ ...base, mix, chosen }) }); });
  }
}

test('an explanation never says something broken, and names a best action that is best', () => {
  assert.ok(all.length > 300, `${all.length} explanations`);
  for (const { x, ev, pot, chosen, mix } of all) {
    assert.doesNotMatch(x.points.join(' '), /NaN|undefined|null|Infinity| -|\d\.\d{3}/); assert.ok(x.points.length >= 2 && x.points.length <= 6, x.points.join('\n'));
    const best = Math.max(...ev), good = goodChoices(ev, mix, pot); assert.ok(good[x.best]); assert.equal(x.wrong, !good[chosen]);
    assert.ok(Math.abs(x.loss - (x.wrong ? ev[x.best] - ev[chosen] : 0)) < 1e-9 && ev[x.best] <= best); if (mix?.[chosen] >= 0.25) assert.ok(!x.wrong, 'playing like the solver is no mistake'); if (x.wrong) assert.ok(x.best !== chosen && !x.also.includes(chosen)); if (mix) for (const i of x.also) assert.ok(mix[i] >= 0.1);
  }
});

// Every "makes 0.4 bb more than", "makes 0.4 bb less" and "loses 0.4 bb" in a text has to be true, in the right direction
function checkClaims({ x, actions, ev, pot }) {
  const text = x.points.join(' '), at = kind => ev[actions.findIndex(a => a.kind === kind)], same = (a, b) => assert.ok(Math.abs(a - b) < 0.0051, `${a} is not ${b} in: ${text}`); let n = 0;
  for (const [, v] of text.matchAll(/ call makes ([\d.]+) bb more than folding/g)) { same(+v, at('call') - at('fold')); n++; }
  for (const [, v] of text.matchAll(/ call loses ([\d.]+) bb/g)) { same(-v, at('call')); n++; }
  for (const [, v] of text.matchAll(/A raise loses ([\d.]+) bb/g)) { assert.ok(ev.some((e, i) => /raise|allin/.test(actions[i].kind) && Math.abs(e + +v) < 0.0051), text); n++; }
  for (const [, v, w] of text.matchAll(/It makes ([\d.]+) bb more than (checking|calling|folding)/g)) { same(+v, ev[x.best] - at(w.replace('ing', ''))); n++; }
  for (const [, v] of text.matchAll(/makes ([\d.]+) bb less/g)) { assert.ok(ev.some(e => Math.abs(ev[x.best] - e - v) < 0.0051), text); n++; }
  for (const [, v] of text.matchAll(/gives up the ([\d.]+) bb/g)) { same(+v, ev[x.best] - at('fold')); n++; }
  const close = Math.max(0.05, 0.015 * pot) + 1e-9, list = [x.best, ...x.also].map(i => ev[i]), gap = Math.max(...list) - Math.min(...list);
  if (/calling and folding are worth about the same/.test(text)) { assert.ok(Math.abs(at('call') - at('fold')) <= close, text); n++; }
  if (/almost equally good/.test(text)) { assert.ok(gap <= close, text); n++; }
  for (const [, v] of text.matchAll(/The difference of ([\d.]+) bb between them/g)) { same(+v, gap); assert.ok(gap > close); n++; }
  return n;
}
test('what an explanation says about winning and losing is true, also in made-up spots', () => {
  let claims = 0; for (const c of all) claims += checkClaims(c);
  let s = 7; const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  for (let k = 0; k < 5000; k++) {
    const call = k % 2 ? 2 + 4 * rnd() : 0, pot = 8 + 20 * rnd(), last = rnd() < 0.5, wins = rnd(), size = 3 + 5 * rnd(), wide = rnd() < 0.5 ? 0.6 : 4, about = () => (rnd() - 0.4) * wide;
    const actions = call ? [{ kind: 'fold', amt: 0 }, { kind: 'call', amt: call }, { kind: 'raise', amt: call + size }] : [{ kind: 'check', amt: 0 }, { kind: 'bet', amt: size }, { kind: 'bet', amt: size * 2 }]; actions.forEach((a, i) => { a.label = a.kind + i; });
    const m = actions.map(() => (rnd() < 0.3 ? 0 : rnd())), t = m.reduce((a, b) => a + b, 0) || 1, mix = rnd() < 0.2 ? null : m.map(v => v / t), answer = () => ({ fold: rnd(), bets: rnd(), winFold: rnd(), winStay: rnd() });
    const ev = [call ? 0 : about(), about(), about()], after = actions.map(a => (a.kind === 'fold' || a.kind === 'call' ? null : answer())), chosen = Math.floor(rnd() * 3);
    const x = explain({ hand: parseCards('KsQd'), board: parseCards(last ? 'Kh7d2c5s9h' : 'Kh7d2c5s'), them: 'the button', pot, call, last, actions, mix, ev, wins, after, chosen });
    claims += checkClaims({ x, actions, ev, pot }); assert.ok(x.points.length >= 2, JSON.stringify({ ev, mix, chosen, x })); assert.ok(x.loss >= 0); if (x.wrong) assert.ok(x.loss > 0);
  }
  assert.ok(claims > 2500, `${claims} claims checked`);
});

test('the numbers in an explanation are right', () => {
  let calls = 0, value = 0;
  for (const { x, actions, ev, wins, call, pot, last, after } of all) {
    const text = x.points.join(' '), c = actions.findIndex(a => a.kind === 'call');
    assert.ok(text.includes(`${Math.round(wins * 100)}% of the time against`));
    if (call > 0) {
      calls++; assert.ok(text.includes(`at least ${Math.round(call / (pot + call) * 100)}%`));
      if (last) assert.ok(Math.abs(ev[c] - (wins * (pot + call) - call)) < 0.02, 'on the river a call is worth exactly its share of the pot');
      if (/wins (just )?less often than that/.test(text)) assert.ok(wins < call / (pot + call));
      if (/wins (just )?more often than that/.test(text)) assert.ok(wins >= call / (pot + call));
    }
    if (/is for value/.test(text)) { value++; assert.ok(after[x.best].winStay >= 0.5); }
    if (/is a bluff/.test(text)) assert.ok(after[x.best].winStay < 0.5);
  }
  assert.ok(calls > 50 && value > 20, `${calls} with a call, ${value} for value`);
});
