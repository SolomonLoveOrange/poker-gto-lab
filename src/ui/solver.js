// The solver page: one hand, decision by decision, from the first player before the flop to the river.
// Before the flop the answers come from data/table6.bin (engine/table.js), so nothing is solved. Once two or three players
// see a flop, it is solved to the river in the background, and every step on it only looks up the result. The turn and the
// river are then solved again when their card is dealt: that is quick, and leaves room for more bet sizes. Someone who has
// folded by then is left out of it.
import { CATEGORY, CLASS_COMBOS, CLASS_NAMES, CLASS_SIZE, COMBOS, COMBO_INDEX, categoryOf, classOf, classWeights, comboStr, evalHand, parseCard, parseRange } from '../engine/poker.js';
import { LIMP, SEATS, STACK, canLimp, chance, flopSpot, leastRaise, rangesAt } from '../engine/table.js';
import { raiseTree } from '../engine/table-solver.js';
import { SolverClient } from '../solver/client.js';
import { $, $$, actionColors, actionStyle, advice, cardHTML, combosOf, drawGrid, esc, num, pct, pickCard } from './common.js';
import { BET_SIZES, cardKnown, cost, fewSizes, fill, findCard, flopSizes, gb, initSetup, laterSizes, learnSpeed, memoryFor, onSettings, openForm, pickButtons, setMemory, solverSettings, spotJob, submit, texts } from './setup.js';
import { answerRaise, loadLimps, loadTable, stopRaise } from './table-file.js';
import { local } from '../storage.js';

const RARE = 0.005;                                      // an action taken less often than this is called rare
const STREETS = ['flop', 'turn', 'river'], SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' }, cap = s => s[0].toUpperCase() + s.slice(1);

// One solver for the flop (or a spot set up by hand), one for the turn and one for the river, so that going back a street finds its
// result again. The last three are for the same streets, from a decision where somebody bets a size that you typed.
// solved: { key, expl, stopped, run }
const levels = [{ client: new SolverClient(), solved: null }, { solved: null }, { solved: null }, { solved: null }, { solved: null }, { solved: null }];
let table = null, runs = 0;
// The hand so far. Each step is one of:
//   { k: 'start', spot, extra }       a spot that was set up by hand; only ever first, and it replaces everything before the flop
//   { k: 'pre', n, a, part }          before the flop: action a at table node n. part: see typeRaise, only for a size that you typed
//   { k: 'flop', cards, sizes, light, extra } sizes: the bets allowed on the flop, in % of the pot. light: see flopSizes. extra: see extraHands
//   { k: 'act', a, p, label, ... }    after the flop: action a by player p of the pot (0 acts first). spot: see typedSpot, only for a size that you typed
//   { k: 'card', c, card, spot }      the turn or river. spot: what is solved again from here on, or null
let steps = [], pinned = null, hover = null, view = 'strategy', picked = [], lastFlop = null;
let hands = {};                                          // the two cards picked for a seat, kept until a new hand: seat -> ['Ah', 'Kh']
let rep = null, seq = 0;                                 // the solver's report on the current step. Only the newest request is drawn.
let running = null, failed = null;                       // each belongs to one solve: { key, ... }

// Shows a spot from another page (home, hand review)
export function openSpot(s) { fill(s); location.hash = '#solver'; if (!submit()) $('#svOwn').open = true; }

export function initSolver(restore) {
  $('#hdNew').onclick = newHand;
  $('#hdBack').onclick = () => go(steps.slice(0, -1));
  $$('#hdView button').forEach(b => b.onclick = () => { view = b.dataset.view; draw(); });
  initSetup({ solver: levels[0].client, restore, onPlay: spot => { if (levels[0].solved?.expl > solverSettings().target) levels[0].solved = null; failed = null; hands = {}; go([{ k: 'start', spot }]); scrollTo(0, 0); } });
  onSettings(() => { costs = new WeakMap(); if ($('#hdSizes')) sizeButtons(potNow()); }); // the memory limit and the graphics card decide which sizes fit
  const open = () => { if (['#solver', '#preflop'].includes(location.hash)) load(); };
  addEventListener('hashchange', open); open();
}
async function load() {
  findCard();
  if (table) return;
  try { table = await loadTable(); if (!steps.length) render(); }
  catch (e) { if (!steps.length) $('#hdWho').textContent = `The preflop ranges could not be loaded. ${e.message}`; }
}

// ---------------- where the hand is ----------------
const own = () => steps[0]?.k === 'start';
const spotAtTable = () => { const s = steps.findLast(x => x.k === 'pre'); return s ? s.n.children[s.a] : table.root; };
// The pot that is played after the flop, or null. seats: the seats of its players at the table, in the order they act.
function potNow() {
  if (own()) return steps[0].spot;
  const e = table && spotAtTable();
  if (e?.type !== 'flop') return null;
  if (e.spot === undefined) { const s = flopSpot(e); e.spot = texts(s).every(Boolean) ? s : null; }
  return e.spot;
}
const given = () => (own() ? steps[0].spot.board.filter(Boolean) : []);           // cards a spot was set up with
const board = () => [...given(), ...steps.flatMap(s => (s.k === 'flop' ? s.cards : s.k === 'card' ? [s.card] : []))];
const nameOf = (pot, p) => pot.names?.[p] ?? ['OOP', 'IP'][p];
// Who plays in a spot, as places in the pot. A later street is solved without the players who folded, so there it can be only two of three.
const whoOf = spot => spot.who || texts(spot).map((_, p) => p);
// The spot that is solved first: the pot, the cards it starts from and the bet sizes
function solverSpot() {
  const pot = potNow(), flop = steps.find(s => s.k === 'flop'), cards = own() ? given() : flop?.cards, extra = (flop || steps[0])?.extra;
  const more = extra && texts(pot).map((text, p) => text + extra[p]);
  return pot && cards ? { ...pot, ...(flop && flopSizes(pot, flop.sizes, flop.light)), ...(more && (pot.ranges ? { ranges: more } : { oop: more[0], ip: more[1] })), board: cards } : null;
}
// You may hold a hand that the solver never has here. It then gets a tiny weight, so there is an answer for it and the others
// hardly notice. extraHands: what to add to every range, as text. countIn: the same for weights (who: whose they are); it returns what it added.
const TINY = 0.001, seatOf = (pot, p) => (own() ? p : pot.seats[p]), myCards = p => cardsOf(seatOf(potNow(), p));
const extraHands = pot => texts(pot).map((text, p) => { const i = comboOf(myCards(p)); return i == null || parseRange(text)[i] ? '' : `, ${myCards(p).join('')}:${TINY}`; });
const countIn = (weights, who) => weights.map((w, k) => { const i = comboOf(myCards(who[k])), least = TINY * Math.max(...w); if (i == null || w[i] >= least) return ''; w[i] = least; return i; });
// Solves this street again with the cards you picked
function solveMine() {
  const i = steps.findLastIndex(s => (s.k === 'card' || s.k === 'act' ? s.spot : s.k !== 'pre')), s = steps[i];
  if (s.k === 'flop' || s.k === 'start') steps = steps.with(i, { ...s, extra: extraHands(potNow()) });
  else { const weights = s.spot.weights.map(w => w.slice()), added = countIn(weights, whoOf(s.spot)); steps = steps.with(i, { ...s, spot: { ...s.spot, weights, key: `${s.spot.key} ${added}` } }); }
  render();
}
const keyOf = s => JSON.stringify([s.board, s.pot, s.stack, s.oop, s.ip, s.ob, s.ib, s.rs, s.mr, s.ai, s.ranges, s.bs]);
// The solve that the current step belongs to: { spot, key, level, from }. from: the first step after it starts.
function stageNow() {
  const i = steps.findLastIndex(s => s.k !== 'start' && s.spot), s = steps[i], typed = s?.k === 'act';
  if (s) return { spot: s.spot, key: s.spot.key, level: s.spot.board.length - 3 + (typed ? 3 : 0), from: typed ? i : i + 1, typed };
  const spot = solverSpot(); return spot && { spot, key: keyOf(spot), level: 0, from: steps.findIndex(s => s.k === 'flop') + 1 || 1 };
}
// The turn or river as a spot of its own: the hands everyone still has, the pot and the money behind. null if a player
// never gets here, so there is nothing to solve.
const still = () => rep.who.flatMap((_, i) => (rep.out[i] ? [] : [i]));                // the players of this solve who have not folded
const paidWith = (spot, list) => { const out = [...(spot.paid || [])]; for (const i of list) out[rep.who[i]] = (out[rep.who[i]] || 0) + rep.contrib[i]; return out; }; // spot.paid: what everyone put in before this solve, by place in the pot
const handsNow = c => { // hands that almost never get here only cost time. c: a card that is dealt now
  const weights = still().map(i => { const w = rep.combos[i], top = Math.max(...w); return w.map((x, i) => (x < 0.005 * top || COMBOS[i].includes(c) ? 0 : x)); });
  return weights.some(w => !(w.reduce((a, b) => a + b, 0) > 1e-6)) ? null : weights;
};
// A bet or raise to `to` bb by the player to act, of a size the solver doesn't use: this street, solved again from this decision on. This
// player has only that size here, and all later decisions have the usual ones. null as in nextSpot.
function typedSpot(to) {
  const { spot, key, level, from } = stageNow(), { run, expl } = levels[level].solved, weights = handsNow(); if (!weights) return null;
  const on = still(), who = on.map(i => rep.who[i]), gone = rep.who.map((_, i) => i).filter(i => rep.out[i]), added = countIn(weights, who); // the chips of someone who folded stay in the pot
  return { ...spot, weights, who, pot: spot.pot + gone.reduce((s, i) => s + rep.contrib[i], 0), paid: paidWith(spot, gone), bs: on.map(i => (spot.bs || [spot.ob, spot.ib])[i]),
    start: { player: on.indexOf(rep.player), c: on.map(i => rep.contrib[i]), bets: rep.bets, left: rep.left.map(i => on.indexOf(i)), to }, rough: spot.rough || expl > solverSettings().target, key: JSON.stringify([key, run, steps.slice(from).map(s => s.a ?? s.card), to, added]) };
}
function nextSpot(card) {
  const { spot, key, level, from } = stageNow(), { run, expl } = levels[level].solved, weights = handsNow(parseCard(card)); if (!weights) return null;
  const who = still().map(i => rep.who[i]), added = countIn(weights, who);
  return { board: [...board(), card], pot: rep.pot, stack: spot.stack - Math.max(...rep.contrib), paid: paidWith(spot, rep.who.keys()), who, weights, ...laterSizes(STREETS[rep.street], own() && potNow(), who.length),
    rough: spot.rough || expl > solverSettings().target, key: JSON.stringify([level ? key : '', run, steps.slice(from).map(s => s.a ?? s.card), card, added]) };
}

