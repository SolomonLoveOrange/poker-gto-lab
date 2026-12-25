// Practice: the first question of a new spot, ready before the spot is solved.
import { COMBOS, COMBO_INDEX, parseCards } from './poker.js';
import { makeBuilder } from './postflop.js';

// If the other player acts before you, they have to do something before the solver knows what it would do. So the first action is drawn
// by how often the solver takes it on random boards: check, then the bets from small to big. 3 cards: the button on the flop, after a
// check. 4 or 5 cards: the big blind. After the solve they get a hand that really takes this action (rangeAfter). See docs/how-it-works.md.
export const USUAL = { 3: [0.545, 0.19, 0.11, 0.155], 4: [0.917, 0.053, 0.018, 0.012], 5: [0.759, 0.199, 0.031, 0.011] };

// A hand by its weight, without the dead cards
export function drawHand(weights, dead, random = Math.random) {
  const ok = []; let all = 0;
  COMBOS.forEach(([a, b], i) => { if (weights[i] > 0 && !dead.includes(a) && !dead.includes(b)) { ok.push(i); all += weights[i]; } });
  let x = random() * all;
  for (const i of ok) { x -= weights[i]; if (x <= 0) return COMBOS[i]; }
  return COMBOS[ok.at(-1)];                                                       // undefined if no hand is left
}

// Plays from the start of the spot to your first real choice. seat: 0 or 1, hero: your two cards.
// steps: what happened, { player, label, choices } or { card, board } (the board before it). path: the same for the solver's reports.
// The rest is the decision, in the words of a report: actions, contrib, pot, board.
export function firstQuestion(cfg, seat, hero, random = Math.random) {
  const tree = makeBuilder(cfg, { split: 'all' }), usual = USUAL[cfg.board.length], path = [], steps = []; let n = tree.root();
  while (n.type === 'chance' || n.player !== seat || n.actions.length < 2) {
    if (n.type === 'chance') {
      const cards = n.cards.filter(c => !hero.includes(c)), card = cards[Math.floor(random() * cards.length)];
      steps.push({ card, board: n.board }); path.push({ c: card }); n = tree.child(n, card);
    } else {
      const choices = n.actions.length; let a = 0; for (let x = random(); a < choices - 1; a++) { x -= usual[a]; if (x < 0) break; } // with fewer sizes, the biggest one gets the rest
      steps.push({ player: n.player, label: n.actions[a].label, choices }); path.push({ a }); n = n.children[a];
    }
  }
  return { steps, path, actions: n.actions, contrib: n.contrib, pot: cfg.pot + n.contrib.reduce((a, b) => a + b, 0), board: n.board };
}

// The other player's range at this question: their hands by how often each one takes the actions they took. report(path): the solver's report.
export async function rangeAfter({ steps, path }, seat, weights, report) {
  let range = weights;
  for (const [i, s] of steps.entries()) {
    if (s.choices > 1 && s.player !== seat) {
      const { hands } = await report(path.slice(0, i)); range = new Float64Array(1326);
      for (const h of hands) { const [a, b] = parseCards(h.combo); range[COMBO_INDEX[a * 52 + b]] = h.weight * h.strat[path[i].a]; }
    }
  }
  return range;
}
