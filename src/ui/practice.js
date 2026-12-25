// Practice: play hands against the solver from the flop, turn or river. After each decision you see what it cost and why.
// The first question is there at once, and the spot is solved while you think. After that, any number of hands can be played on the
// same cards, and each step only looks up the result.
import { COMBOS, COMBO_INDEX, CATEGORY, categoryOf, cardStr, evalHand } from '../engine/poker.js';
import { explain, reply } from '../engine/explain.js';
import { drawHand, firstQuestion, rangeAfter } from '../engine/practice.js';
import { flopSpot } from '../engine/table.js';
import { SolverClient } from '../solver/client.js';
import { $, $$, esc, num, pct, cardHTML } from './common.js';
import { cost, findCard, solverSettings, spotJob } from './setup.js';
import { loadTable } from './table-file.js';
import { local } from '../storage.js';

const NAMES = ['Big blind', 'Button'], THEM = ['the big blind', 'the button'], STREETS = ['flop', 'turn', 'river'];
// Bet sizes per starting street: few, so that a decision is easy to remember. The big blind always checks the flop first, as it nearly always should.
const SIZES = {
  flop: { ob: ' / 75 / 75', ib: '33, 75, 150 / 75 / 75', rs: '60 / / ', mr: 1 },
  turn: { ob: '50, 100, 150', ib: '50, 100, 150', rs: '60', mr: 1 },
  river: { ob: '50, 100, 150', ib: '50, 100, 150', rs: '60', mr: 1 },
};
const FEWER = ['33, 75 / 75 / 75', '33 / 75 / 75'];                               // on the flop, for a small memory limit
const TARGET = 1, SECONDS = { flop: 150, turn: 60, river: 20 };                  // % of the pot away from perfect; the longest wait
let client = null, spot = null, G = null, S = null;                              // G: the hand. S: its spot, see newSpot
let street = local.get('practiceStreet', 'river');
const totals = local.get('practice', { n: 0, loss: 0 });

export function initPractice() {
  const buttons = $$('#v-practice .seg button'), press = () => buttons.forEach(x => x.setAttribute('aria-pressed', x.dataset.street === street));
  if (!SIZES[street]) street = 'river';
  buttons.forEach(b => b.onclick = () => { street = b.dataset.street; local.set('practiceStreet', street); press(); if (!G) ready(); });
  $('#prDeal').onclick = () => deal(true);
  $('#prReset').onclick = () => { totals.n = 0; totals.loss = 0; saveTotals(); };
  press(); ready(); saveTotals();
  const open = () => { if (location.hash === '#practice') { startSpot().catch(() => {}); findCard(); } };  // so that the first question doesn't have to wait for this
  addEventListener('hashchange', open); open();
}
function ready() {
  say('Ready', `Press "Deal a spot". ${{ flop: 'You start on the flop.', turn: 'The flop was checked by both players, and you start on the turn.', river: 'The flop and turn were checked by both players, and you start on the river.' }[street]} You can choose at once. The computer works out the answer while you think.`);
}
function saveTotals() {
  local.set('practice', totals);
  $('#prN').textContent = totals.n; $('#prLoss').textContent = totals.loss.toFixed(2);
  $('#prAvg').textContent = totals.n ? (totals.loss / totals.n).toFixed(2) : '–';
}
const rnd = n => Math.floor(Math.random() * n);
const holds = (combo, cards) => { const s = combo.match(/../g); return s.includes(cardStr(cards[0])) && s.includes(cardStr(cards[1])); };