function newHand() { hands = {}; go([]); }
function go(next) { steps = next; pinned = hover = null; picked = []; return render(); }
// Draws the current step. After the flop it first needs the spot solved, and then the solver's report on this step.
async function render() {
  const part = waiting(); if (working && working.part !== part) { stopRaise(); working = null; }
  if (part && !working && !part.error) workOut(part);
  const mine = ++seq, stage = part ? null : stageNow(), key = stage?.key, at = stage && levels[stage.level];
  if (running && running.key !== key) { levels[running.level].client.stop(); running = null; } // the player went somewhere else
  rep = null;
  if (!stage) { draw(); return; }
  if (at.solved?.key !== key) {
    if (!running && failed?.key !== key) solve(stage);
    if (!running || !stage.level) { draw(); return; }
    $('#hdMain').inert = true; drawTop(); setTimeout(() => { if (mine === seq && running?.key === key) draw(); }, 400); return; // most turns and rivers are ready before this
  }
  $('#hdMain').inert = true;                                                       // no clicks on the old step while the new one loads
  const path = steps.slice(stage.from).map(s => (s.k === 'act' ? { a: s.a } : { c: s.c }));
  try {
    const now = await at.client.report(path); if (mine !== seq) return;
    const first = steps[stage.from]; if (stage.typed && first.often == null) { const r = await at.client.report([]); if (mine !== seq) return; first.often = mean(r.hands, h => h.strat[first.a]); }
    rep = now; rep.who = whoOf(stage.spot);
    // The solver's answer for a hand that hardly ever plays this way is mostly noise. What each action is worth, if you play well afterwards, still counts.
    const p = now.player, cards = now.type === 'player' ? myCards(rep.who[p]) : [], i = comboOf(cards), start = i == null ? 0 : (stage.spot.weights?.[p] || parseRange(texts(stage.spot)[p]))[i];
    if (start && !findHand(now.hands, cards, 0.01 * start)) { const fair = await at.client.report(path, 'br'); if (mine !== seq) return; now.fair = findHand(fair.hands, cards, 0); }
  }
  catch (e) { if (mine === seq) { at.solved = null; failed = { key, message: e.message }; draw(); } return; }
  if (mine === seq) draw();
}

// ---------------- a size that you typed, before the flop ----------------
// The table only knows the usual sizes, so everything after this raise is worked out now (see raiseTree). part: { t, job, done, error }.
const parts = new WeakMap(), waiting = () => steps.find(s => s.part && !s.part.done)?.part;   // parts: decision -> size -> part, so that nothing is worked out twice
let working = null;                                      // the part that is being worked out: { part, share }
function typeRaise(n, to) {
  if (!parts.has(n)) parts.set(n, new Map());
  const all = parts.get(n); if (!all.has(to)) all.set(to, raiseTree(n, to));
  const part = all.get(to), root = part.t.root; go([...steps, { k: 'pre', n: root, a: root.actions.length - 1, part }]);
}
// Calling 1 bb as the first one in is always the same, so its answers are ready-made too. They depend a lot on the hands that a player limps
// with, so there are two kinds of limper to choose from (see LIMPERS in engine/table.js).
const LIMPS_WITH = { weak: 'weaker hands, and raises the best', all: 'every good hand, even aces' }, limpAt = () => steps.findIndex(s => s.k === 'pre' && s.n.actions[s.a].label === 'Limp');
let limper = local.get('limper', 'weak'); if (!LIMPS_WITH[limper]) limper = 'weak';
async function limpRoot(kind, seat, say) {
  const mine = seq; say.className = 'small mute'; say.textContent = 'Loading…';
  try { const { root } = (await loadLimps(table, kind))[seat]; return mine === seq ? root : null; }
  catch (e) { if (mine === seq) { say.className = 'small neg'; say.textContent = `The answers to a limp could not be loaded. ${e.message}`; } return null; }
}
async function typeLimp(n) { const root = await limpRoot(limper, n.player, $('#hdOwnSay')); if (root) go([...steps, { k: 'pre', n: root, a: 1 }]); }
// The same hand against the other kind of limper, up to the first size that you typed
async function setLimper(kind) {
  const i = limpAt(), root = await limpRoot(kind, steps[i].n.player, $('#hdLimp span:last-child')); if (!root) return;
  limper = kind; local.set('limper', kind); const next = [...steps.slice(0, i), { k: 'pre', n: root, a: 1 }];
  for (const s of steps.slice(i + 1)) { if (s.part) break; const { n, a } = next.at(-1); next.push({ k: 'pre', n: n.children[a], a: s.a }); }
  await go(next); $('#hdLimp [aria-pressed=true]')?.focus();
}
function drawLimper(pot) {
  const el = $('#hdLimp'), i = pot ? -1 : limpAt(); el.hidden = i < 0; if (i < 0) return;
  el.innerHTML = `<span class="mute">${SEATS[steps[i].n.player]} limps with</span>${Object.entries(LIMPS_WITH).map(([k, text]) => `<button type="button" class="ghost sm" data-x="${k}" aria-pressed="${k === limper}">${text}</button>`).join('')}<span role="status"></span>`;
  $$('button', el).forEach(b => b.onclick = () => { if (b.dataset.x !== limper) setLimper(b.dataset.x); });
}
async function workOut(part) {
  const mine = working = { part, share: 0 };
  try { await answerRaise(part, x => { if (working === mine) { mine.share = x; drawProgress(); } }); part.done = true; part.job = null; } catch (e) { part.error = e.message; }
  if (working === mine) { working = null; render(); }
}
const mean = (list, f) => { let w = 0, x = 0; for (const h of list) { w += h.weight; x += h.weight * f(h); } return w ? x / w : 0; };

