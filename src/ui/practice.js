// Practice: play hands against the solver from the flop, turn or river. After each decision you see what it cost and why.
// The spot is solved once. Then any number of hands can be played on the same cards, and each step only looks up the result.
import { COMBOS, CATEGORY, categoryOf, cardStr, evalHand } from '../engine/poker.js';
import { explain, reply } from '../engine/explain.js';
import { flopSpot } from '../engine/table.js';
import { SolverClient } from '../solver/client.js';
import { $, $$, esc, num, pct, cardHTML } from './common.js';
import { gb, solveSeconds, solverSettings, speed, spotJob } from './setup.js';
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
let client = null, spot = null, G = null, busy = false;
let street = local.get('practiceStreet', 'river'), solved = null;                // solved: { street, board, weights }
const totals = local.get('practice', { n: 0, loss: 0 });

export function initPractice() {
  const buttons = $$('#v-practice .seg button'), press = () => buttons.forEach(x => x.setAttribute('aria-pressed', x.dataset.street === street));
  if (!SIZES[street]) street = 'river';
  buttons.forEach(b => b.onclick = () => { street = b.dataset.street; local.set('practiceStreet', street); press(); if (!busy && !G) ready(); });
  $('#prDeal').onclick = () => deal(true);
  $('#prReset').onclick = () => { totals.n = 0; totals.loss = 0; saveTotals(); };
  press(); ready(); saveTotals();
}
function ready() {
  say('Ready', { flop: 'Press "Deal a spot". The first hand on a new flop takes a while, because your computer solves it to the river. After that you can play as many hands as you like on that flop without waiting.',
    turn: 'Press "Deal a spot". The flop was checked by both players, and you start on the turn.', river: 'Press "Deal a spot". The flop and turn were checked by both players, and you start on the river.' }[street]);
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
const holds = (combo, cards) => { const s = combo.match(/../g); return s.includes(cardStr(cards[0])) && s.includes(cardStr(cards[1])); };

// The hand everybody knows best: the button raises, the big blind calls. The ranges are the ones on the Solver page.
async function startSpot() {
  let n = await loadTable().then(t => t.root);
  for (const kind of ['fold', 'fold', 'fold', 'raise', 'fold', 'call']) n = n.children[n.actions.findIndex(a => a.kind === kind)];
  return flopSpot(n);
}
async function solve(st) {
  const deck = [...Array(52).keys()], board = Array.from({ length: 3 + STREETS.indexOf(st) }, () => deck.splice(rnd(deck.length), 1)[0]);
  spot ??= await startSpot();
  const job = ib => spotJob({ ...spot, ...SIZES[st], ...(ib && { ib }), ai: false, board: board.map(cardStr) }), set = solverSettings();
  client ??= new SolverClient();
  let { cfg, weights } = job(), e = await client.estimate(cfg, weights), sizes = 3, first = null;
  if (st === 'flop') for (const ib of FEWER) if (e.bytes > set.memLimit * 1e6) { ({ cfg, weights } = job(ib)); e = await client.estimate(cfg, weights); sizes--; }
  const about = st === 'flop' ? `This takes about ${wait(Math.min(solveSeconds(e.bytes, TARGET, speed(), sizes), SECONDS.flop))} and ${gb(e.bytes)} of memory. Then you can play many hands on this flop without waiting.` : 'This takes a few seconds.';
  $('#prBoard').innerHTML = board.map(c => cardHTML(cardStr(c), 'lg')).join('');
  say(`Solving this ${st}…`, `${about}</p><div class="prog" style="margin:12px 0 8px"><span id="prProg"></span></div><p class="mute small" id="prStatus">Getting ready…`);
  await client.solve(cfg, weights, { threads: set.threads, memLimit: set.memLimit, maxSeconds: SECONDS[st], target: TARGET, maxIters: 3000 }, p => {
    if (!$('#prProg') || p.phase !== 'solve') return;
    if (Number.isFinite(p.expl)) { first ??= Math.max(p.expl, TARGET * 2); $('#prProg').style.width = 100 * Math.min(1, Math.max(0, Math.log(first / p.expl) / Math.log(first / TARGET), p.elapsed / SECONDS[st])) + '%'; }
    $('#prStatus').textContent = `${Number.isFinite(p.expl) ? `${p.expl.toFixed(1)}% from perfect · ` : ''}${p.elapsed.toFixed(0)} s`;
  });
  solved = { street: st, board, weights };
}
const wait = s => (s < 90 ? `${Math.max(5, Math.round(s / 5) * 5)} seconds` : `${Math.round(s / 60)} minutes`);

// fresh: new cards on the table. Otherwise another hand on the same cards.
async function deal(fresh) {
  if (busy) return;
  busy = true; G = null; $('#prDeal').disabled = true; $('#prLog').innerHTML = ''; choices('');
  for (const id of ['#prInfo', '#prVillain', '#prPot', '#prHero']) $(id).innerHTML = '';
  try {
    if (fresh || !solved) { solved = null; await solve(street); }
    const { board, weights: w } = solved, seat = $('#prSeat').value === 'r' ? rnd(2) : +$('#prSeat').value;
    const hero = sample(w[seat], board), villain = sample(w[1 - seat], [...board, ...hero]);
    G = { street: solved.street, board, seat, hero, villain, path: [], pot: spot.pot, put: [0, 0], did: ['', ''], loss: 0, decisions: 0 };
    await step(G);
  } catch (e) { solved = null; say('Something went wrong', esc(e.message)); choices('<button type="button" class="primary" data-go="new">Try again</button>'); }
  finally { busy = false; $('#prDeal').disabled = false; }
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
function say(title, html, cls = '') { $('#prFb').className = 'fb ' + cls; $('#prFb').innerHTML = `<h3>${esc(title)}</h3><p>${html}</p>`; }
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
      const dead = [...r.board, ...g.hero, ...g.villain], cards = r.cards.filter(c => !dead.includes(c)), c = cards[rnd(cards.length)];
      g.path.push({ c }); g.board = [...r.board, c]; if (!r.allin) g.did = ['', ''];
      log(`${r.board.length === 3 ? 'Turn' : 'River'}: <b>${cardStr(c)}</b>`); drawTable(); continue;
    }
    if (r.type === 'fold' || r.type === 'show') return finish(g, r);
    const mine = r.player === g.seat, row = r.hands.find(h => holds(h.combo, mine ? g.hero : g.villain));
    if (!row) throw new Error('That hand was not found in the solution.');
    if (mine && r.actions.length > 1) return decide(g, r, row);
    let a = 0, x = Math.random(); for (; a < row.strat.length - 1; a++) { x -= row.strat[a]; if (x <= 0) break; }
    take(g, r, a); log(mine ? `You: ${esc(r.actions[a].label)} <span class="mute">· the big blind always checks the flop first here</span>` : `${NAMES[r.player]}: ${esc(r.actions[a].label)}`, mine);
  }
}
function take(g, r, a) { g.path.push({ a }); g.did[r.player] = r.actions[a].label; g.last = r.player; }

