// Suits that play the same. On K♥7♥2♣ nothing changes if spades and diamonds swap places, so the turn cards 5♠ and 5♦ have the
// same solution with the suits of the hands swapped. Solving one of them is enough.
import { COMBO_INDEX } from './poker.js';

const ORDERS = [];
(function next(o) { if (o.length === 4) ORDERS.push(o); else for (let s = 0; s < 4; s++) if (!o.includes(s)) next([...o, s]); })([]);
export const moveCard = (o, c) => (c & ~3) | o[c & 3];

// The swaps that change neither the board nor the ranges. H: the hands of both players (see makeHands).
// Each swap: { order, hands }, where hands[p][h] is the hand of player p that h turns into. The first one changes nothing.
export function swaps(board, H, use = true) {
  const at = H.map(x => { const m = new Int32Array(1326).fill(-1); x.idx.forEach((ci, h) => { m[ci] = h; }); return m; }), out = [];
  for (const order of ORDERS) {
    if (!board.every(c => board.includes(moveCard(order, c)))) continue;
    const hands = H.map((x, p) => Int32Array.from(x.idx, (_, h) => at[p][COMBO_INDEX[moveCard(order, x.c1[h]) * 52 + moveCard(order, x.c2[h])]]));
    if (hands.every((m, p) => m.every((k, h) => k >= 0 && H[p].w[k] === H[p].w[h]))) out.push({ order, hands });
    if (!use) break;                                                      // the first order is the one that changes nothing
  }
  return out;
}
// Deals one card: every card with the card that is solved for it, and the swap that turns one into the other
export function dealt(cards, list) {
  return cards.map(card => { let best = card, swap = list[0]; for (const s of list) { const c = moveCard(s.order, card); if (c < best) { best = c; swap = s; } } return { card, solve: best, swap }; });
}
// The swaps that are left once this card is on the board
export const after = (list, card) => list.filter(s => moveCard(s.order, card) === card);