// ---------------- solving ----------------
async function solve({ spot, key, level }) {
  const mine = running = { key, level }, at = levels[level]; let first = null;
  at.solved = failed = null;
  try {
    await findCard(); if (running !== mine) return;
    const { cfg, weights } = spotJob(spot), set = solverSettings(); at.client ??= new SolverClient();
    const done = await at.client.solve(cfg, weights, { ...set, maxIters: 5000 }, p => {
      if (running !== mine) return;
      if (Number.isFinite(p.expl)) {
        first ??= Math.max(p.expl, set.target * 2);
        mine.part = Math.max(Math.min(1, Math.max(0, Math.log(first / p.expl) / Math.log(first / set.target))), Math.min(1, p.elapsed / set.maxSeconds));
      }
      mine.text = p.phase === 'build' ? `Getting ready (${gb(p.bytes)} of memory, ${p.card ? 'on your graphics card' : `${p.threads} thread${p.threads > 1 ? 's' : ''}`})…` : `${Number.isFinite(p.expl) ? `${p.expl.toFixed(2)}% from perfect` : 'Working…'} · ${fmtTime(p.elapsed)}`;
      drawProgress();
    });
    if (running !== mine) return;                                                  // stopped, because the player went somewhere else
    at.solved = { key, expl: done.expl, stopped: done.stopped, run: ++runs };
    if (!level && spot.board.length === 3) learnSpeed(cost({ cfg, weights }, steps.find(s => s.k === 'flop')?.sizes.length), done);
  } catch (e) {
    if (running !== mine) return;
    failed = { key, message: e.message };
  }
  running = null; render();
}
const fmtTime = s => (s < 60 ? `${s.toFixed(0)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);
function drawProgress() {
  if (!$('#hdProg')) return;
  $('#hdProg').style.width = (working?.share ?? running?.part ?? 0) * 100 + '%'; $('#hdStatus').textContent = working ? (working.share ? `${pct(working.share, 0)} done` : 'Getting ready…') : running?.text || 'Getting ready…';
}

// ---------------- the top: seats, cards and the hand so far ----------------
function drawTop() {
  const pot = potNow(), node = own() || !table ? null : spotAtTable(), stage = stageNow(), solved = stage && levels[stage.level].solved;
  drawSeats(pot, node, rep?.type === 'player' ? rep.who[rep.player] : null); drawBoard(pot); drawCrumbs(pot);
  const before = own() ? [] : steps.filter(s => s.k === 'pre');
  $('#hdRare').hidden = !(before.some(s => (!s.part || s.part.done) && mix(s.n, rangesAt(s.n)[s.n.player])[s.a] < RARE) || steps.some(s => s.k === 'act' && s.often != null && s.often < RARE));
  drawLimper(pot);
  const rough = solved && rep && solved.expl > solverSettings().target;
  $('#hdRough').hidden = !rough && !(rep && stage.spot.rough);
  if (!rough) $('#hdRough').textContent = 'An earlier street of this hand was not solved to the end, so these ranges are a rough guess.';
  else { $('#hdRough').innerHTML = `${solved.stopped ? 'You stopped early, so' : 'The time limit was reached, so'} these answers are ${solved.expl.toFixed(1)}% of the pot away from perfect play.${solved.stopped ? '' : ' For better ones, allow more time in Solver settings below.'} <button type="button" class="ghost sm">Solve again</button>`; $('#hdRough button').onclick = () => { levels[stage.level].solved = null; render(); }; }
}
function draw() {
  $('#hdMain').inert = false; drawTop();
  const pot = potNow(), node = own() || !table ? null : spotAtTable(), stage = stageNow();
  if (!pot && !node) return;                                                       // the preflop ranges are still loading
  if (waiting()) return drawWorking(waiting(), steps.find(s => s.part && !s.part.done));
  if (node?.type === 'node') return drawDecision(tableDecision(node));
  if (!pot) return drawTableEnd(node);
  if (!stage) return dealFlop(pot);
  if (failed?.key === stage.key) return drawFailed();
  if (!rep) return drawSolving(pot, stage);
  if (rep.type === 'player') return drawDecision(solvedDecision(pot));
  if (rep.type === 'chance' && !rep.allin) return dealNext(pot);
  drawEnd(pot);
}
function drawSeats(pot, node, now) {
  const seats = own() ? [0, 1] : SEATS.map((_, i) => i), at = p => (own() ? p : pot.seats[p]), end = !(now != null || node?.type === 'node');
  const turn = now != null ? at(now) : node?.type === 'node' ? node.player : null, chips = own() ? [0, 0] : node ? [...node.c] : seats.map(() => 0);
  const spot = stageNow()?.spot, put = rep?.contrib || spot?.start?.c || []; if (spot) whoOf(pot).forEach(p => { chips[at(p)] += (spot.paid?.[p] || 0) + (put[whoOf(spot).indexOf(p)] || 0); });
  const next = node?.type === 'node' ? ahead(node) : {}, deal = steps.findLastIndex(s => s.k === 'flop' || s.k === 'card'); // actions of earlier streets are over
  const lastOf = p => steps.findLastIndex(s => (s.k === 'pre' ? s.n.player : s.k === 'act' ? at(s.p) : -1) === p);
  $('#hdSeats').className = `seats${own() ? ' two-seats' : ''}`;
  $('#hdSeats').innerHTML = seats.map(p => {
    const i = lastOf(p), s = steps[i], act = s && (s.k === 'pre' ? s.n.actions[s.a] : s), out = act?.kind === 'fold', shown = act && (out || i > deal);
    const name = own() ? nameOf(pot, p) : SEATS[p], col = shown && p !== turn ? (s.k === 'pre' ? actionColors(s.n.actions)[s.a] : s.col) : 'transparent';
    const say = p === turn ? 'Your choice' : shown ? act.label : own() ? ['Acts first', 'Acts last'][p] : !steps.length && p === 4 ? 'Small blind' : !steps.length && p === 5 ? 'Big blind' : 'Waiting';
    const does = p === turn ? `${name} to act` : next[p] ? `Fold round to ${name}` : act ? `Go back to ${name}'s decision` : name;
    return `<button type="button" class="seat${p === turn ? ' turn' : ''}${out ? ' out' : ''}" data-p="${p}" title="${esc(does)}" aria-label="${esc(does)}" ${p === turn ? 'aria-current="step"' : ''} ${p === turn || next[p] || act ? '' : 'disabled'}><b>${esc(name)}</b><span><i style="background:${col}"></i>${esc(say)}</span><small>${chips[p] ? num(chips[p], 1) + ' bb in' : '&nbsp;'}</small></button>`;
  }).join('');
  $$('.seat', $('#hdSeats')).forEach(b => b.onclick = () => {
    const p = +b.dataset.p; if (next[p]) return go(next[p]);
    const i = lastOf(p); if (i >= 0 && (end || p !== turn)) go(steps.slice(0, i));
  });
}
// Seats that act next if everyone folds until then: seat -> steps
function ahead(x) {
  const out = {}; let s = steps;
  for (let n = x; n.type === 'node'; n = n.children[0]) { if (n !== x) out[n.player] ??= s; s = [...s, { k: 'pre', n, a: 0 }]; }
  return out;
}
function drawBoard(pot) {
  const el = $('#hdBoard'), cards = board(); el.hidden = !pot; if (!pot) return;
  const spot = stageNow()?.spot || pot, paid = rep?.contrib || spot.start?.c || [0], total = paid.reduce((a, b) => a + b, spot.pot), left = spot.stack - Math.max(...paid);
  el.innerHTML = `<span class="felt">${[0, 1, 2, 3, 4].map(i => (cards[i] ? cardHTML(cards[i]) : '<span class="card none"></span>')).join('')}</span>
    <span><b>Pot ${num(total, 1)} bb</b><span class="mute small" style="display:block">${left > 0.005 ? `${num(left, 1)} bb behind` : 'All-in'}</span></span>
    ${rep && !pot.ranges ? '<button type="button" class="ghost sm" style="margin-left:auto">Edit or save this spot</button>' : ''}`; // the form is for two players
  const b = $('button', el); if (b) b.onclick = () => openForm({ ...solverSpot(), oop: pot.oop, ip: pot.ip, names: pot.names });
}
const chip = c => `<span class="cc s-${c[1]}">${c[0] === 'T' ? '10' : c[0]}${SUIT[c[1]]}</span>`;
function drawCrumbs(pot) {
  const el = $('#hdCrumb'), out = []; let n = 0;                                    // n: cards dealt so far
  steps.forEach((s, i) => {
    const button = (html, title = 'Go back to this decision', to = i) => `<button type="button" data-i="${to}" title="${title}">${html}</button>`;
    if (s.k === 'pre') out.push(i ? '' : '<b>Preflop</b>', button(`${SEATS[s.n.player]} ${esc(s.n.actions[s.a].label)}`));
    if (s.k === 'act') out.push(button(`${esc(nameOf(pot, s.p))} ${esc(s.label)}`));
    const cards = s.k === 'start' ? given() : s.k === 'flop' ? s.cards : s.k === 'card' ? [s.card] : [];
    if (cards.length) { n += cards.length; out.push(`<b>${cap(STREETS[n - 3])}</b>`, s.k === 'start' ? button(cards.map(chip).join(''), 'Go to the first decision', 1) : button(cards.map(chip).join(''), 'Pick other cards')); }
  });
  el.innerHTML = out.join('') || '<span class="mute">Nobody has acted yet. Pick an action for UTG, or click a seat to fold round to it.</span>';
  $$('button', el).forEach(b => b.onclick = () => go(steps.slice(0, +b.dataset.i)));
  $('#hdBack').disabled = steps.length <= (own() ? 1 : 0); $('#hdNew').disabled = !steps.length;
}