// The hand everybody knows best: the button raises, the big blind calls. The ranges are the ones on the Solver page.
async function startSpot() {
  let n = await loadTable().then(t => t.root);
  for (const kind of ['fold', 'fold', 'fold', 'raise', 'fold', 'call']) n = n.children[n.actions.findIndex(a => a.kind === kind)];
  return (spot ??= flopSpot(n));
}
// New cards: { street, board, cfg, weights, seconds (a guess of the time), ready, done (a promise), part (0 to 1), elapsed }
async function newSpot(st) {
  const deck = [...Array(52).keys()], board = Array.from({ length: 3 + STREETS.indexOf(st) }, () => deck.splice(rnd(deck.length), 1)[0]);
  await Promise.all([startSpot(), findCard()]);
  const job = ib => spotJob({ ...spot, ...SIZES[st], ...(ib && { ib }), ai: false, board: board.map(cardStr) }), limit = solverSettings().memLimit * 1e6;
  let one = job(), sizes = 3, e = cost(one, sizes, TARGET);
  if (st === 'flop') for (const ib of FEWER) if (e.bytes > limit) e = cost(one = job(ib), --sizes, TARGET);
  return { street: st, board, ...one, seconds: Math.min(e.seconds, SECONDS[st]), ready: false, part: 0, elapsed: 0 };
}
// Solves a spot in the background
function solve(s) {
  client ??= new SolverClient(); let first = null;
  s.done = client.solve(s.cfg, s.weights, { ...solverSettings(), maxSeconds: SECONDS[s.street], target: TARGET, maxIters: 3000 }, p => {
    if (p.phase !== 'solve') return;
    s.elapsed = p.elapsed;
    if (Number.isFinite(p.expl)) { first ??= Math.max(p.expl, TARGET * 2); s.part = Math.min(1, Math.max(0, Math.log(first / p.expl) / Math.log(first / TARGET), p.elapsed / SECONDS[s.street])); }
    progress(s);
  }).then(() => { s.ready = true; progress(s); });
  s.done.catch(e => { if (S === s) failed(e); });
}
// Gives up a solve that nobody needs any more. The card stops at once. The processor would first finish its round, so its threads are ended.
function drop(s) {
  if (!s || s.ready) return;
  if (solverSettings().card) client?.stop(); else { client?.dispose(); client = null; }
}
const wait = s => (s < 90 ? `${Math.max(5, Math.round(s / 5) * 5)} seconds` : `${Math.round(s / 60)} minutes`);
// How far the solve is, under the question. A short solve is over before anyone needs to know about it.
function progress(s) {
  const el = $('#prWork'); if (!el || S !== s || !G) return;
  if (s.ready) { el.innerHTML = el.innerHTML && !G.early ? '<p class="mute small">The answer is ready.</p>' : ''; return; }
  if (!G.early && s.elapsed < 0.6 && s.seconds < 3) return;
  if (!$('#prProg')) el.innerHTML = '<div class="prog" style="margin:12px 0 8px"><span id="prProg"></span></div><p class="mute small" id="prStatus"></p>';
  $('#prProg').style.width = 100 * s.part + '%';
  $('#prStatus').textContent = `${G.early ? '' : 'The computer is working out the answer. You can already choose. '}${s.elapsed.toFixed(0)} s${s.elapsed < s.seconds && s.seconds > 5 ? ` of about ${wait(s.seconds)}` : ''}`;
}
function failed(e) { S = null; say('Something went wrong', esc(e.message)); choices('<button type="button" class="primary" data-go="new">Deal a new spot</button>'); }

