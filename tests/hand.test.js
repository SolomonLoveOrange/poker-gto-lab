// One hand from the first decision to a showdown, the way the solver page plays it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { CLASS_SIZE, COMBOS, classWeights, parseCard, parseCards, parseRange } from '../src/engine/poker.js';
import { Solver, buildTree, makeHands, parseSizes } from '../src/engine/postflop.js';
import { STACK, buildTable, chance, decodeTable, flopSpot, rangesAt } from '../src/engine/table.js';
import { estimate } from '../src/solver/coordinator.js';
import { actionColors, advice, shareNumbers } from '../src/ui/common.js';
import { BET_SIZES, FIRST_SPOT, RAISES, SIZES, flopSizes, laterSizes, namesWith, picksOf, spotJob, textOf } from '../src/ui/setup.js';

const table = decodeTable(buildTable(), new Uint8Array(gunzipSync(readFileSync(new URL('../data/table6.bin', import.meta.url)))));
const walk = (n, ...labels) => labels.reduce((x, l) => x.children[x.actions.findIndex(q => q.label.startsWith(l))], n);
const flop = (...labels) => flopSpot(walk(table.root, 'Fold', 'Fold', 'Fold', ...labels));       // the first three seats fold
const solverFor = spot => { const { cfg, weights } = spotJob(spot); return new Solver(buildTree(cfg), makeHands(cfg.board, weights)); };
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

test('every flop two players reach carries the right pot, stacks, order and ranges', () => {
  const ends = table.ends.filter(e => e.type === 'flop' && e.alive.length === 2); let checked = 0;
  for (let i = 0; i < ends.length; i++) {
    const e = ends[i], s = flopSpot(e), ranges = rangesAt(e), order = [4, 5, 0, 1, 2, 3];        // the small blind acts first
    assert.ok(order.indexOf(s.seats[0]) < order.indexOf(s.seats[1]) && s.stack > 0);
    close(s.pot, e.pot, 1e-9, 'pot'); close(s.stack, STACK - e.c[s.seats[0]], 1e-9, 'stack');
    [s.oop, s.ip].forEach((text, p) => { if (text) classWeights(parseRange(text)).forEach((w, h) => close(w, ranges[s.seats[p]][h], 0.0101, `hand ${h}`)); });
    checked++;
  }
  assert.equal(checked, ends.length);
  assert.deepEqual(flop('Raise', 'Fold', 'Call').names, ['BB', 'BTN']);
  assert.deepEqual(flop('Fold', 'Raise', 'Call').names, ['SB', 'BB']);
});

test('a flop knows who raised last and how often', () => {
  const kind = (...l) => { const s = flop(...l); return [s.names[s.raiser], s.level]; };
  assert.deepEqual(kind('Raise', 'Fold', 'Call'), ['BTN', 1]); assert.deepEqual(kind('Raise', 'Fold', '3-bet', 'Call'), ['BB', 2]);
  assert.deepEqual(kind('Raise', 'Fold', '3-bet', '4-bet', 'Call'), ['BTN', 3]); assert.deepEqual(kind('Raise', '3-bet', 'Fold', 'Call'), ['SB', 2]);
});

test('bet sizes on the flop: every pot can be solved, and only the last raiser can bet first with all of them', () => {
  assert.deepEqual(BET_SIZES, [33, 50, 75, 100, 125, 150]);
  const all = flopSizes({ raiser: 0 }, BET_SIZES), caller = flopSizes({ raiser: 1 }, [50, 125]);
  assert.deepEqual([parseSizes(all.ob), parseSizes(all.ib)], [[BET_SIZES, [75], [75]], [BET_SIZES, [75], [75]]]);
  assert.deepEqual([parseSizes(caller.ob)[0], parseSizes(caller.ib)[0]], [[50], [50, 125]]);
  const limped = flopSizes({ raiser: null }, [50, 125]), limped3 = flopSizes({ raiser: null, ranges: ['', '', ''] }, [50, 125]);
  assert.equal(limped.ob, limped.ib, 'nobody raised: both get all sizes'); assert.deepEqual(limped3.bs.map(t => parseSizes(t)[0]), [[50], [50], [50, 125]], 'three players: the last to act');
  const need = (pot, sizes) => { const { cfg, weights } = spotJob({ ...pot, ...flopSizes(pot, sizes), board: ['Kh', '7d', '2c'] }); return estimate(cfg, weights).bytes / 1e9; };
  const [srp, bet3, bet4] = [flop('Raise', 'Fold', 'Call'), flop('Raise', 'Fold', '3-bet', 'Call'), flop('Raise', 'Fold', '3-bet', '4-bet', 'Call')];
  assert.ok(need(srp, [33]) < need(srp, [33, 75]) && need(srp, [33, 75]) < 2, 'the most common pot, with two sizes, in the default limit of 2 GB');
  assert.ok(need(srp, BET_SIZES) < 4 && need(bet3, BET_SIZES) < 2 && need(bet4, BET_SIZES) < 0.2);
});

