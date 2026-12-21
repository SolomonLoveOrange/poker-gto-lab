import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCard, cardStr, parseCards, evalHand, categoryOf, CATEGORY,
  COMBOS, CLASS_NAMES, CLASS_SIZE, parseRange, classWeights, rangeToText,
} from '../src/engine/poker.js';

const rank = text => evalHand(parseCards(text));
const category = text => CATEGORY[categoryOf(rank(text))];

test('cards round-trip through text', () => {
  for (const c of ['As', 'Td', '2c', '9h']) assert.equal(cardStr(parseCard(c)), c);
  assert.deepEqual(parseCards('AhKd2c').map(cardStr), ['Ah', 'Kd', '2c']);
});

test('hand categories are recognised', () => {
  assert.equal(category('AhKhQhJhTh2c3d'), 'Straight flush');
  assert.equal(category('9c9d9h9s2c3d4h'), 'Quads');
  assert.equal(category('KcKdKh2s2c7d8h'), 'Full house');
  assert.equal(category('Ah9h7h4h2h3cKd'), 'Flush');
  assert.equal(category('5c6d7h8s9cKdQh'), 'Straight');
  assert.equal(category('Ac2d3h4s5cKdQh'), 'Straight');
  assert.equal(category('7c7d7hAsKc2d3h'), 'Trips');
  assert.equal(category('7c7dKhKsAc2d3h'), 'Two pair');
  assert.equal(category('7c7dAhKs9c2d3h'), 'Pair');
  assert.equal(category('AcQd9h7s5c3d2h'), 'High card');
});

test('hands rank in the right order', () => {
  const ordered = [
    'AcQd9h7s5c3d2h', // high card
    '7c7dAhKs9c2d3h', // pair
    '7c7dKhKsAc2d3h', // two pair
    '7c7d7hAsKc2d3h', // trips
    'Ac2d3h4s5cKdQh', // wheel straight
    '5c6d7h8s9cKdQh', // nine-high straight
    'Ah9h7h4h2h3cKd', // flush
    'KcKdKh2s2c7d8h', // full house
    '9c9d9h9s2c3d4h', // quads
    'AhKhQhJhTh2c3d', // royal flush
  ];
  for (let i = 1; i < ordered.length; i++) assert.ok(rank(ordered[i]) > rank(ordered[i - 1]), ordered[i]);
});

test('kickers decide between equal categories', () => {
  assert.ok(rank('AcAdKh9s5c3d2h') > rank('AcAdQh9s5c3d2h'));
  assert.equal(rank('AcAdKh9s5c3d2h'), rank('AhAsKd9c5d3h2s'));
});

test('there are 1326 combos in 169 classes', () => {
  assert.equal(COMBOS.length, 1326);
  assert.equal(CLASS_NAMES.length, 169);
  assert.equal(CLASS_SIZE.reduce((a, b) => a + b, 0), 1326);
});

test('ranges parse to the right number of combos', () => {
  const combos = text => parseRange(text).reduce((a, b) => a + b, 0);
  assert.equal(combos('AA'), 6);
  assert.equal(combos('AKs'), 4);
  assert.equal(combos('AKo'), 12);
  assert.equal(combos('AK'), 16);
  assert.equal(combos('QQ+'), 18);
  assert.equal(combos('AA:0.5'), 3);
});

test('range text survives a round trip', () => {
  const text = 'TT+, AQs+, AKo, KQs:0.5';
  const again = rangeToText(classWeights(parseRange(text)));
  assert.deepEqual(classWeights(parseRange(again)), classWeights(parseRange(text)));
});