// ---------------- a decision ----------------
// Both kinds of decision are drawn from the same shape: { name, actions, often: [how often each is taken], info,
// classes: 169 x { w: part of the hand in the range, p: [chance of each action], ev, eq, hands }, side, act(a) }
const mix = (n, range) => { const w = combosOf(range); return n.actions.map((_, a) => (w ? range.reduce((s, x, h) => s + x * CLASS_SIZE[h] * chance(n, a, h), 0) / w : 0)); };
function tableDecision(n) {
  const name = SEATS[n.player], range = rangesAt(n)[n.player], total = combosOf(range), lost = total < 0.5;   // lost: nobody gets here, so show what every hand would do
  const w = lost ? new Float64Array(169).fill(1) : range;
  return { name, seat: n.player, actions: n.actions, often: mix(n, w), classes: Array.from(w, (x, h) => ({ w: x, p: n.actions.map((_, a) => chance(n, a, h)) })), act: a => go([...steps, { k: 'pre', n, a }]),
    own: n.bet < STACK && { least: leastRaise(n), limp: canLimp(n), most: STACK, bet: n.bet, to: n.actions.map((a, i) => (a.kind === 'raise' || a.kind === 'allin' || (!n.level && a.kind !== 'fold') ? n.children[i].c[n.player] : 0)), go: to => (to === LIMP ? typeLimp(n) : typeRaise(n, to)) },
    info: `pot ${num(n.pot, 1)} bb${lost ? ' · showing every hand' : total < 1325 ? ` · ${name} has ${pct(total / 1326, total < 66 ? 1 : 0)} of hands here` : ''}${n.full ? ' · three players are already in, so calling is not possible' : ''}` };
}
function solvedDecision(pot) {
  const { player, who } = rep, name = nameOf(pot, who[player]), cols = actionColors(rep.actions);
  const actions = rep.actions.map(a => (a.kind === 'bet' ? { ...a, label: `${a.label} (${pct(a.amt / rep.pot, 0)})` } : a));
  const classes = Array.from({ length: 169 }, () => ({ w: 0, p: actions.map(() => 0), ev: 0, eq: 0, n: 0, hands: [] })), often = actions.map(() => 0);
  let W = 0, ev = 0, eq = 0, n = 0;
  for (const h of rep.hands) {
    if (h.weight <= 1e-9) continue;
    const c = classes[h.cls]; c.hands.push(h); c.w += h.weight; W += h.weight;
    h.strat.forEach((x, a) => { c.p[a] += x * h.weight; often[a] += x * h.weight; });
    if (Number.isFinite(h.ev)) { c.ev += h.ev * h.weight; c.eq += h.equity * h.weight; c.n += h.weight; ev += h.ev * h.weight; eq += h.equity * h.weight; n += h.weight; }
  }
  classes.forEach((c, h) => { if (c.w) c.p = c.p.map(x => x / c.w); c.ev /= c.n; c.eq /= c.n; c.w /= CLASS_SIZE[h]; });
  const act = a => go([...steps, { k: 'act', a, p: who[player], label: rep.actions[a].label, kind: actions[a].kind, col: cols[a], often: W ? often[a] / W : 0 }]);
  const { contrib: c } = rep, S = stageNow().spot.stack, top = Math.max(...c), bet = top > c[player] ? top : 0;
  const typed = to => {
    const spot = typedSpot(to); if (!spot) return false;
    const all = to >= S - 1e-9, kind = all ? 'allin' : bet ? 'raise' : 'bet', x = String(+to.toFixed(2));
    go([...steps, { k: 'act', a: bet ? 2 : 1, p: who[player], label: all ? `All-in ${+(to - c[player]).toFixed(2)}` : bet ? `Raise to ${x}` : `Bet ${x}`, kind, col: actionColors([{ kind }])[0], often: null, spot }]);
  };
  return { name, own: top < S - 1e-9 && { least: Math.min(S, bet ? 2 * bet - Math.max(...c.filter(x => x < bet)) : 1), most: S, bet, pot: rep.pot, to: rep.actions.map(a => (a.amt && a.kind !== 'call' ? c[player] + a.amt : 0)), go: typed }, seat: seatOf(pot, who[player]), actions, often: often.map(x => (W ? x / W : 0)), classes, act, solved: true, info: W > 1e-6 ? `${W < 10 ? W.toFixed(1) : W.toFixed(0)} combos` : `${name} never gets here when playing well, so there is nothing to show`,
    kpis: `<div>${esc(name)}'s equity<b>${pct(eq / n)}</b></div><div>${esc(name)}'s EV<b>${num(ev / n)} bb</b></div><div>Pot now<b>${num(rep.pot, 1)} bb</b></div><div>Accuracy<b>${levels[stageNow().level].solved.expl.toFixed(2)}%</b></div>`, others: rangesNow(pot).filter(([x]) => x !== name) };
}