test('the turn and river can be solved again with more bet sizes', () => {
  const pot = flop('Raise', 'Fold', '3-bet', '4-bet', 'Call'), first = solverFor({ ...pot, ...flopSizes(pot, [33]), board: ['Kh', '7d', '2c'] });
  first.iterate(30);
  const mean = (r, f) => { let w = 0, x = 0; for (const h of r.hands) if (Number.isFinite(h.ev)) { w += h.weight; x += f(h) * h.weight; } return x / w; };
  let line = [{ a: 0 }, { a: 0 }], from = first, stack = pot.stack, board = ['Kh', '7d', '2c'];
  for (const [card, sizes] of [['5s', laterSizes('turn')], ['9h', laterSizes('river')]]) {                          // checked to the next card twice
    const end = from.report(line), c = parseCard(card), weights = end.combos.map(w => w.map((x, i) => (COMBOS[i].includes(c) ? 0 : x))); assert.equal(end.type, 'chance');
    end.combos.forEach((w, p) => close(w.reduce((a, b) => a + b), end.ranges[p].reduce((a, b) => a + b), 1e-6, 'combos and hand classes agree'));
    board = [...board, card]; const s = solverFor({ board, pot: end.pot, stack, weights, ...sizes }); s.iterate(150); assert.ok(s.exploitability() < 1, `${card}: ${s.exploitability()}%`);
    const old = from.report([...line, { c }]), now = s.report([]);                                 // the same hands and pot, so nearly the same value
    now.ranges.forEach((r, p) => r.forEach((x, h) => close(x, old.ranges[p][h], 1e-6, 'the same hands')));
    close(mean(now, h => h.equity), mean(old, h => h.equity), 1e-6, 'equity'); close(mean(now, h => h.ev), mean(old, h => h.ev), 0.05 * end.pot, 'EV');
    assert.ok(s.report([{ a: 0 }]).actions.filter(a => a.kind === 'bet' || a.kind === 'allin').length >= 4, '33, 50, 75% and all-in with this short stack');
    from = s; line = [{ a: 0 }, { a: 0 }];
  }
});

test('one hand can be played from the first decision to the showdown', () => {
  const pot = flop('Raise', 'Fold', '3-bet', '4-bet', 'Call');                                    // a small pot to solve: few hands, short stacks
  const s = solverFor({ ...pot, ...SIZES, ...RAISES.none, board: ['Kh', '7d', '2c'] }), path = [];
  s.iterate(3);
  const total = r => r.reduce((a, b) => a + b, 0), play = kind => { const r = s.report(path); path.push({ a: r.actions.findIndex(x => x.kind === kind) }); return s.report(path); };
  let before = s.report([]).ranges.map(total);
  const step = rep => { const now = rep.ranges.map(total); now.forEach((x, p) => assert.ok(x > 0 && x <= before[p] + 1e-9, 'ranges only get smaller')); before = now; return rep; };
  [pot.oop, pot.ip].forEach((text, p) => { const w = classWeights(parseRange(text)); s.report([]).ranges[p].forEach((x, h) => assert.ok(x <= w[h] * CLASS_SIZE[h] + 1e-9)); });
  step(play('check')); step(play('bet'));
  let rep = step(play('call')); assert.deepEqual([rep.type, rep.street, rep.allin], ['chance', 1, false]);
  path.push({ c: parseCard('5s') }); step(play('check'));
  rep = step(play('check')); assert.deepEqual([rep.type, rep.street], ['chance', 2]);
  path.push({ c: parseCard('9h') }); step(play('check'));
  rep = step(play('check')); assert.equal(rep.type, 'show');
  assert.equal(rep.board.length, 5); close(rep.pot, pot.pot * 1.66, 0.02, 'one bet of 33% was called'); close(rep.share[0] + rep.share[1], 1, 1e-12, 'the whole pot');
});

