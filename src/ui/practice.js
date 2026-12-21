// Practice: play turn or river spots against the solver and see the EV cost of each decision.
import { parseRange, cardStr, COMBOS, evalHand, CATEGORY, categoryOf } from '../engine/poker.js';
import { SolverClient } from '../solver/client.js';
import { $, $$, esc, num, cardHTML } from './common.js';
import { local } from '../storage.js';

const BB_DEFEND = '22-99, A2s-AJs, K2s-KJs, Q5s-QJs, J7s+, T7s+, 97s+, 86s+, 75s+, 64s+, 54s, A2o-AJo, K9o-KJo, QTo+, JTo, T9o';
const BTN_OPEN = '22+, A2s+, K2s+, Q4s+, J6s+, T6s+, 96s+, 85s+, 74s+, 64s+, 53s+, 43s, A2o+, K8o+, Q9o+, J9o+, T9o';
const SIZES = {
  river: { oopBets: [50, 100], ipBets: [50, 100], raises: [60], maxRaises: 1, addAllIn: false },
  turn: { oopBets: [50], ipBets: [50, 100], raises: [], maxRaises: 0, addAllIn: false },
};
const NAMES = ['Big blind', 'Button'];
const CORES = Math.max(1, Math.min(16, (navigator.hardwareConcurrency || 4) - 1));
let client = null, street = 'river', G = null, busy = false;
const totals = local.get('practice', { n: 0, loss: 0 });

export function initPractice() {
  $$('#v-practice .seg button').forEach(b => b.onclick = () => { street = b.dataset.street; $$('#v-practice .seg button').forEach(x => x.setAttribute('aria-pressed', x === b)); });
  $('#prDeal').onclick = deal;
  $('#prReset').onclick = () => { totals.n = 0; totals.loss = 0; saveTotals(); };
  saveTotals();
}
function saveTotals() {
  local.set('practice', totals);
  $('#prN').textContent = totals.n; $('#prLoss').textContent = totals.loss.toFixed(2);
  $('#prAvg').textContent = totals.n ? (totals.loss / totals.n).toFixed(2) : '–';
}
const rnd = n => Math.floor(Math.random() * n);
function sample(weights, dead) {
  let tot = 0; const ok = [];
  for (let i = 0; i < 1326; i++) { const [a, b] = COMBOS[i]; if (weights[i] > 0 && !dead.includes(a) && !dead.includes(b)) { ok.push(i); tot += weights[i]; } }
  let x = Math.random() * tot;
  for (const i of ok) { x -= weights[i]; if (x <= 0) return COMBOS[i]; }
  return COMBOS[ok[ok.length - 1]];
}
const sameCombo = (combo, cards) => { const s = combo.match(/../g); return s.includes(cardStr(cards[0])) && s.includes(cardStr(cards[1])); };

async function deal() {
  if (busy) return;
  busy = true; $('#prDeal').disabled = true;
  const deck = [...Array(52).keys()];
  const nb = street === 'river' ? 5 : 4, board = [];
  while (board.length < nb) { const c = deck.splice(rnd(deck.length), 1)[0]; board.push(c); }
  const w = [parseRange(BB_DEFEND), parseRange(BTN_OPEN)];
  const seat = $('#prSeat').value === 'r' ? rnd(2) : +$('#prSeat').value;
  const hero = sample(w[seat], board), villain = sample(w[1 - seat], [...board, ...hero]);
  G = { board, seat, hands: seat === 0 ? [hero, villain] : [villain, hero], hero, villain, path: [], pot: 5.5, log: [], loss: 0, decisions: 0, done: false };
  $('#prLog').innerHTML = ''; $('#prChoices').innerHTML = '';
  drawTable();
  fb('Solving this spot…', `${street === 'river' ? 'River' : 'Turn'} spot, ${NAMES[seat].toLowerCase()} seat. This takes a few seconds${street === 'turn' ? ' (turns take longer)' : ''}.`);
  client ??= new SolverClient();
  try {
    await client.solve({ board, pot: 5.5, stack: 97.5, ...SIZES[street], allInAt: 0.67 }, w,
      { threads: CORES, memLimit: 3000, maxSeconds: street === 'river' ? 20 : 60, target: 0.5, maxIters: 3000 },
      p => { if (p.phase === 'solve') fb('Solving this spot…', `${Number.isFinite(p.expl) ? p.expl.toFixed(2) + '% from perfect · ' : ''}${p.elapsed.toFixed(0)} s`); });
    await step();
  } catch (e) { fb('Something went wrong', e.message); }
  finally { busy = false; $('#prDeal').disabled = false; }
}