function drawDecision(d) {
  $('#hdPlay').hidden = false; $('#hdScene').hidden = true; $('#hdScene').innerHTML = '';
  const { actions, often, classes } = d, cols = actionColors(actions), show = d.solved ? view : 'strategy';
  $('#hdActs').innerHTML = actions.map((a, i) => `<button type="button" class="act" data-a="${i}" style="${actionStyle(cols[i])}">${esc(a.label)}<small>${pct(often[i])} ›</small></button>`).join('');
  $$('#hdActs .act').forEach(b => b.onclick = () => d.act(+b.dataset.a));
  drawOwn(d); pinned ??= classNow(d.seat); drawHand(d);
  $('#hdBar').innerHTML = often.map((f, i) => `<span style="width:${f * 100}%;background:${cols[i]}"></span>`).join('');
  $('#hdWho').innerHTML = `<b style="color:var(--ink)">${esc(d.name)} to act</b> · ${esc(d.info)}`;
  $('#hdView').hidden = !d.solved; $$('#hdView button').forEach(b => b.setAttribute('aria-pressed', b.dataset.view === show));
  const grid = () => drawGrid($('#hdGrid'), h => {
    const c = classes[h], ring = h === pinned, fill = Math.min(1, c.w) * 0.85 + 0.15;
    if (c.w < (d.solved ? 1e-6 : 0.005)) return { segs: [], fill: 0, dim: true, ring };
    if (show === 'strategy') return { segs: c.p.map((x, a) => [cols[a], x]), fill, ring };
    return show === 'ev' ? { segs: [[heat(c.ev / rep.pot, -0.5, 1), 1]], fill, note: Number.isFinite(c.ev) ? c.ev.toFixed(1) : '', ring } : { segs: [[heat(c.eq, 0, 1), 1]], fill, note: Number.isFinite(c.eq) ? Math.round(c.eq * 100) : '', ring };
  }, { onHover: h => { hover = h; if (pinned == null) side(); }, onClick: h => { pinned = pinned === h ? null : h; if (classNow(d.seat) == null) tell(d); grid(); side(); } });
  const side = () => drawSide(d, cols, pinned ?? hover);
  $('#hdLegend').innerHTML = show === 'strategy' ? actions.map((a, i) => `<span><i style="background:${cols[i]}"></i>${esc(a.label)}</span>`).join('')
    : `<span><i style="background:${heat(0, 0, 1)}"></i>Low</span><span><i style="background:${heat(1, 0, 1)}"></i>High${show === 'ev' ? ' (bb, in each square)' : ' (%, in each square)'}</span>`;
  grid(); side();
}
// ---------------- a size that the solver doesn't use ----------------
// d.own: { least, most, limp: can this player call 1 bb as the first one in, bet: the bet to raise, or 0, pot, to: what each usual action
// raises to, go(to): plays it, or returns false }
function drawOwn(d) {
  const f = $('#hdOwn'), o = d.own; f.hidden = !o; if (!o) return;
  const box = $('input', f), say = $('#hdOwnSay'), verb = d.solved && !o.bet ? 'bets' : 'raises to', read = () => Math.min(o.most, Math.round(100 * parseFloat(box.value.trim().replace(',', '.'))) / 100);
  $('label', f).innerHTML = `Another size: <b>${esc(d.name)}</b> ${verb}`; box.value = ''; say.textContent = o.limp ? '1 = limp (only call)' : ''; say.className = 'small mute';
  box.oninput = () => { const to = read(); say.className = 'small mute'; say.textContent = !(to > 0) ? '' : o.limp && to === LIMP ? 'Limp: only calls 1 bb' : to >= o.most ? 'All-in' : verb === 'bets' ? `${pct(to / o.pot, 0)} of the pot` : o.bet > 1 ? `${num(to / o.bet, 1)} times the bet` : ''; };
  f.onsubmit = e => {
    e.preventDefault(); const to = read(), usual = o.to.findIndex(x => Math.abs(x - to) < 0.005), wrong = text => { say.className = 'small neg'; say.textContent = text; box.focus(); };
    if (!(to > 0)) wrong('Type a number, like 3.5.');
    else if (usual >= 0) d.act(usual);
    else if (to < o.least && !(o.limp && to === LIMP)) wrong(o.limp ? `Type 1 for a limp, or at least ${o.least} for a raise.` : verb === 'bets' ? `The smallest bet is ${+o.least.toFixed(2)} bb.` : `The smallest raise is to ${+o.least.toFixed(2)} bb.`);
    else if (o.go(to) === false) wrong('One of the players never gets here when playing well, so there is nothing to solve.');
  };
}
// ---------------- your two cards, and what to do with them ----------------
const cardsOf = seat => (hands[seat] || [null, null]).map(c => (c && board().includes(c) ? null : c));     // a card that was dealt can't be in a hand
const held = () => Object.values(hands).flat().filter(Boolean);
const comboOf = ([a, b]) => (a && b ? COMBO_INDEX[parseCard(a) * 52 + parseCard(b)] : null);
const classNow = seat => { const [a, b] = cardsOf(seat); return a && b ? classOf(parseCard(a), parseCard(b)) : null; };
const findHand = (list, cards, least) => list.find(h => h.weight >= least && cards.every(c => h.combo.includes(c)));
// The solver's numbers for exactly these two cards. Only after the flop: before it, all suits play the same.
const exactly = d => { const cards = cardsOf(d.seat); return d.solved && cards.every(Boolean) ? findHand(rep.hands, cards, 1e-9) : undefined; };
// The hand that Random is for: { name, p: how often it takes each action, or null if it never gets here }. null if no hand is chosen.
// worth: what each action is worth, for a hand that the solver plays differently on this street and so (almost) never has here
function handNow(d) {
  const cls = classNow(d.seat), h = cls ?? pinned; if (h == null) return null;
  const c = d.classes[h], worth = cls != null && d.solved && rep.fair?.actEV.every(Number.isFinite) ? rep.fair.actEV.map(x => Math.round(100 * (x + rep.contrib[rep.player])) / 100 || 0) : null; // from here on, so folding is 0
  return { name: cls == null ? CLASS_NAMES[h] : cardsOf(d.seat).map(chip).join(''), p: worth ? null : cls != null && d.solved ? exactly(d)?.strat || null : !d.solved || c.w >= 1e-6 ? c.p : null, worth, rough: !d.solved && c.w < 0.005 };
}
function drawHand(d) {
  const cards = cardsOf(d.seat);
  $('#hdHand').innerHTML = `<b class="small">${esc(d.name)}'s hand</b><div class="slots">${cards.map((c, i) => `<button type="button" class="slot" data-i="${i}" aria-label="${esc(d.name)}'s card ${i + 1}">${c ? cardHTML(c) : '+'}</button>`).join('')}</div>
    <button type="button" class="ghost" id="hdRand" title="Roll a number from 1 to 100 to pick an action">Random</button><p class="small" id="hdRoll" role="status"></p>`;
  $$('#hdHand .slot').forEach((b, i) => b.onclick = () => pickCard(b, [...board(), ...held()].filter(c => c !== cards[i]), c => {
    cards[i] = c; hands[d.seat] = cards; pinned = null; if (cards.every(Boolean)) return render();
    draw(); if (c) $('#hdHand .slot:not(:has(.card))')?.click();                   // the empty one opens by itself
  }));
  $('#hdRand').onclick = () => tell(d, 1 + Math.floor(Math.random() * 100));
  tell(d);
}
// Says what to do, and marks the action. n: the number that was rolled. Without it, only a clear choice is marked.
function tell(d, n) {
  const hand = handNow(d), p = hand ? hand.p : d.often, label = i => `<b>${esc(d.actions[i].label)}</b>`; let text, mark = null, need = true;
  if (hand?.worth) { need = false; mark = hand.worth.indexOf(Math.max(...hand.worth)); text = `The solver doesn't play ${hand.name} this way, so there is no roll. From here, ${label(mark)} is best.`; }
  else if (!p?.some(x => x > 0)) {
    need = false;
    text = !hand ? 'There is nothing to pick from here.' : `The solver never has ${hand.name} here, so there is no answer for it yet.${classNow(d.seat) == null ? '' : ' <button type="button" class="ghost sm" id="hdMine">Solve with this hand</button>'}`;
  }
  else if (!hand && n == null) text = `<span class="mute">${cardsOf(d.seat).some(Boolean) ? 'Pick the other card.' : 'Pick your two cards, or click a hand in the grid. Without cards, Random uses the average of all hands.'}</span>`;
  else {
    const { sure, shares } = advice(p), on = shares.flatMap((s, i) => (s ? [i] : []));
    if (sure != null) { mark = sure; need = !hand; text = `${hand ? hand.name : 'All hands'}: ${label(sure)}, ${pct(p[sure], 0)} of the time. No need to roll.`; }
    else if (n == null) text = `${hand.name} is close${on.length > 3 ? ` between ${on.length} actions` : `: ${on.map(i => `${esc(d.actions[i].label)} ${pct(p[i], 0)}`).join(', ')}`}. Press Random to pick one.`;
    else { mark = on.find(i => n <= shares[i][1]); text = `You rolled <b>${n}</b>: ${label(mark)}${hand ? ` with ${hand.name}` : ', by the average of all hands'}.${on.length > 3 ? '' : ` <span class="mute">${on.map(i => `${shares[i].join('–')} ${esc(d.actions[i].label)}`).join(', ')}.</span>`}`; }
  }
  if (hand?.rough) text += ' <span class="mute">This hand almost never gets here, so it is a rough guess.</span>';
  $('#hdRoll').innerHTML = text; $('#hdRand').disabled = !need; if ($('#hdMine')) $('#hdMine').onclick = solveMine;
  $$('#hdActs .act').forEach((b, i) => b.classList.toggle('hit', i === mark));
}
// The panel on the right: one hand's numbers, or how to read the grid when no hand is chosen
function drawSide(d, cols, h) {
  const el = $('#hdSide'), c = h == null ? null : d.classes[h], who = esc(d.name), top = d.solved ? `<div class="kv">${d.kpis}</div><hr>` : '';
  if (!c) {
    el.innerHTML = `${top}<h2>How to read this</h2><p class="mute small">Each square is one starting hand. The colours show what ${who} should do with it: a square with two colours is played both ways.</p>
      <p class="mute small"><b>s</b> means both cards have the same suit, <b>o</b> means different suits. Dark squares are hands ${who} ${d.solved ? "doesn't have here" : 'no longer has'}.</p><p class="mute small">Point at a hand to see its numbers. Click it to keep it there, then click the cards you have.</p>
      ${d.solved ? `${d.others.map(([x, w]) => `<h3 style="margin-top:16px">What ${esc(x)} can have</h3><p class="mute small" style="margin:4px 0 0">${pct(combosOf(w) / 1326, 1)} of all hands</p><div class="mg small-grid" style="margin-top:8px"></div>`).join('')}` : ''}`;
    if (d.solved) $$('.mg', el).forEach((m, i) => rangeGrid(m, d.others[i][1]));
    return;
  }
  const isMine = classNow(d.seat) === h, fair = isMine && handNow(d).worth, mine = isMine && !fair ? exactly(d) : undefined, p = mine ? mine.strat : c.p, best = p.indexOf(Math.max(...p)), list = (c.hands || []).sort((a, b) => b.ev - a.ev), first = fair ? rep.fair : mine || list[0];
  const made = first ? CATEGORY[categoryOf(evalHand([parseCard(first.combo.slice(0, 2)), parseCard(first.combo.slice(2)), ...rep.board]))] : '';
  // Every suit of this hand, to click the one you have. Cards on the board are left out, and cards of another player's hand can't be clicked.
  const yours = cardsOf(d.seat), taken = Object.entries(hands).flatMap(([s, cards]) => (+s === d.seat ? [] : cards)).filter(Boolean), free = x => !taken.some(c => x.includes(c));
  const suits = `<p class="mute small" style="margin:10px 0 6px">Click the cards you have:</p><div class="pairs">${CLASS_COMBOS[h].map(comboStr).filter(x => !board().some(c => x.includes(c))).reverse().map(x => {
    const two = [x.slice(0, 2), x.slice(2)]; return `<button type="button" class="pair" data-hand="${x}" aria-label="${two.map(c => c[0] + SUIT[c[1]]).join(' ')}" aria-pressed="${yours.every(c => two.includes(c))}" ${free(x) ? '' : 'disabled'}>${two.map(c => cardHTML(c, 'sm')).join('')}</button>`;
  }).join('')}</div>`;
  const swatch = i => `<i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${cols[i]};margin-right:6px"></i>`;
  el.innerHTML = `${top}<div class="row between"><h2>${mine || fair ? cardsOf(d.seat).map(chip).join('') : CLASS_NAMES[h]}</h2><span class="mute small">${esc(made)}${pinned != null ? `${made ? ' · ' : ''}kept` : ''}</span></div>${suits}` + (fair ? `<table style="margin-top:10px"><thead><tr><th>Action</th><th>Worth</th></tr></thead><tbody>${d.actions.map((a, i) => `<tr><td>${swatch(i)}${esc(a.label)}</td><td>${num(fair[i])} bb</td></tr>`).join('')}</tbody></table>
      <p class="mute small" style="margin-top:10px">${who} hardly ever plays these cards this way, so this shows what each action wins from here on average, if you play well afterwards. Folding is 0.</p>` : !mine && c.w < (d.solved ? 1e-6 : 0.005) ? `<p class="mute small">${who} doesn't have this hand here.</p>`
    : `<p style="margin:10px 0">${p[best] > 0.95 ? `${esc(d.actions[best].label)}.` : `Mostly ${esc(d.actions[best].label.toLowerCase())}, sometimes something else.`}</p>
      <table><thead><tr><th>Action</th><th>How often</th></tr></thead><tbody>${d.actions.map((a, i) => `<tr><td>${swatch(i)}${esc(a.label)}</td><td>${pct(p[i], 0)}</td></tr>`).join('')}</tbody></table>
      ${list.length ? `<div class="scroll detail" style="margin-top:14px"><table><thead><tr><th>Cards</th><th>Plays</th><th>EV</th><th>Equity</th></tr></thead><tbody>${list.map(x => `<tr${x === mine ? ' class="mine"' : ''}${free(x.combo) ? ` data-hand="${x.combo}"` : ''}><td>${cardHTML(x.combo.slice(0, 2), 'sm')}${cardHTML(x.combo.slice(2), 'sm')}</td>
        <td><div class="mini">${x.strat.map((q, a) => `<span style="width:${q * 100}%;background:${cols[a]}"></span>`).join('')}</div></td><td>${num(x.ev)}</td><td>${pct(x.equity, 0)}</td></tr>`).join('')}</tbody></table></div>
      <p class="mute small" style="margin-top:10px">EV is how much of the pot the hand wins on average, in bb. Equity is how often it wins if nobody bets again.</p>` : ''}`);
  $$('[data-hand]', el).forEach(b => b.onclick = async () => {                    // the rows with the numbers can be clicked too
    const x = b.dataset.hand; hands[d.seat] = [x.slice(0, 2), x.slice(2)]; pinned = null; await render(); $(`#hdSide .pair[data-hand="${x}"]`)?.focus({ preventScroll: true });
  });
}
function heat(v, lo, hi) {
  const t = Math.max(0, Math.min(1, (v - lo) / (hi - lo))) || 0, a = [63, 122, 214], m = [70, 78, 92], b = [229, 72, 77];
  const blend = (x, y, k) => x.map((q, i) => Math.round(q + (y[i] - q) * k));
  return `rgb(${(t < 0.5 ? blend(a, m, t * 2) : blend(m, b, (t - 0.5) * 2)).join(',')})`;
}