test('an all-in before the river reports how much of the pot each player wins', () => {
  const cfg = { board: parseCards('Kh7d2c5s'), pot: 10, stack: 5, oopBets: [100], ipBets: [], raises: [], maxRaises: 0 };
  const s = new Solver(buildTree(cfg), makeHands(cfg.board, [parseRange('AA'), parseRange('QQ')])); s.iterate(5);
  const bet = s.report([{ a: 1 }]), rep = s.report([{ a: 1 }, { a: bet.actions.findIndex(a => a.kind === 'call') }]);
  assert.deepEqual([rep.type, rep.allin], ['chance', true]);
  close(rep.share[0], 42 / 44, 1e-9, 'aces lose only to the two queens');
  const fold = s.report([{ a: 1 }, { a: bet.actions.findIndex(a => a.kind === 'fold') }]);
  assert.equal(fold.type, 'fold'); assert.equal(fold.share, undefined);
});

test('bet sizes can be one list for every street, or a list for each one', () => {
  assert.deepEqual(parseSizes('33, 75'), [33, 75]); assert.deepEqual(parseSizes(''), []);
  assert.deepEqual(parseSizes('33 / 75 / 75, 150'), [[33], [75], [75, 150]]); assert.deepEqual(parseSizes('60 / / '), [[60], [], []]);
  assert.throws(() => parseSizes('33 / 75'), /three lists/);
  const raises = (board, rs) => { const { cfg, weights } = spotJob({ board, pot: 10, stack: 90, oop: 'AA', ip: 'QQ', ob: '33', ib: '33', rs, mr: 1 }), s = new Solver(buildTree(cfg), makeHands(cfg.board, weights)); return s.report([{ a: 1 }]).actions.some(a => a.kind === 'raise'); };
  assert.ok(raises(['Kh', '7d', '2c', '5s'], '/60/')); assert.ok(!raises(['Kh', '7d', '2c', '5s', '9h'], '/60/')); assert.ok(raises(['Kh', '7d', '2c', '5s', '9h'], '60'));
});

test('every bet size has its own colour, also with all-in', () => {
  for (let n = 1; n <= BET_SIZES.length; n++) {
    const cols = actionColors([{ kind: 'check' }, ...BET_SIZES.slice(0, n).map(() => ({ kind: 'bet' })), { kind: 'allin' }]);
    assert.equal(new Set(cols).size, n + 2, `${n} sizes: ${cols}`); assert.ok(cols.every(Boolean));
  }
});

test('the Random button picks each action as often as the solver takes it', () => {
  assert.deepEqual(shareNumbers([0.7, 0.3]), [[1, 70], [71, 100]]); assert.deepEqual(shareNumbers([0, 1, 0]), [null, [1, 100], null]); assert.deepEqual(shareNumbers([0.004, 0.996]), [null, [1, 100]]);
  let checked = 0;
  (function go(n, depth) {                                                                        // every hand at the first decisions of the preflop table
    if (n.type !== 'node' || depth > 4) return;
    for (let h = 0; h < 169; h++) {
      const p = n.actions.map((_, a) => chance(n, a, h)), shares = shareNumbers(p), hits = p.map(() => 0); checked++;
      for (let x = 1; x <= 100; x++) { const on = shares.flatMap((s, a) => (s && x >= s[0] && x <= s[1] ? [a] : [])); assert.equal(on.length, 1, `${x} belongs to one action`); hits[on[0]]++; }
      p.forEach((x, a) => { close(hits[a], 100 * x, 1.001, 'as often as the solver'); if (!x) assert.equal(hits[a], 0); });
    }
    n.children.forEach(c => go(c, depth + 1));
  })(table.root, 0);
  assert.ok(checked > 10000);
});

test('a clear choice needs no roll, and a close one does', () => {
  const sure = (...p) => advice(p).sure;
  assert.deepEqual([sure(0, 1), sure(0.9, 0.1), sure(0.06, 0.94), sure(0.89, 0.11), sure(0.5, 0.5), sure(0, 0.64, 0.36)], [1, 0, 1, null, null, null]);
  assert.equal(sure(0.88, 0.04, 0.04, 0.04), 0, 'many tiny actions are still a clear choice');
  assert.deepEqual(advice([0.02, 0.6, 0.38]).shares, [null, [1, 61], [62, 100]], 'an action under 5% is never rolled');
  assert.deepEqual(advice([0, 3, 1]).shares, [null, [1, 75], [76, 100]], 'the parts need not add up to 1');
});

