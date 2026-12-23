// Why one action is better than the others, in plain words. Every number comes from the solved spot: how often a hand wins,
// the price of a call, and what the other player does with each hand after a bet. Nothing here is a general rule of thumb.
import { categoryOf, evalHand } from './poker.js';

const RANK = ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'jack', 'queen', 'king', 'ace'];
const many = r => RANK[r] + (r === 4 ? 'es' : 's'), an = r => `${r === 12 || r === 6 ? 'an' : 'a'} ${RANK[r]}`;
const pc = x => `${Math.round(x * 100)}%`, bb = x => `${+Math.abs(x).toFixed(2)} bb`, cap = s => s[0].toUpperCase() + s.slice(1);
const win = (x, word) => (x < 0.01 ? 'you almost never win' : x > 0.99 ? 'you nearly always win' : `you ${word} ${pc(x)} of the time`);
const join = l => (l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0] || '');
const isBet = a => ['bet', 'raise', 'allin'].includes(a.kind);
// Which actions are good: those worth about as much as the best one, and those the solver often takes itself. A solve is only exact to
// about 1% of the pot, so without this a player who does what the solver does would sometimes be told it is a mistake.
const near = pot => Math.max(0.05, 0.015 * pot);
export function goodChoices(ev, mix, pot) {
  const max = Math.max(...ev), good = ev.map((v, i) => v >= max - near(pot) || (!!mix && mix[i] >= 0.25)), best = bestOf(ev, mix, good);
  return ev.map((v, i) => good[i] || v >= ev[best]);                    // so a choice that is not good is always worth less than the best one
}
// The best action: of the good ones, the one the solver takes most. If it hardly takes any, the one worth most.
function bestOf(ev, mix, good) {
  const ids = [...ev.keys()], liked = mix ? ids.filter(i => good[i] && mix[i] > 0.05) : [];
  return liked.length ? most(liked, i => mix[i]) : most(ids, i => ev[i]);
}
const most = (list, by) => list.reduce((m, i) => (m == null || by(i) > by(m) ? i : m), null);

function straight(ranks) { const has = r => ranks.includes(r === -1 ? 12 : r); for (let top = 12; top >= 3; top--) if ([0, 1, 2, 3, 4].every(k => has(top - k))) return true; return false; }
// What two cards make on a board, e.g. "top pair of kings with a queen kicker, and a flush draw"
export function handText(hand, board) {
  const rank = c => c >> 2, all = [...hand, ...board], cat = categoryOf(evalHand(all)), on = board.map(rank), high = [...new Set(on)].sort((a, b) => b - a);
  const [a, b] = hand.map(rank).sort((x, y) => y - x), count = r => on.filter(x => x === r).length, pocket = a === b, hit = [a, b].filter(r => count(r)), plays = board.length === 5 && evalHand(board) === evalHand(all);
  const draws = [];
  if (board.length < 5 && cat < 4) {
    if ([0, 1, 2, 3].some(s => all.filter(c => (c & 3) === s).length === 4 && hand.some(c => (c & 3) === s))) draws.push('a flush draw');
    const outs = RANK.filter((_, r) => straight([...all.map(rank), r]) && !straight([...on, r])).length;
    if (outs) draws.push(outs > 1 ? 'an open straight draw' : 'a gutshot straight draw');
  }
  if (cat === 0) { const more = [...(b > high[0] ? ['two cards higher than the board'] : []), ...draws]; return (a === 12 ? 'only ace high' : 'no pair') + (more.length ? `, but ${join(more)}` : ''); }
  let made;
  if (cat === 1 && pocket) made = `${a > high[0] ? 'a pocket pair higher than the board' : a < high.at(-1) ? 'a pocket pair lower than the board' : 'a pocket pair in the middle of the board'} (${many(a)})`;
  else if (cat === 1 && hit.length) { const m = hit[0], i = high.indexOf(m); made = `${i === 0 ? 'top' : i === high.length - 1 ? 'bottom' : i === 1 ? 'second' : 'third'} pair of ${many(m)} with ${an(m === a ? b : a)} kicker`; }
  else if (cat === 1) made = `no pair of your own, only the pair on the board${a === 12 ? ', and ace high' : ''}`;
  else if (plays) made = `nothing better than the ${['', '', 'two pair', 'three of a kind', 'straight', 'flush', 'full house', 'four of a kind', 'straight flush'][cat]} on the board`;
  else if (cat === 2) made = pocket ? `a pocket pair (${many(a)}) and a pair on the board` : hit.length === 2 && high.length === on.length ? 'two pair with both your cards' : hit.length ? `a pair of ${many(hit[0])} and a pair on the board` : 'only the two pair on the board';
  else if (cat === 3) made = pocket ? `a set of ${many(a)}` : hit.length ? `three ${many(hit.find(r => count(r) === 2) ?? hit[0])}` : 'only the three of a kind on the board';
  else made = ['a straight', 'a flush', 'a full house', 'four of a kind', 'a straight flush'][cat - 4];
  return made + (draws.length ? `, and ${join(draws)}` : '');
}