// ---------------- everything that is not a decision: dealing, solving, the end of the hand ----------------
const rangeGrid = (el, w) => drawGrid(el, h => ({ segs: [['var(--call)', 1]], fill: w[h], dim: w[h] < 0.005 }));
function scene({ title, text, body = '', ranges = [] }) {
  $('#hdPlay').hidden = true; const el = $('#hdScene'); el.hidden = false;
  el.innerHTML = `<h2>${esc(title)}</h2><p class="mute" style="margin:8px 0 0">${esc(text)}</p>${body}${ranges.length ? `<div class="tb-ranges">${ranges.map(([name, w]) => `<div><b>${esc(name)}</b> <span class="mute small">${pct(combosOf(w) / 1326)} of hands</span><div class="mg"></div></div>`).join('')}</div>` : ''}`;
  $$('.mg', el).forEach((m, i) => rangeGrid(m, ranges[i][1]));
  $$('[data-go]', el).forEach(b => b.onclick = () => (b.dataset.go === 'new' ? newHand() : go(steps.slice(0, -1))));
  return el;
}
const endButtons = back => `<div class="row" style="margin-top:16px"><button type="button" class="${back ? 'ghost' : 'primary'}" data-go="new">New hand</button><button type="button" class="${back ? 'primary' : 'ghost'}" data-go="back">Back one step</button></div>`;
const startRanges = (spot, pot) => whoOf(spot).map((p, i) => [nameOf(pot, p), classWeights(spot.weights?.[i] || parseRange(texts(spot)[i]))]);
const rangesNow = pot => still().map(i => [nameOf(pot, rep.who[i]), rep.ranges[i].map((x, h) => x / CLASS_SIZE[h])]);

