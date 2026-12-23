// One hand from the first decision to a showdown, the way the solver page plays it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { CLASS_SIZE, classWeights, parseCard, parseCards, parseRange } from '../src/engine/poker.js';
import { Solver, buildTree, makeHands, parseSizes } from '../src/engine/postflop.js';
import { STACK, buildTable, decodeTable, flopSpot, rangesAt } from '../src/engine/table.js';
import { estimate } from '../src/solver/coordinator.js';
import { EXAMPLES, RAISES, SIZES, spotJob } from '../src/ui/setup.js';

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

test('the usual flops fit in the default memory limit, and allowing raises costs more', () => {
  const need = (pot, raises) => { const { cfg, weights } = spotJob({ ...pot, ...SIZES, ...RAISES[raises][1], board: ['Kh', '7d', '2c'] }); return estimate(cfg, weights).bytes / 1e9; };
  for (const pot of [flop('Raise', 'Fold', 'Call'), flop('Fold', 'Raise', 'Call'), flop('Raise', 'Fold', '3-bet', 'Call')]) {
    const [none, onFlop, all] = ['none', 'flop', 'all'].map(r => need(pot, r));
    assert.ok(none < onFlop && onFlop < all && onFlop < 2, `${none}, ${onFlop}, ${all} GB`);
  }
});

test('one hand can be played from the first decision to the showdown', () => {
  const pot = flop('Raise', 'Fold', '3-bet', '4-bet', 'Call');                                    // a small pot to solve: few hands, short stacks
  const s = solverFor({ ...pot, ...SIZES, ...RAISES.none[1], board: ['Kh', '7d', '2c'] }), path = [];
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

test('bet sizes can be typed for every street, or for each one', () => {
  assert.deepEqual(parseSizes('33, 75'), [33, 75]); assert.deepEqual(parseSizes(''), []);
  assert.deepEqual(parseSizes('33 / 75 / 75, 150'), [[33], [75], [75, 150]]); assert.deepEqual(parseSizes('60 / / '), [[60], [], []]);
  assert.throws(() => parseSizes('33 / 75'), /three lists/);
  const raises = (board, rs) => { const { cfg, weights } = spotJob({ board, pot: 10, stack: 90, oop: 'AA', ip: 'QQ', ob: '33', ib: '33', rs, mr: 1 }), s = new Solver(buildTree(cfg), makeHands(cfg.board, weights)); return s.report([{ a: 1 }]).actions.some(a => a.kind === 'raise'); };
  assert.ok(raises(['Kh', '7d', '2c', '5s'], '/60/')); assert.ok(!raises(['Kh', '7d', '2c', '5s', '9h'], '/60/')); assert.ok(raises(['Kh', '7d', '2c', '5s', '9h'], '60'));
});

test('the examples on the page can be solved', () => {
  for (const x of EXAMPLES) { const { cfg, weights } = spotJob(x); assert.ok(estimate(cfg, weights).bytes < 2e9, x.name); }
  assert.throws(() => spotJob({ ...EXAMPLES[2], board: ['Kh', '7d', null, null, null] }), /three flop cards/);
  assert.throws(() => spotJob({ ...EXAMPLES[2], oop: 'KhKd', board: ['Kh', '7d', '2c', '5s', '9h'] }), /at least one hand/);
});