// What the other player does after each action that is not the end of the betting, for the explanation. It is worked out while you think.
async function ahead(g, r) {
  const next = await Promise.all(r.actions.map((a, i) => (a.ends || a.kind === 'fold' || a.kind === 'call' ? null : client.report([...g.path, { a: i }]))));
  const theirs = next.find(x => x?.type === 'player'); if (!theirs) return r.actions.map(() => null);
  const only = new Float64Array(1326), other = new Float64Array(1326), at = new Map(COMBOS.map(([a, b], i) => [cardStr(a) + cardStr(b), i]));
  only[COMBOS.findIndex(c => g.hero.includes(c[0]) && g.hero.includes(c[1]))] = 1; for (const h of theirs.hands) other[at.get(h.combo)] = h.weight;
  const eq = await client.equity(r.board, [only, other]), wins = new Map(eq[1].map(h => [h.combo, h.eq])), hand = g.hero.map(cardStr);
  return next.map(x => (x?.type === 'player' ? reply(x, hand, wins) : null));
}
function decide(g, r, row) {
  const other = 1 - g.seat, call = r.contrib[other] - r.contrib[g.seat], next = ahead(g, r); next.catch(() => {});  // an error is shown once an action is chosen
  drawTable();
  say('Your move', call > 0 ? `${NAMES[other]}: ${esc(g.did[other])}. A call costs ${num(call)} bb.` : g.did[other] ? `${NAMES[other]} checked.` : 'You act first.');
  choices(r.actions.map((a, i) => `<button type="button" class="${a.kind === 'fold' ? 'f' : a.kind === 'check' || a.kind === 'call' ? 'c' : 'a'}" data-a="${i}">${esc(a.label)}${a.kind === 'bet' ? `<small>${pct(a.amt / r.pot, 0)} of the pot</small>` : ''}</button>`).join(''));
  $$('#prChoices button').forEach(b => b.onclick = async () => {
    const chosen = +b.dataset.a; $$('#prChoices button').forEach(x => { x.disabled = true; });
    try {
      const after = await next; if (G !== g) return;
      const known = row.weight > 1e-3 * solved.weights[g.seat][COMBOS.findIndex(c => g.hero.includes(c[0]) && g.hero.includes(c[1]))]; // not after a step the solver never takes
      const x = explain({ hand: g.hero, board: r.board, them: THEM[other], pot: r.pot, call, last: r.board.length === 5 || Math.max(...r.contrib) > spot.stack - 1e-6, actions: r.actions, mix: known ? row.strat : null,
        ev: row.actEV.map(v => v + r.contrib[g.seat]), wins: row.equity, after, chosen });
      g.loss += x.loss; g.decisions++; totals.n++; totals.loss += x.loss; saveTotals();
      take(g, r, chosen); drawTable(); judge(g, r, row, x, chosen, known);
    } catch (e) { if (G === g) { say('Something went wrong', esc(e.message)); choices('<button type="button" class="primary" data-go="new">Deal a new spot</button>'); } }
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
  $('#prNext').onclick = async e => { e.target.disabled = true; choices(''); say('…', ''); try { await step(g); } catch (err) { if (G === g) { say('Something went wrong', esc(err.message)); choices('<button type="button" class="primary" data-go="new">Deal a new spot</button>'); } } };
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
