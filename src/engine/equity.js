// Results of the equity calculator: a list for each player with { combo, cls, eq, share } for every hand.
// eq: how often the hand wins (a tie counts as half). share: how often it is dealt together with a hand of the other player.
import { COMBOS, CLASS_OF_COMBO, CLASS_NAMES } from './poker.js';
import { tables } from './pushfold.js';

// How often a list of hands wins in total. NaN if none of them can be dealt.
export function average(list) {
  let won = 0, all = 0;
  for (const h of list) if (h.share > 0) { won += h.share * h.eq; all += h.share; }
  return all > 0 ? won / all : NaN;
}

// Before the flop, from the table of the 169 hands against each other. weights: the 1326 combos of both players.
export function preflopEquity(weights) {
  const { EQ } = tables(), pairs = new Float64Array(169 * 169);           // how often each hand meets each other hand
  const live = weights.map(w => COMBOS.flatMap(([a, b], i) => (w[i] > 0 ? [[a, b, w[i], CLASS_OF_COMBO[i]]] : [])));
  for (const [a, b, w, i] of live[0]) for (const [c, d, v, j] of live[1]) if (a !== c && a !== d && b !== c && b !== d) pairs[i * 169 + j] += w * v;
  return live.map((hands, p) => [...new Set(hands.map(h => h[3]))].map(i => {
    let share = 0, won = 0;
    for (let j = 0; j < 169; j++) { const k = p ? pairs[j * 169 + i] : pairs[i * 169 + j]; share += k; won += k * EQ[i * 169 + j]; }
    return { combo: CLASS_NAMES[i], cls: i, eq: won / share, share };
  }));
}