// What the other player does after an action. rep: the solver's report on their decision. wins: Map of their hand -> how often it
// beats ours. Hands that share a card with ours are impossible. winFold, winStay: how often we win against the hands that fold, and the rest.
export function reply(rep, hand, wins) {
  let all = 0, fold = 0, stay = 0, bets = 0, wf = 0, ws = 0;
  for (const h of rep.hands) {
    const w = h.weight, lose = wins.get(h.combo); if (!(w > 0) || !Number.isFinite(lose) || h.combo.match(/../g).some(c => hand.includes(c))) continue;
    all += w;
    rep.actions.forEach((a, i) => { const x = w * h.strat[i]; if (a.kind === 'fold') { fold += x; wf += x * (1 - lose); } else { stay += x; ws += x * (1 - lose); } if (isBet(a)) bets += x; });
  }
  return { fold: fold / all, bets: bets / all, winFold: wf / fold, winStay: ws / stay };
}

// hand, board: cards. them: "the button". pot, call: bb before the decision, and the price of a call (0 if there is no bet).
// last: no more betting after a call. actions: { kind, amt, label }. mix: how often the solver takes each one, or null if it never
// gets here with this hand. ev: what each one makes from here on (folding = 0). wins: how often the hand wins against everything
// they can have. after: reply() for each action that has one. chosen: the action that was taken.
// Returns the best action, others that are as good, whether the chosen one was wrong, what it lost, and the reasons as sentences.
export function explain({ hand, board, them, pot, call, last, actions, mix, ev, wins, after, chosen }) {
  const Them = cap(them), river = board.length === 5, ids = [...actions.keys()], good = goodChoices(ev, mix, pot), fine = i => good[i], best = bestOf(ev, mix, good), kind = k => ids.find(i => actions[i].kind === k);
  const also = ids.filter(i => i !== best && fine(i) && (!mix || mix[i] >= 0.1)), wrong = !fine(chosen);
  const bets = ids.filter(i => isBet(actions[i]) && after[i]), betting = isBet(actions[best]), lead = i => ev[best] - ev[i], raise = call > 0, word = raise ? 'raise' : 'bet';
  // the bet to compare with: the one that was made, or else the best other one
  const rival = wrong && bets.includes(chosen) ? chosen : most(bets.filter(i => i !== best), i => ev[i]), R = rival == null ? null : after[rival];
  const out = [`You have ${handText(hand, board)}. It wins ${pc(wins)} of the time against the hands ${them} can have here.`];

  if (raise) {
    const need = call / (pot + call), c = kind('call'), even = fine(c) && fine(kind('fold')) && Math.abs(ev[c]) <= near(pot), more = wins >= need, just = pc(wins) === pc(need) ? 'just ' : '';
    out.push(`A call costs ${bb(call)} and makes the pot ${bb(pot + call)}, so it has to win at least ${pc(need)} of the time.`);
    if (betting) { /* the raise is explained below */ }
    else if (even && last) out.push('That is right at the limit, so calling and folding are worth about the same.');
    else if (even) out.push(`Your hand wins ${just}${more ? 'more' : 'less'} often than that, but there is more betting to come. With that counted, calling and folding are worth about the same.`);
    else if (ev[c] < 0) out.push(more ? `It looks like your hand wins often enough, but there is more betting to come, and you will often have to give up later. With that counted, a call loses ${bb(ev[c])} on average.` : `Your hand wins ${just}less often than that, so a call loses ${bb(ev[c])} on average.`);
    else out.push(more ? `Your hand wins ${just}more often than that. A call makes ${bb(ev[c])} more than folding.` : `Your hand wins ${just}less often than that right now, but the next cards and bets can still bring you more. With that counted, a call makes ${bb(ev[c])} more than folding.`);
  }
  if (betting && after[best]) {
    const A = after[best], amt = actions[best].amt, need = amt / (pot + amt), other = most(ids.filter(i => !isBet(actions[i])), i => ev[i]);
    if (A.winStay >= 0.5) out.push(`This ${word} is for value: ${win(A.winStay, 'still win')} against the hands that don't fold, so worse hands pay you.`);
    else if (wins >= 0.35 && !river) out.push(`${Them} folds ${pc(A.fold)} of the time.${1 - A.winFold >= 0.2 ? ` Those hands would still have won ${pc(1 - A.winFold)} of the time with more cards to come, so it is good for you that they fold.` : ''} When ${them} doesn't fold, ${win(A.winStay, 'still win')}${A.winStay >= 0.4 ? ', so enough worse hands pay you' : ''}.`);
    else if (!river || 1 - A.winFold >= 0.25) out.push(`This ${word} is a bluff: ${them} folds ${pc(A.fold)} of the time${river ? `, and ${pc(1 - A.winFold)} of those hands would have beaten you` : A.fold > need && !raise ? `, and a bet of this size already pays for itself at ${pc(need)}` : ''}. When ${them} doesn't fold, ${win(A.winStay, 'still win')}.`);
    else out.push(`${Them} folds ${pc(A.fold)} of the time, and ${win(A.winStay, 'win')} against the hands that stay.`);
    if (!fine(other)) out.push(`It makes ${bb(lead(other))} more than ${{ check: 'checking', call: 'calling', fold: 'folding' }[actions[other].kind]}.`);
    if (R && !fine(rival)) {
      const bigger = actions[rival].amt > amt, cost = actions[rival].amt / (pot + actions[rival].amt), one = bets.filter(i => i !== best && actions[i].amt > amt === bigger).length === 1;
      const less = `${one ? `A ${bigger ? 'bigger' : 'smaller'} ${word}` : actions[rival].label} makes ${bb(lead(rival))} less`; // with two bigger bets, say which one
      if (bigger) out.push(R.fold > A.fold + 0.02 && R.winStay < A.winStay - 0.01 ? `${less}: ${them} then folds ${pc(R.fold)} of the time instead of ${pc(A.fold)}, and ${win(R.winStay, 'win only')} against the hands that stay.` : A.winStay < 0.5 && !raise && R.fold < cost ? `${less}: it has to work ${pc(cost)} of the time, and ${them} folds only ${pc(R.fold)}.` : `${less}.`);
      else out.push(A.winStay >= 0.5 ? `${less}: worse hands would pay you less.` : R.fold < A.fold - 0.02 ? `${less}: ${them} then folds only ${pc(R.fold)} of the time instead of ${pc(A.fold)}.` : `${less}.`);
    }
  } else if (R && actions[best].kind !== 'fold' && (also.length ? !fine(rival) : lead(rival) > 0.005)) {       // checking or calling is best: what is wrong with a bet?
    const amt = actions[rival].amt, need = amt / (pot + amt), free = after[best]?.bets, less = `${bets.length > 1 ? actions[rival].label : `A ${word}`} makes ${bb(lead(rival))} less`;
    if (R.winStay >= 0.5) out.push(`Your hand is strong enough to ${word}, but that makes ${bb(lead(rival))} less. ${free > 0.2 ? `When you check, ${them} bets ${pc(free)} of the time, and puts money in for you.` : `${Them} would fold ${pc(R.fold)} of the time, and you want to keep those hands in.`}`);
    else if (R.winFold >= 0.6) out.push(`${less}: mostly worse hands fold (${win(R.winFold, 'win')} against them), and better hands stay (${win(R.winStay, 'win only')} against those).`);
    else if (!raise && R.fold < need) out.push(`${less}: a bluff of this size has to work ${pc(need)} of the time, and ${them} folds only ${pc(R.fold)}.`);
    else out.push(`${less}: ${them} folds ${pc(R.fold)} of the time, but ${win(R.winStay, 'win only')} against the hands that stay.`);
  } else if (R && actions[best].kind === 'fold' && wrong && chosen === rival) {
    out.push(`A raise loses ${bb(ev[rival])}: ${them} folds ${pc(R.fold)} of the time, but ${win(R.winStay, 'win only')} against the hands that stay.`);
  }
  if (wrong && actions[chosen].kind === 'fold' && betting) out.push(`Folding gives up the ${bb(lead(chosen))} that this hand makes on average.`);
  if (wrong && actions[chosen].kind === 'call' && betting) out.push(`After a call, ${them} stays in with every hand and the pot is smaller.`);
  if (out.length === 1 && !also.length) out.push('Every choice is worth about the same here.');
  if (also.length) {
    const list = [best, ...also], names = join(list.map(i => actions[i].label)), all = also.length > 1 ? 'all of them' : 'both', gap = Math.max(...list.map(i => ev[i])) - Math.min(...list.map(i => ev[i]));
    if (gap > near(pot)) out.push(`${names} are ${also.length > 1 ? 'all' : 'both'} good here: the solver plays ${all}. The difference of ${bb(gap)} between them is not certain, because the solve is not exact.`);
    else out.push(`${names} are almost equally good here${mix ? `, so the solver plays ${all}. That makes it hard for ${them} to guess your hand` : ''}.`);
  }
  if (!wrong && chosen !== best && !also.includes(chosen)) out.push(`${actions[chosen].label} is rare here, but it costs you almost nothing.`);
  return { best, also, wrong, loss: wrong ? lead(chosen) : 0, points: out };
}
