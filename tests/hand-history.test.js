import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitHands, parseHand, heroFacts, aggregate, anonymise } from '../src/engine/hand-history.js';
import { readData } from './helpers.js';

const sample = splitHands(readData('data/sample-hands.txt')).map(parseHand);
const formats = splitHands(readData('tests/fixtures/hand-formats.txt')).map(parseHand);

test('the sample file has 400 readable hands', () => {
  assert.equal(sample.length, 400);
  assert.equal(sample.filter(h => h.skip).length, 0);
});

test('chips are conserved: winnings minus losses equal the rake in every hand', () => {
  for (const h of [...sample, ...formats].filter(x => !x.skip)) {
    const net = Object.values(h.players).reduce((a, p) => a + p.net, 0);
    assert.ok(Math.abs(net + (h.rake || 0)) < 0.011, `hand ${h.id}: ${net} vs rake ${h.rake}`);
  }
});

test('PokerStars tournament and GGPoker cash formats are both read', () => {
  assert.deepEqual(formats.map(h => !!h.tourney), [true, true, false]);
  assert.deepEqual(formats.map(h => h.heroPos), ['CO', 'SB', 'SB']);
});

test('stats are counted and stay between 0% and 100%', () => {
  const agg = aggregate(sample.map(heroFacts));
  for (const [key, s] of Object.entries(agg)) {
    if (!s || typeof s.pct !== 'number' || !s.opp) continue;
    assert.ok(s.hit <= s.opp && s.pct >= 0 && s.pct <= 100, key);
  }
});

test('anonymising a hand hides every opponent name', () => {
  const h = sample.find(x => Object.keys(x.players).length > 3);
  const text = anonymise(h);
  for (const name of Object.keys(h.players)) if (name !== h.hero) assert.ok(!text.includes(name), name);
});