const deck = used => `<div class="deck">${[...'shdc'].map(s => `<div class="prow">${[...'AKQJT98765432'].map(r => `<button type="button" class="pc s-${s}" data-c="${r + s}" aria-pressed="false" ${used.includes(r + s) ? 'disabled' : ''}>${r === 'T' ? '10' : r}<i>${SUIT[s]}</i></button>`).join('')}</div>`).join('')}</div>`;
const randomCards = (used, n) => { const left = [...'shdc'].flatMap(s => [...'AKQJT98765432'].map(r => r + s)).filter(c => !used.includes(c)); return Array.from({ length: n }, () => left.splice(Math.floor(Math.random() * left.length), 1)[0]); };

function dealFlop(pot) {
  const same = lastFlop && !lastFlop.some(c => held().includes(c)), deal = cards => { lastFlop = cards; const sizes = sizesFor(pot); go([...steps, { k: 'flop', cards, sizes, light: need(pot, sizes)?.light || 0, extra: extraHands(pot) }]); };
  const callers = pot.names.filter((_, p) => p !== pot.raiser), one = pot.raiser == null ? (pot.ranges ? `Nobody raised before the flop, so only ${pot.names.at(-1)}, who acts last, gets all of these. The others get one.` : '') : pot.ranges ? `${list(callers)} only called before the flop, so they get one size here.` : pot.raiser === 1 ? `${callers[0]} only called before the flop, so ${callers[0]} gets one size for betting first.` : '';
  const el = scene({ title: 'Deal the flop', text: `${list(pot.names)} see the flop. Pick three cards.`, ranges: startRanges(pot, pot),
    body: `<div class="deal">${deck(held())}<div><div class="row"><button type="button" class="ghost" id="hdRandom">Random flop</button>${same ? `<button type="button" class="ghost" id="hdSame">Same flop as before ${lastFlop.map(chip).join('')}</button>` : ''}</div>
      <h3 style="margin-top:18px">Bet sizes on the flop, in % of the pot</h3><div class="row picks" id="hdSizes" role="group" aria-label="Bet sizes on the flop" style="margin-top:8px"></div>${pot.ranges ? '<div class="row picks" style="margin-top:10px"><button type="button" class="ghost sm" id="hdRiver">Also plan bets on the river</button><span class="mute small">A bit more exact, but much slower</span></div>' : ''}<p class="small" id="hdNeed" role="status" style="margin:8px 0 0"></p>
      <p class="mute small" style="margin:8px 0 0">${pot.ranges && fewSizes() ? 'The river always has all six sizes. The turn has three of them, or all six when only two players are left.' : 'The turn and river always have all six sizes.'} A bet of more than two thirds of the stack becomes all-in. ${esc(one)} The flop is solved as soon as you pick the third card.</p></div></div>` });
  $$('.pc', el).forEach(b => b.onclick = () => {
    const c = b.dataset.c; picked = picked.includes(c) ? picked.filter(x => x !== c) : [...picked, c];
    b.setAttribute('aria-pressed', picked.includes(c)); if (picked.length === 3) deal(picked);
  });
  $('#hdRandom').onclick = () => deal(randomCards(held(), 3)); if (same) $('#hdSame').onclick = () => deal(lastFlop);
  sizeButtons(pot);
}
// Bet sizes on the flop: the ones chosen last for this kind of pot, or else as many as this computer solves in a good time
let costs = new WeakMap();
const quick = pot => (pot.ranges ? 60 : 120);            // how long a flop may take, in seconds, before the page starts with less
const fits = need => !need || need.bytes <= solverSettings().memLimit * 1e6, kindOf = pot => pot.level + (pot.ranges ? '-3' : '');
// { bytes, seconds, light } on a flop of three suits. No flop takes more. light: see flopSizes. With three players, bets on the river take
// most of the time, so they are only planned from the start if that is quick here or if you choose it.
function need(pot, sizes) {
  if (!costs.has(pot)) costs.set(pot, {});
  const seen = costs.get(pot), of = light => ({ ...cost(spotJob({ ...pot, ...flopSizes(pot, sizes, light), board: ['Kh', '7d', '2c'] }), sizes.length), light }), river = local.get('flopRiver', null);
  if (!(sizes in seen)) try {
    let it = of(0); if (pot.ranges && !(river ?? (fits(it) && it.seconds <= quick(pot)))) { it = of(1); if (!fits(it) || it.seconds > solverSettings().maxSeconds) it = of(2); }
    seen[sizes] = it;
  } catch { seen[sizes] = null; }
  return seen[sizes];
}
function sizesFor(pot) {
  const saved = local.get('flopSizes', {})[kindOf(pot)]?.filter(x => BET_SIZES.includes(x)); if (saved?.length) return saved;
  return (pot.ranges ? [[33, 75]] : [BET_SIZES, [33, 75, 125], [33, 75]]).find(l => fits(need(pot, l)) && need(pot, l)?.seconds <= quick(pot)) || [33];
}
function sizeButtons(pot) {
  const sizes = sizesFor(pot), it = need(pot, sizes), { bytes, seconds: t } = it || {}, ok = !cardKnown() || fits(it), more = !ok && memoryFor(bytes), { maxSeconds, memLimit } = solverSettings();
  $('#hdSizes').innerHTML = pickButtons(BET_SIZES, sizes);
  if (pot.ranges) { const b = $('#hdRiver'), on = !!it && !it.light; b.setAttribute('aria-pressed', on); b.onclick = () => { local.set('flopRiver', !on); costs = new WeakMap(); sizeButtons(pot); }; }
  $$('#hdSizes button').forEach(b => b.onclick = () => {
    const x = +b.dataset.x, next = sizes.includes(x) ? sizes.filter(y => y !== x) : BET_SIZES.filter(y => y === x || sizes.includes(y));
    if (next.length) { local.set('flopSizes', { ...local.get('flopSizes', {}), [kindOf(pot)]: next }); sizeButtons(pot); }
  });
  $('#hdNeed').innerHTML = !it ? '' : !cardKnown() ? 'Looking at your graphics card…' : ok ? `Solving the flop takes about <b>${fmtTime(Math.min(t, maxSeconds))}</b> and ${gb(bytes)} of memory.${t > maxSeconds ? ' It stops at your time limit, so it will be less exact.' : ''}${it.light > 1 ? ' To save time and memory, nobody raises on this flop, so players bet too often in this answer.' : ''}`
    : `<span class="neg">This needs ${gb(bytes)} of memory, more than your ${memLimit / 1000} GB limit.</span> Turn off ${pot.ranges && !it.light ? 'the river bets' : 'a size'}${more ? ` or <button type="button" class="ghost sm" id="hdMore">allow ${more / 1000} GB</button>` : '.'}`;
  if (more) $('#hdMore').onclick = () => setMemory(more);
  $('#hdScene .deck').inert = !ok; $('#hdRandom').disabled = !ok; if ($('#hdSame')) $('#hdSame').disabled = !ok;
}
function dealNext(pot) {
  const street = STREETS[rep.street], used = [...board(), ...held()], deal = card => go([...steps, { k: 'card', c: parseCard(card), card, spot: nextSpot(card) }]);
  const el = scene({ title: `Deal the ${street}`, text: `The betting on the ${STREETS[rep.street - 1]} is over. Pick the ${street} card.`, ranges: rangesNow(pot),
    body: `<div class="deal">${deck(used)}<div><button type="button" class="ghost" id="hdRandom">Random card</button></div></div>` });
  $$('.pc', el).forEach(b => b.onclick = () => deal(b.dataset.c));
  $('#hdRandom').onclick = () => deal(randomCards(used, 1)[0]);
}
function drawWorking(part, s) {
  const what = `${SEATS[s.n.player]}'s ${s.n.actions[s.a].label.toLowerCase()}`, size = part.t.nodes.length;
  if (part.error) {
    const el = scene({ title: 'This size could not be worked out', text: part.error, body: '<div class="row" style="margin-top:16px"><button type="button" class="primary" id="hdRetry">Try again</button><button type="button" class="ghost" data-go="back">Back one step</button></div>' });
    $('#hdRetry').onclick = () => { part.error = null; render(); }; $('[data-go]', el).addEventListener('click', () => { part.error = null; }); return;
  }
  scene({ title: `Working out the answers to ${what}`, text: `The ready-made ranges only know the usual sizes. Your computer now works out which hands raise this much, and how everyone should answer.${size > 2000 ? ' This takes longest for the first seats, because so many players are left.' : ''}`,
    body: '<div class="prog" style="margin-top:14px"><span id="hdProg"></span></div><div class="row" style="margin-top:10px"><button type="button" class="ghost sm" data-go="back">Stop and go back</button><span class="mute small" id="hdStatus" role="status"></span></div>' });
  drawProgress();
}
function drawSolving(pot, { spot, level, from, typed }) {
  scene({ title: typed ? `Solving ${nameOf(pot, steps[from].p)}'s ${steps[from].label.toLowerCase().replace('bet ', 'bet of ')}` : `Solving this ${STREETS[board().length - 3]}`, text: typed ? `This works out which hands ${steps[from].kind !== 'raise' ? 'bet' : 'raise'} this much, and how to answer it with the usual sizes.` : level ? 'With more bet sizes, and the hands everyone still has here.' : 'This works out every decision from here to the river. It takes the longest on the flop.', ranges: startRanges(spot, pot),
    body: '<div class="prog" style="margin-top:14px"><span id="hdProg"></span></div><div class="row" style="margin-top:10px"><button type="button" class="ghost sm" id="hdStop">Stop and use what is there</button><span class="mute small" id="hdStatus" role="status"></span></div>' });
  $('#hdStop').onclick = e => { e.target.disabled = true; levels[level].client.stop(); };
  drawProgress();
}
function drawFailed() {
  const back = steps.length > 1;
  const el = scene({ title: 'This spot could not be solved', text: failed.message, body: `<div class="row" style="margin-top:16px"><button type="button" class="primary" id="hdRetry">Try again</button>${back ? '<button type="button" class="ghost" data-go="back">Back one step</button>' : ''}</div>` });
  $('[data-go]', el)?.addEventListener('click', () => { failed = null; });
  $('#hdRetry').onclick = () => { failed = null; render(); };
}
const list = names => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);
// The hand ends before the flop, or it can't be played after it
function drawTableEnd(e) {
  const names = e.alive.map(p => SEATS[p]), ranges = rangesAt(e), show = e.alive.map(p => [SEATS[p], ranges[p]]), pot = num(e.pot, 1);
  if (e.type === 'win') scene({ title: `${names[0]} wins the pot`, text: `Everyone else folded. The pot was ${pot} bb.`, body: endButtons() });
  else if (e.type === 'allin') scene({ title: `${list(names)} are all-in`, text: `The pot is ${pot} bb, and the cards decide. These are the hands they get here with:`, body: endButtons(), ranges: show });
  else scene({ title: `${list(names)} see the flop`, text: 'Too few hands get here to play this pot after the flop. Go back and pick something more common.', body: endButtons(true), ranges: show });
}
// The hand ends after the flop: a fold, an all-in or a showdown
function drawEnd(pot) {
  const on = still(), names = on.map(i => nameOf(pot, rep.who[i])), total = num(rep.pot, 1), wins = on.map((i, k) => `${names[k]}${k ? '' : ' wins'} ${pct(rep.share?.[i])}${k ? '' : ' of it'}`), shares = rep.share ? ` On average ${list(wins)}.` : '';
  if (rep.type === 'fold') {
    const loser = nameOf(pot, steps.at(-1).p), [top, second] = [...rep.contrib].sort((a, b) => b - a);   // the part of the last bet that nobody called goes back
    return scene({ title: `${names.find(x => x !== loser)} wins the pot`, text: `${pot.ranges ? 'Everyone else' : loser} folded. The pot was ${num(rep.pot - top + second, 1)} bb.`, body: endButtons() });
  }
  scene({ title: rep.type === 'show' ? 'Showdown' : `${list(names)} are all-in`, text: `The pot is ${total} bb${rep.type === 'show' ? '' : ', and the cards decide'}.${shares} These are the hands they get here with:`, body: endButtons(), ranges: rangesNow(pot) });
}