test('a hand that is added with a tiny weight gets a good answer, and the other player keeps the same value', () => {
  const pot = flop('Raise', 'Fold', 'Call'), board = ['Kh', '7d', '2c', '5s', '9h'], spot = { ...pot, ...laterSizes('river'), board }, extra = 'Js3d';
  assert.equal(parseRange(pot.ip)[COMBOS.findIndex(([a, b]) => [a, b].sort().join() === [parseCard('Js'), parseCard('3d')].sort().join())], 0, 'the button never has it');
  const [plain, added] = [pot.ip, `${pot.ip}, ${extra}:0.001`].map(ip => { const s = solverFor({ ...spot, ip }); s.iterate(400); return s; });
  const value = s => { let w = 0, x = 0; for (const h of s.report([]).hands) if (Number.isFinite(h.ev)) { w += h.weight; x += h.weight * h.ev; } return x / w; };
  close(value(plain), value(added), 0.002 * pot.pot, "the big blind's EV"); assert.ok(added.exploitability() < 0.5);
  for (const path of [[{ a: 0 }], [{ a: 1 }]]) {                                                    // the button after a check, and facing a bet
    const find = mode => added.report(path, mode).hands.find(h => h.combo.includes('Js') && h.combo.includes('3d')), h = find(), best = Math.max(...find('br').actEV);
    close(h.strat.reduce((a, b) => a + b), 1, 1e-6, 'its actions add up'); close(h.ev, best, 0.01 * pot.pot, 'it plays nearly as well as possible');
  }
});

test('the buttons of your own spot give the solver the right sizes', () => {
  const lists = t => [t.ob, t.ib, t.rs].map(parseSizes), all = { ob: [33, 125], ib: BET_SIZES, raises: true, ai: false }, some = { ob: [], ib: [50], raises: false, ai: true };
  assert.deepEqual(lists(textOf(all, 0)), [[[33, 125], [75], [75]], [BET_SIZES, [75], [75]], [[60], [], []]]);
  assert.deepEqual(lists(textOf(all, 1)), [[[], [33, 125], [75]], [[], BET_SIZES, [75]], [[], [60], [60]]]);
  assert.deepEqual(lists(textOf(all, 2)), [[[], [], [33, 125]], [[], [], BET_SIZES], [[], [], [60]]]);
  for (const street of [0, 1, 2]) for (const picks of [all, some]) assert.deepEqual(picksOf(textOf(picks, street), street), picks);
  const first = picksOf(FIRST_SPOT, 0); assert.ok(first.ob.length > 0 && [...first.ob, ...first.ib].every(s => BET_SIZES.includes(s)));
  for (const cards of [[], ['5s'], ['5s', '9h']]) { // the first spot, also with a turn and a river card added
    const { cfg, weights } = spotJob({ ...FIRST_SPOT, board: [...FIRST_SPOT.board, ...cards], ...textOf(first, cards.length) });
    assert.ok(estimate(cfg, weights).bytes < 2e9, `fits in the default memory limit with ${cards.length} more cards`);
  }
  assert.deepEqual(picksOf({ ob: '10 / 50 / 75', ib: '33 / 75', rs: '50', mr: 2 }, 1), { ob: [50], ib: [], raises: true, ai: false }, 'an older saved spot');
  assert.deepEqual(laterSizes('river', textOf({ ...some, ob: [100], ib: [] }, 0)), { ob: BET_SIZES.join(', '), ib: '', rs: '', mr: 0, ai: true }, 'someone who may not bet or raise can not do it later either');
});

test('choosing an opening chart also changes the name of the player', () => {
  assert.deepEqual(namesWith(['BB', 'BTN'], 1, 'CO'), ['BB', 'CO']); assert.deepEqual(namesWith(['BB', 'BTN'], 0, 'CO'), ['CO', 'BTN']);
  assert.deepEqual(namesWith(['BB', 'BTN'], 0, 'SB'), ['SB', 'BTN']); assert.deepEqual(namesWith(null, 1, 'UTG'), [null, 'UTG']);
  assert.deepEqual(namesWith(['CO', 'BTN'], 1, 'UTG'), [null, 'UTG'], 'UTG acts before the cutoff, so that name has to go'); assert.deepEqual(namesWith(['CO', 'BTN'], 1, 'CO'), [null, 'CO']);
  assert.deepEqual(namesWith(['BB', 'CO'], 0, 'BTN'), [null, 'CO'], 'the button never acts first'); assert.deepEqual(namesWith(['BB', 'CO'], 1, 'SB'), ['BB', null]);
  assert.deepEqual(namesWith(['UTG+1', 'BTN'], 1, 'CO'), ['UTG+1', 'CO'], 'seats of bigger tables are left alone');
});

test('a spot that is not complete says what is missing', () => {
  assert.throws(() => spotJob({ ...FIRST_SPOT, board: ['Kh', '7d', null, null, null] }), /three flop cards/);
  assert.throws(() => spotJob({ ...FIRST_SPOT, oop: 'KhKd', board: ['Kh', '7d', '2c', '5s', '9h'] }), /at least one hand/);
});