// fresh: new cards on the table. Otherwise another hand on the same cards.
async function deal(fresh) {
  const g = G = { path: [], put: [0, 0], did: ['', ''], loss: 0, decisions: 0 };
  $('#prLog').innerHTML = ''; choices('');
  for (const id of ['#prInfo', '#prVillain', '#prPot', '#prHero']) $(id).innerHTML = '';
  try {
    if (fresh || !S) { drop(S); S = null; say('Dealing…', ''); const s = await newSpot(street); if (G !== g) return; S = s; }
    const { board, weights: w } = S, seat = $('#prSeat').value === 'r' ? rnd(2) : +$('#prSeat').value, hero = drawHand(w[seat], board);
    Object.assign(g, { street: S.street, board, seat, hero, pot: spot.pot });
    if (S.ready) { g.villain = drawHand(w[1 - seat], [...board, ...hero]); await step(g); } else { solve(S); ask(g, S); }
  } catch (e) { if (G === g) failed(e); }
}
// The first question of a spot that is not solved yet. What happened before it is already decided, so the other player gets their cards
// after the solve: a hand that plays like this.
function ask(g, s) {
  const q = firstQuestion(s.cfg, g.seat, g.hero);
  q.steps.forEach((x, i) => (x.card == null ? took(g, x.player, x.label, q.path[i].a) : dealt(g, x.board, x.card)));
  g.pot = q.pot; g.put = q.contrib;
  decide(g, q, async () => {
    await s.done; if (G !== g) return null;
    const range = await rangeAfter(q, g.seat, s.weights[1 - g.seat], path => client.report(path)), r = await client.report(q.path, 'br'), dead = [...r.board, ...g.hero];
    g.villain = drawHand(range, dead) || drawHand(s.weights[1 - g.seat], dead);
    return r;
  });
  progress(s);
}

// ---------------- what is on the table ----------------
function drawTable(reveal = false) {
  const t = 1 - G.seat, tag = p => (G.did[p] ? `<span class="pill">${esc(G.did[p])}</span>` : ''), who = name => `<span class="mute small" style="margin-right:6px">${name}</span>`;
  $('#prInfo').innerHTML = `<span class="pill">You: ${NAMES[G.seat]}</span><span class="pill">Button raised, big blind called</span>`;
  $('#prVillain').innerHTML = who(NAMES[t]) + (reveal ? G.villain.map(c => cardHTML(cardStr(c))).join('') : cardHTML(null) + cardHTML(null)) + tag(t);
  $('#prBoard').innerHTML = G.board.map(c => cardHTML(cardStr(c), 'lg')).join('');
  $('#prPot').textContent = `Pot ${num(G.pot, 1)} bb · ${num(spot.stack - Math.max(...G.put), 1)} bb behind`;
  $('#prHero').innerHTML = who('You') + G.hero.map(c => cardHTML(cardStr(c), 'lg')).join('') + tag(G.seat);
}
function say(title, html, cls = '') { $('#prFb').className = 'fb ' + cls; $('#prFb').innerHTML = `<h3>${esc(title)}</h3><p>${html}</p><div id="prWork"></div>`; }
function choices(html) {
  $('#prChoices').innerHTML = html;
  $$('#prChoices [data-go]').forEach(b => b.onclick = () => deal(b.dataset.go === 'new'));
}
function log(html, me = false) { $('#prLog').insertAdjacentHTML('beforeend', `<li class="${me ? 'me' : ''}">${html}</li>`); }

// ---------------- playing the hand ----------------
// Plays on until it is your turn or the hand is over. g: the hand this belongs to; it stops when another one was dealt.
async function step(g) {
  for (;;) {
    const r = await client.report(g.path, 'br'); if (G !== g) return;
    g.pot = r.pot; g.put = r.contrib;
    if (r.type === 'chance') {
      const dead = [...r.board, ...g.hero, ...g.villain], cards = r.cards.filter(c => !dead.includes(c));
      dealt(g, r.board, cards[rnd(cards.length)], r.allin); drawTable(); continue;
    }
    if (r.type === 'fold' || r.type === 'show') return finish(g, r);
    const mine = r.player === g.seat;
    if (mine && r.actions.length > 1) return decide(g, r, async () => r);
    const { strat } = rowOf(r, mine ? g.hero : g.villain);
    let a = 0, x = Math.random(); for (; a < strat.length - 1; a++) { x -= strat[a]; if (x <= 0) break; }
    took(g, r.player, r.actions[a].label, a);
  }
}
function rowOf(r, cards) { const row = r.hands.find(h => holds(h.combo, cards)); if (!row) throw new Error('That hand was not found in the solution.'); return row; }
function take(g, player, label, a) { g.path.push({ a }); g.did[player] = label; g.last = player; }
// An action that is not a choice of yours, and a new card: on the table and in the list
function took(g, player, label, a) {
  take(g, player, label, a); const mine = player === g.seat;
  log(mine ? `You: ${esc(label)} <span class="mute">· the big blind always checks the flop first here</span>` : `${NAMES[player]}: ${esc(label)}`, mine);
}
function dealt(g, before, card, allin) {
  g.path.push({ c: card }); g.board = [...before, card]; if (!allin) g.did = ['', ''];
  log(`${before.length === 3 ? 'Turn' : 'River'}: <b>${cardStr(card)}</b>`);
}