function drawTable(reveal = false) {
  $('#prInfo').innerHTML = `<span class="pill">You: ${NAMES[G.seat]}</span><span class="pill">${G.board.length === 5 ? 'River' : 'Turn'} · single-raised pot</span>`;
  $('#prVillain').innerHTML = `<span class="mute small" style="margin-right:6px">${NAMES[1 - G.seat]}</span>` + (reveal ? G.villain.map(c => cardHTML(cardStr(c))).join('') : cardHTML(null) + cardHTML(null));
  $('#prBoard').innerHTML = G.board.map(c => cardHTML(cardStr(c), 'lg')).join('');
  $('#prPot').textContent = `Pot ${num(G.pot, 1)} bb`;
  $('#prHero').innerHTML = G.hero.map(c => cardHTML(cardStr(c), 'lg')).join('');
}
function fb(title, text, cls = '') { $('#prFb').className = 'fb ' + cls; $('#prFb').innerHTML = `<h3>${esc(title)}</h3><p>${text}</p>`; }
function log(text, me = false) { G.log.push(text); $('#prLog').insertAdjacentHTML('beforeend', `<li class="${me ? 'me' : ''}">${text}</li>`); }

async function step() {
  for (;;) {
    const r = await client.report(G.path);
    G.pot = r.pot;
    if (r.type === 'chance') {
      const dead = [...r.board, ...G.hero, ...G.villain], cards = r.cards.filter(c => !dead.includes(c));
      const c = cards[rnd(cards.length)];
      G.path.push({ c }); G.board = [...r.board, c];
      log(`River: <b>${cardStr(c)}</b>`); drawTable(); continue;
    }
    if (r.type === 'fold' || r.type === 'show') return finish(r);
    const mine = r.player === G.seat, combo = mine ? G.hero : G.villain;
    const row = r.hands.find(h => sameCombo(h.combo, combo));
    if (!row) return fb('Something went wrong', 'That hand was not found in the solution.');
    if (!mine) {
      let x = Math.random(), a = 0;
      for (; a < row.strat.length - 1; a++) { x -= row.strat[a]; if (x <= 0) break; }
      G.path.push({ a }); G.lastAct = { who: 1 - G.seat, kind: r.actions[a].kind };
      log(`${NAMES[1 - G.seat]}: ${esc(r.actions[a].label)}`);
      continue;
    }
    return decide(r, row);
  }
}
function decide(r, row) {
  fb('Your move', 'Choose an action.');
  $('#prChoices').innerHTML = r.actions.map((a, i) => `<button type="button" class="${a.kind === 'fold' ? 'f' : a.kind === 'check' || a.kind === 'call' ? 'c' : 'a'}" data-a="${i}">${esc(a.label)}</button>`).join('');
  $$('#prChoices button').forEach(b => b.onclick = () => {
    const a = +b.dataset.a, ev = row.actEV, best = Math.max(...ev.filter(Number.isFinite)), loss = Math.max(0, best - ev[a]);
    G.loss += loss; G.decisions++; totals.n++; totals.loss += loss; saveTotals();
    const mix = r.actions.map((x, i) => row.strat[i] > 0.005 ? `${esc(x.label)} ${Math.round(row.strat[i] * 100)}%` : '').filter(Boolean).join(' · ');
    log(`You: ${esc(r.actions[a].label)} <span class="mute">· solver: ${mix} · ${loss < 0.005 ? 'no EV lost' : `lost ${loss.toFixed(2)} bb`}</span>`, true);
    fb(loss < 0.05 ? 'Good decision' : loss < 0.5 ? 'Small mistake' : 'Mistake',
      `The solver plays ${mix}. EV: ${r.actions.map((x, i) => `${esc(x.label)} ${num(ev[i])}`).join(' · ')} bb.`, loss < 0.05 ? 'ok' : 'bad');
    $('#prChoices').innerHTML = '';
    G.path.push({ a }); G.lastAct = { who: G.seat, kind: r.actions[a].kind };
    setTimeout(() => step(), 900);
  });
}
function finish(r) {
  drawTable(true);
  let result;
  if (r.type === 'fold') result = G.lastAct.who === G.seat ? 'You folded.' : `${NAMES[1 - G.seat]} folded. You win the pot.`;
  else {
    const h = evalHand([...G.hero, ...G.board]), v = evalHand([...G.villain, ...G.board]);
    result = `Showdown: your ${CATEGORY[categoryOf(h)].toLowerCase()} ${h > v ? 'wins' : h < v ? 'loses' : 'splits'}.`;
  }
  log(`<b>${result}</b> ${NAMES[1 - G.seat]} had ${G.villain.map(cardStr).join(' ')}.`);
  fb('Hand over', `${result} This hand: ${G.decisions} decision${G.decisions === 1 ? '' : 's'}, ${G.loss.toFixed(2)} bb of EV lost. Deal again for another spot.`, G.loss < 0.05 ? 'ok' : 'bad');
  $('#prChoices').innerHTML = '<button type="button" class="primary" id="prAgain">Deal another</button>';
  $('#prAgain').onclick = deal;
}
