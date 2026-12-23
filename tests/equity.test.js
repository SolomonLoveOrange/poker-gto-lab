// The equity calculator: the two totals, exact hands, and hands that can't be dealt together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMBOS, CLASS_NAMES, parseRange, parseCards, classWeights, rangeToText, comboWeights, removeDead, evalHand } from '../src/engine/poker.js';
import { setEquityTable, tables } from '../src/engine/pushfold.js';
import { average, preflopEquity } from '../src/engine/equity.js';
import { boardEquity } from '../src/solver/coordinator.js';
import { readData } from './helpers.js';

setEquityTable(JSON.parse(readData('data/equity169.json')));
const near = (a, b, text) => assert.ok(Math.abs(a - b) < 1e-9, `${text}: ${a} and ${b}`);

// Deals every pair of hands and every card that can still come, one by one
function slowCount(board, ranges) {
  const rest = Array.from({ length: 52 }, (_, c) => c).filter(c => !board.includes(c)), need = 5 - board.length;
  const runs = need === 0 ? [[]] : need === 1 ? rest.map(c => [c]) : rest.flatMap((c, i) => rest.slice(i + 1).map(d => [c, d]));
  let won = 0, all = 0;
  for (const run of runs) {
    const b = [...board, ...run], [mine, theirs] = ranges.map(w => [...removeDead(w, b)].flatMap((v, i) => (v > 0 ? [{ v, cards: COMBOS[i], rank: evalHand([...COMBOS[i], ...b]) }] : [])));
    for (const x of mine) for (const y of theirs) if (!x.cards.some(c => y.cards.includes(c))) { const k = x.v * y.v; all += k; won += k * (x.rank > y.rank ? 1 : x.rank === y.rank ? 0.5 : 0); }
  }
  return won / all;
}

test('range against range: both totals match a full count and add up to 100%', () => {
  for (const [board, a, b] of [['AsKd7c2s9h', 'AA, QQ', 'A2s+, AK'], ['AsKd7c2s', 'AA, 76s', 'AK, KK'], ['Kh7h2c', 'AhQh, 77, 65s:0.3', 'KQ, 22:0.5, AhKc'], ['Kd7c2s', 'AhKh', 'AK, 87s']]) {
    const cards = parseCards(board), w = [parseRange(a), parseRange(b)], [p1, p2] = boardEquity(cards, w).map(average);
    near(p1, slowCount(cards, w), `${a} on ${board}`); near(p1 + p2, 1, 'both totals');
  }
});

test('before the flop: hands that are played part of the time count for less', () => {
  const total = (a, b) => preflopEquity([parseRange(a), parseRange(b)]).map(average), eq = (a, b) => tables().EQ[CLASS_NAMES.indexOf(a) * 169 + CLASS_NAMES.indexOf(b)];
  const [p1, p2] = total('AA:0.1, 72o', 'KK');                             // 36 and 72 pairs of hands without a shared card
  near(p1, (0.1 * 36 * eq('AA', 'KK') + 72 * eq('72o', 'KK')) / (0.1 * 36 + 72), 'player 1'); near(p1 + p2, 1, 'both totals');
  near(total('AhKh', '99')[0], eq('AKs', '99'), 'one hand');
  assert.equal(total('AdAc', 'AA')[0], 0.5);                               // the other two aces
});

test('hands that need the same card are never dealt together', () => {
  assert.ok(Number.isNaN(average(preflopEquity([parseRange('AhKh'), parseRange('AhQh')])[0])));
  const [p1, p2] = boardEquity(parseCards('Kd7c2s'), [parseRange('AhKh'), parseRange('AhQh')]);
  assert.ok(Number.isNaN(average(p1)) && Number.isNaN(average(p2)));
  assert.deepEqual(boardEquity(parseCards('Kd7c2s'), [parseRange('AhKh'), parseRange('AKs')])[1].filter(h => h.share > 0).map(h => h.combo).sort(), ['AcKc', 'AsKs']);
});

test('the range text keeps exact hands and their suits', () => {
  assert.equal(rangeToText(parseRange('AhQh')), 'AhQh');
  assert.equal(rangeToText(parseRange('TT+, AhQh, KdQc:0.5, 76s:0.25')), 'TT+, 76s:0.25, AhQh, KdQc:0.5');
  for (const text of ['22+, A2s+, KTo+', 'AcAd, AK, 98s:0.4', 'As5s, As4s:0.2, 5d4d, JJ-88']) assert.deepEqual(parseRange(rangeToText(parseRange(text))), parseRange(text), text);
  const all = parseRange('77+, AJs+, KQo:0.5'); assert.equal(rangeToText(all), rangeToText(classWeights(all))); // whole hands: the same text as before
  assert.deepEqual(comboWeights(classWeights(all)), all);
});