// What the other player does after each action that is not the end of the betting, for the explanation. It is worked out while you think.
async function ahead(g, r) {
  const next = await Promise.all(r.actions.map((a, i) => (a.ends || a.kind === 'fold' || a.kind === 'call' ? null : client.report([...g.path, { a: i }]))));
  const theirs = next.find(x => x?.type === 'player'); if (!theirs) return r.actions.map(() => null);
  const only = new Float64Array(1326), other = new Float64Array(1326), at = new Map(COMBOS.map(([a, b], i) => [cardStr(a) + cardStr(b), i]));
  only[COMBO_INDEX[g.hero[0] * 52 + g.hero[1]]] = 1; for (const h of theirs.hands) other[at.get(h.combo)] = h.weight;
  const eq = await client.equity(r.board, [only, other]), wins = new Map(eq[1].map(h => [h.combo, h.eq])), hand = g.hero.map(cardStr);
  return next.map(x => (x?.type === 'player' ? reply(x, hand, wins) : null));
}
// Asks for your choice. q: the decision, from the tree or from a report. get: gives the solver's report on it, after the solve if need be.
function decide(g, q, get) {
  const other = 1 - g.seat, call = q.contrib[other] - q.contrib[g.seat], answer = get().then(async r => r && { r, row: rowOf(r, g.hero), after: await ahead(g, r) }); answer.catch(() => {});  // an error is shown once an action is chosen
  drawTable();
  say('Your move', call > 0 ? `${NAMES[other]}: ${esc(g.did[other])}. A call costs ${num(call)} bb.` : g.did[other] ? `${NAMES[other]} checked.` : 'You act first.');
  choices(q.actions.map((a, i) => `<button type="button" class="${a.kind === 'fold' ? 'f' : a.kind === 'check' || a.kind === 'call' ? 'c' : 'a'}" data-a="${i}">${esc(a.label)}${a.kind === 'bet' ? `<small>${pct(a.amt / q.pot, 0)} of the pot</small>` : ''}</button>`).join(''));
  $$('#prChoices button').forEach(b => b.onclick = async () => {
    const chosen = +b.dataset.a, s = S; $$('#prChoices button').forEach(x => { x.disabled = true; x.setAttribute('aria-pressed', x === b); });
    if (!s.ready) { g.early = true; say(`You chose ${q.actions[chosen].label}`, 'The computer is still working out the answer. It will show up here.'); progress(s); }
    try {
      const found = await answer; g.early = false; if (G !== g) return;
      const { r, row, after } = found, known = row.weight > 1e-3 * s.weights[g.seat][COMBO_INDEX[g.hero[0] * 52 + g.hero[1]]]; // not after a step the solver never takes
      const x = explain({ hand: g.hero, board: r.board, them: THEM[other], pot: r.pot, call, last: r.board.length === 5 || Math.max(...r.contrib) > spot.stack - 1e-6, actions: r.actions, mix: known ? row.strat : null,
        ev: row.actEV.map(v => v + r.contrib[g.seat]), wins: row.equity, after, chosen });
      g.loss += x.loss; g.decisions++; totals.n++; totals.loss += x.loss; saveTotals();
      take(g, g.seat, r.actions[chosen].label, chosen); drawTable(); judge(g, r, row, x, chosen, known);
    } catch (e) { if (G === g) failed(e); }
  });
}
const worth = v => num(Math.abs(v) < 0.005 ? 0 : v);                              // no "−0.00"
// Shows how good the decision was, what every action is worth, and why
function judge(g, r, row, x, chosen, known) {
  const label = i => esc(r.actions[i].label), title = !x.wrong ? (chosen === x.best ? 'Best choice' : 'Good choice') : x.loss < Math.max(0.5, 0.1 * r.pot) ? 'Small mistake' : 'Mistake';
  const lost = x.wrong ? `You lost ${num(x.loss)} bb. The best choice was <b>${label(x.best)}</b>.` : 'You lost nothing.', cls = x.wrong ? 'bad' : 'ok';
  const all = r.hands.reduce((s, h) => s + h.weight, 0), often = r.actions.map((_, i) => r.hands.reduce((s, h) => s + h.weight * h.strat[i], 0) / all), eq = r.hands.reduce((s, h) => s + (Number.isFinite(h.equity) ? h.weight * h.equity : 0), 0) / all;
  const table = `<table><thead><tr><th>Choice</th><th>Solver plays</th><th>Makes</th></tr></thead><tbody>${r.actions.map((a, i) => `<tr class="${i === x.best ? 'best' : ''}"><td>${label(i)}${i === chosen ? ' <span class="mute">(you)</span>' : ''}</td><td>${known ? pct(row.strat[i], 0) : '–'}</td><td>${worth(row.actEV[i] + r.contrib[g.seat])} bb</td></tr>`).join('')}</tbody></table>`;
  const why = `<h4>Why?</h4><ul>${x.points.map(p => `<li>${esc(p)}</li>`).join('')}</ul>`;
  const range = all > 0.5 ? `<p class="mute small">With all the hands you can have here, the solver plays: ${r.actions.map((a, i) => `${label(i)} ${pct(often[i], 0)}`).join(' · ')}. Together they win ${pct(eq, 0)} of the time.</p>` : '';
  say(title, `${lost}</p>${table}${why}${range}<p class="mute small">"Makes" is what the choice wins on average from here on, and folding is 0. How often a hand wins is counted as if nobody bets again. Small differences don't count, because the solve is not exact.`, cls);
  log(`<details><summary>You: ${label(chosen)} <span class="mute">· ${x.wrong ? `lost ${num(x.loss)} bb, best was ${label(x.best)}` : 'good'}</span></summary>${why}</details>`, true);
  choices('<button type="button" class="primary" id="prNext">Next</button>');
  $('#prNext').onclick = async e => { e.target.disabled = true; choices(''); say('…', ''); try { await step(g); } catch (err) { if (G === g) failed(err); } };
  $('#prNext').focus({ preventScroll: true });
}
function finish(g, r) {
  drawTable(true);
  let result;
  if (r.type === 'fold') result = g.last === g.seat ? 'You folded.' : `${NAMES[1 - g.seat]} folded. You win the pot.`;
  else {
    const h = evalHand([...g.hero, ...g.board]), v = evalHand([...g.villain, ...g.board]);
    result = `Showdown: your ${CATEGORY[categoryOf(h)].toLowerCase()} ${h > v ? 'wins' : h < v ? 'loses' : 'splits the pot'}.`;
  }
  log(`<b>${result}</b> ${NAMES[1 - g.seat]} had ${g.villain.map(cardStr).join(' ')}.`);
  say('Hand over', `${result} ${g.decisions ? `You made ${g.decisions} decision${g.decisions === 1 ? '' : 's'} and lost ${num(g.loss)} bb with them.` : 'You had no decision to make.'} Click a decision in the list to read why again.`, g.loss ? 'bad' : 'ok');
  choices(`<button type="button" class="primary" data-go="same">New hand, same ${g.street}</button><button type="button" class="ghost" data-go="new">New ${g.street === street ? g.street : 'spot'}</button>`);
  $('#prChoices button').focus({ preventScroll: true });
}
