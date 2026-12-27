// Below the hand on the solver page: set up any spot yourself, saved spots, and the solver settings.
import { parseRange, parseCards, removeDead, classWeights } from '../engine/poker.js';
import { parseSizes } from '../engine/postflop.js';
import { POST, SEATS } from '../engine/table.js';
import { estimate } from '../solver/coordinator.js';
import { GpuSolver } from '../solver/gpu.js';
import { $, $$, esc, miniGrid, cardHTML, editRange, pickCard, combosOf } from './common.js';
import { local, listSpots, addSpot, deleteSpot } from '../storage.js';

const BB_DEFEND = '22-99, A2s-AJs, K2s-KJs, Q5s-QJs, J7s+, T7s+, 97s+, 86s+, 75s+, 64s+, 54s, A2o-AJo, K9o-KJo, QTo+, JTo, T9o';
const BTN_OPEN = '22+, A2s+, K2s+, Q4s+, J6s+, T6s+, 96s+, 85s+, 74s+, 64s+, 53s+, 43s, A2o+, K8o+, Q9o+, J9o+, T9o';
// Bet sizes for flops: one per street, so a flop fits in memory. Without raises on the
// flop both players bet it far too often, so they are on unless that needs too much memory.
export const SIZES = { ob: '33 / 75 / 75', ib: '33 / 75 / 75', ai: false };
export const RAISES = { none: { rs: '', mr: 0 }, flop: { rs: '60 / / ', mr: 1 } };
// Hands from the table: choose the sizes on the flop, and get all of them on the turn and river, which are solved again when
// their card is dealt (see solver.js). Until then the flop solve plays them with one size.
export const BET_SIZES = [33, 50, 75, 100, 125, 150];
const ALL = BET_SIZES.join(', ');
// Someone who only called a raise before the flop rarely bets first, so that player gets one size for it. This saves a quarter of the memory
// or more. If nobody raised (raiser is null), both get all of them.
// Three players: only the last raiser gets all of them, or the last to act if nobody raised. That takes far more memory, so it can also be
// done `light`:
//   1 = without bets on the river until it is dealt. The turn then also has a bet of 260%, as much as 75% on the turn and again on the river.
//       Without it, strong hands could not win enough later, and would raise too early.
//   2 = without bets on the river, and without raises on the flop
export function flopSizes(pot, sizes, light = 0) {
  const l = sizes.join(', '); if (!pot.ranges) return { ob: `${pot.raiser === 1 ? sizes[0] : l} / 75 / 75`, ib: `${l} / 75 / 75`, ...RAISES.flop, ai: false };
  const most = pot.raiser ?? pot.ranges.length - 1; return { bs: pot.ranges.map((_, p) => `${p === most ? l : sizes[0]} / ${light === 1 ? '75, 260' : 75} / ${light ? '' : 75}`), ...(light > 1 ? RAISES.none : RAISES.flop), ai: false };
}
const LATER = { turn: { ob: ` / ${ALL} / 75`, ib: ` / ${ALL} / 75`, rs: '60', mr: 1, ai: false }, river: { ob: ALL, ib: ALL, rs: '60', mr: 1, ai: false } };

// Your own spot works the same way: pick the sizes for the street it starts on. own: that spot, for the sizes once another card is dealt.
// players: three on the turn is a lot of work, so without a good graphics card there are fewer sizes (see fewSizes).
export function laterSizes(street, own, players = 2) {
  const l = LATER[street]; if (!own) return players > 2 ? { ...l, bs: Array(players).fill(street === 'turn' && fewSizes() ? ' / 33, 75, 150 / 75' : l.ib) } : l;
  return { ob: /\d/.test(own.ob) ? l.ob : '', ib: /\d/.test(own.ib) ? l.ib : '', ...(own.mr ? { rs: l.rs, mr: l.mr } : RAISES.none), ai: !!own.ai }; // someone who may not bet or raise can't do it later either
}
// What is picked in the form, from a spot's sizes as text, and back. street: 0 = the spot starts on the flop, 1 = turn, 2 = river.
export function picksOf(p, street) {
  const on = text => { try { const l = parseSizes(text); return Array.isArray(l[0]) ? l[street] || [] : l; } catch { return []; } };
  return { ob: on(p.ob), ib: on(p.ib), raises: +p.mr > 0 && on(p.rs).length > 0, ai: !!p.ai };
}
export function textOf(picks, street) {
  const text = (now, later) => [0, 1, 2].map(i => (i === street ? now : i > street ? later : '')).join(' / '), bets = l => (l.length ? text(l.join(', '), '75') : '');
  return { ob: bets(picks.ob), ib: bets(picks.ib), ...(picks.raises ? { rs: text('60', street ? '60' : ''), mr: 1 } : RAISES.none), ai: picks.ai };
}
export const pickButtons = (options, on) => options.map(x => `<button type="button" class="ghost sm" data-x="${x}" aria-pressed="${on.includes(x)}">${x}</button>`).join('');

// names: who acts first and last. ob, ib, rs: bet and raise sizes, in % of the pot. mr: most raises in one round. ai: always add all-in.
// The spot the form starts with, until you solve one of your own
export const FIRST_SPOT = { names: ['BB', 'BTN'], board: ['Kh', '7d', '2c'], pot: 5.5, stack: 97.5, ...SIZES, ...RAISES.flop, oop: BB_DEFEND, ip: BTN_OPEN };
const CORES = Math.max(1, Math.min(16, (navigator.hardwareConcurrency || 4) - 1));
const DEFAULT_SET = { target: 0.5, maxSeconds: 300, memLimit: 2000, threads: CORES, card: 1 };
const STREETS = ['flop', 'turn', 'river'];
let S = null, picks = null, options = BET_SIZES, saved = local.get('solverSettings', {}), settings = { ...DEFAULT_SET, ...saved }, estTimer = null, client = null, play = null;
const listeners = [];

// The graphics card, once it has been found and measured: { name, size, max, speed }, or null. A slow one is only used if you choose it.
let card = null, finding = null, looked = false;
const GOOD = 0.05, onCard = () => !!card && !!settings.card, work = () => 1.2e9 * Math.max(0.1, Math.min(1, 4 * card.speed)); // work: a slow card gets smaller pieces, so the screen stays smooth
export const cardKnown = () => looked, fewSizes = () => !(onCard() && card.speed >= 0.3);
export const findCard = () => (finding ??= client.card().catch(() => null).then(found => {
  card = found; looked = true;
  if (card) settings = { ...DEFAULT_SET, card: +(card.speed >= GOOD), memLimit: card.speed >= 0.3 ? 4000 : DEFAULT_SET.memLimit, ...saved };
  showSettings(); listeners.forEach(fn => fn());
}));

// { target (% of pot), maxSeconds, memLimit (MB), threads, card: { work } to use the graphics card, or null }. Wait for findCard() before a solve.
export const solverSettings = () => ({ ...settings, threads: Math.max(1, Math.min(settings.threads || 1, CORES)), card: onCard() ? { work: work() } : null });
export const onSettings = fn => listeners.push(fn);
export const solverInputs = () => (S ? { ...S, ...formValues() } : null);
export const gb = bytes => (bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(bytes / 1e6)) + ' MB');
// What a solve takes: { bytes, seconds }. The time is a rough guess, from a typical desktop. guess: that time before it is corrected
// by how long the last long solve on this computer really took (see learnSpeed). sizes: how many bet sizes the flop has.
const ROUNDS = { 1: 50, 0.5: 70, 0.3: 95, 0.1: 200 };
const speedKey = (card, players) => (card ? 'cardSpeed' : 'solveSpeed') + (players > 2 ? '3' : '');
const speed = players => { const s = local.get(speedKey(onCard(), players), 1); return s > 0.05 && s < 50 ? s : 1; };
export function cost({ cfg, weights }, sizes = 1, target = settings.target) {
  const { threads } = solverSettings(), eff = threads <= 8 ? threads * 0.96 : 7.7 + (threads - 8) * 0.31, players = weights.length; let bytes, guess;
  const three = n => ROUNDS[target] / 70 * (60 + 15 * n) * (1 + 0.15 * Math.min(2, sizes - 1)); // rounds with three players, for a tree with n billion numbers
  if (onCard()) { const g = new GpuSolver(cfg, weights, card, { work: work(), limit: settings.memLimit * 1e6 }); const n = g.plan.numbers / 1e9; bytes = g.bytes; guess = 0.5 + (players > 2 ? three(n) * (0.06 + n) : ROUNDS[target] * n * 0.26 * (1 + 0.1 * (sizes - 1))) / card.speed; }
  else { bytes = estimate(cfg, weights).bytes; const n = bytes / 8e9; guess = players > 2 ? 3 + three(n) * 80 * n / eff : (3 + ROUNDS[target] * bytes / 1e9 * 5.6 / eff) * (1 + 0.15 * (sizes - 1)); }
  return { bytes, guess, players, seconds: guess * speed(players) };
}
export function learnSpeed({ guess, players }, done) { if (done.converged && done.card === onCard() && guess > (done.card ? 1.5 : 15)) local.set(speedKey(done.card, players), done.elapsed / guess); }

// The smallest memory limit in the menu that is enough, in MB, and choosing it
export const memoryFor = bytes => [...$('#svMem').options].map(o => +o.value).find(mb => bytes <= mb * 1e6);
export function setMemory(mb) { $('#svMem').value = mb; $('#svMem').dispatchEvent(new Event('change')); }

// A spot as shown on the page -> what the solver needs. Throws a readable error if something is missing.
// Ranges are text (see texts), or the weight of each of the 1326 combos for every player (weights). Bet sizes: ob and ib, or bs with one text for each player.
export const texts = p => p.ranges || [p.oop, p.ip];
export function spotJob(p) {
  const cards = []; for (const c of p.board) { if (!c) break; cards.push(c); }
  if (cards.length < 3) throw new Error('Pick at least the three flop cards.');
  if (!(p.pot > 0)) throw new Error('Pot must be more than 0.');
  if (!(p.stack >= 0)) throw new Error('Stack must be 0 or more.');
  const board = parseCards(cards.join('')), bet = p.stack > 0;
  const cfg = { board, pot: p.pot, stack: p.stack, bets: (p.bs || [p.ob, p.ib]).map(t => (bet ? parseSizes(t) : [])), raises: parseSizes(p.rs), maxRaises: p.mr, addAllIn: !!p.ai && bet, allInAt: 0.67, ...(p.start && { start: p.start }) };
  const weights = p.weights || texts(p).map(parseRange);
  if (weights.some(w => !removeDead(w, board).some(x => x > 0))) throw new Error('Each range needs at least one hand that fits this board.');
  return { cfg, weights };
}

// solver: the page's SolverClient. onPlay(spot): solve this spot and show it as a hand.
export function initSetup({ solver, onPlay, restore }) {
  client = solver; play = onPlay;
  const edited = (k, key) => (text, seat) => { S[key] = text; if (seat) S.names = namesWith(S.names, k, seat); renderRanges(); renderSizes(); };
  $('#svOOP').onclick = () => editRange(rangeLabel(0), S.oop, edited(0, 'oop'));
  $('#svIP').onclick = () => editRange(rangeLabel(1), S.ip, edited(1, 'ip'));
  $('#svForm').addEventListener('submit', e => { e.preventDefault(); submit(); });
  $('#svForm').addEventListener('input', () => queueEstimate());
  $('#svSave').onclick = saveForm;
  $('#svThreads').innerHTML = Array.from({ length: CORES }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
  for (const [key, id] of Object.entries(MENUS)) $(id).onchange = () => { saved = { ...saved, [key]: +$(id).value }; settings = { ...settings, ...saved }; local.set('solverSettings', saved); showSettings(); listeners.forEach(fn => fn()); };
  showSettings();
  fill(restore || local.get('solverInputs3', null) || FIRST_SPOT);
  $('#svOwn').ontoggle = () => { if ($('#svOwn').open) queueEstimate(); };
  onSettings(queueEstimate);
  refreshSaved();
}
const MENUS = { target: '#svAcc', maxSeconds: '#svTime', memLimit: '#svMem', threads: '#svThreads', card: '#svCard' };
function showSettings() {
  for (const [key, id] of Object.entries(MENUS)) { $(id).value = settings[key]; if (!$(id).value) $(id).value = settings[key] = DEFAULT_SET[key]; } // a saved value the menu no longer has
  $('#svCard').parentElement.hidden = !card; $('#svThreads').parentElement.hidden = onCard();
}
// Solves what the form says. Returns false (with a message in the form) if the spot is not complete.
export function submit() {
  const err = $('#svErr'), spot = { ...S, ...formValues() }; err.textContent = '';
  try { spotJob(spot); } catch (e) { err.textContent = e.message; return false; }
  local.set('solverInputs3', spot);
  play(spot);
  return true;
}
// The names [acts first, acts last] once player k gets the opening chart of a seat. A name that can't be right is dropped: the
// button never acts first after the flop, the small blind never last, and both players must be in the right order.
export function namesWith(names, k, seat) {
  const out = [names?.[0] ?? null, names?.[1] ?? null], order = s => POST[SEATS.indexOf(s)];
  out[k] = seat === ['BTN', 'SB'][k] ? null : seat;
  if (out[k] && order(out[0]) >= order(out[1])) out[1 - k] = null;
  return out;
}
export function fill(p) {
  S = { board: [...p.board, null, null, null, null, null].slice(0, 5), oop: p.oop, ip: p.ip, names: p.names || null };
  picks = picksOf(p, startStreet()); options = [...new Set([...BET_SIZES, ...picks.ob, ...picks.ib])].sort((a, b) => a - b); // an older saved spot can have other sizes
  $('#svPot').value = p.pot; $('#svStack').value = p.stack; $('#svErr').textContent = '';
  renderBoard(); renderRanges(); renderSizes(); queueEstimate();
}
// Puts a spot in the form and shows the form, so it can be changed or saved
export function openForm(spot) { fill(spot); $('#svOwn').open = true; $('#svOwn').scrollIntoView({ block: 'start' }); }
function formValues() {
  return { pot: +$('#svPot').value, stack: +$('#svStack').value, ...textOf(picks, startStreet()) };
}
const boardCards = () => { const b = []; for (const c of S.board) { if (!c) break; b.push(c); } return b; };
const startStreet = () => Math.max(0, boardCards().length - 3);

function renderBoard() {
  const el = $('#svBoard');
  el.innerHTML = [0, 1, 2, 3, 4].map(i => `<button type="button" class="slot${i > 2 ? ' opt' : ''}" data-i="${i}" aria-label="${['Flop card 1', 'Flop card 2', 'Flop card 3', 'Turn', 'River'][i]}">${S.board[i] ? cardHTML(S.board[i]) : i > 2 ? '<small>' + (i === 3 ? 'Turn' : 'River') + '</small>' : '+'}</button>`).join('');
  $$('.slot', el).forEach(b => b.onclick = () => {
    const i = +b.dataset.i;
    pickCard(b, S.board.filter((c, k) => c && k !== i), c => {
      S.board[i] = c || null;
      if (!c) for (let k = i + 1; k < 5; k++) S.board[k] = null;
      renderBoard(); renderRanges(); renderSizes(); queueEstimate();
      const next = S.board.findIndex(x => !x);
      if (c && next >= 0 && next < 3) $(`.slot[data-i="${next}"]`, el).click();
    });
  });
  const n = boardCards().length;
  $('#svStreet').textContent = n >= 3 ? ['Starts on the flop', 'Starts on the turn', 'Starts on the river'][n - 3] : 'Pick at least the flop';
}
const rangeLabel = k => `Hands ${S.names?.[k] || ['the first player', 'the last player'][k]} can still have on the ${STREETS[startStreet()]}`;
function renderRanges() {
  let dead = [];
  try { dead = parseCards(boardCards().join('')); } catch { /* shown on solve */ }
  for (const [id, order, txt, k] of [['svOOP', 'Acts first', S.oop, 0], ['svIP', 'Acts last', S.ip, 1]]) {
    const el = $('#' + id);
    let cw, n = 0;
    try { const w = parseRange(txt); cw = classWeights(w); n = removeDead(w, dead).reduce((a, b) => a + b, 0); } catch { cw = new Float64Array(169); }
    el.innerHTML = `<div class="mg"></div><div><b>${esc(rangeLabel(k))}</b><span>${order} · ${n.toFixed(0)} combos · ${(combosOf(cw) / 13.26).toFixed(0)}% of hands</span></div><span class="mute small">Edit</span>`;
    miniGrid($('.mg', el), cw);
  }
}
function renderSizes() {
  const el = $('#svSizes'), street = startStreet(), who = k => esc(S.names?.[k] || ['First player', 'Last player'][k]);
  const row = (key, label, html) => `<div role="group" aria-label="${label}"><b class="small">${label}</b><div class="row picks" data-key="${key}" style="margin-top:6px">${html}</div></div>`;
  const toggle = (key, label) => `<button type="button" class="ghost sm" data-x="${key}" aria-pressed="${picks[key]}">${label}</button>`;
  const later = ['The turn and river get all six sizes when you deal them.', 'The river gets all six sizes when you deal it.', ''][street];
  el.innerHTML = row('ob', `${who(0)} can bet, in % of the pot`, pickButtons(options, picks.ob)) + row('ib', `${who(1)} can bet, in % of the pot`, pickButtons(options, picks.ib)) + row('more', 'Also allow', toggle('raises', 'Raises') + toggle('ai', 'All-in at any time'))
    + `<p class="mute small" style="margin:0">Pick what each player may do on the ${STREETS[street]}. The solver works out how often to do it with every hand. More choices need more memory and time. A raise is 60% of the pot. ${later}</p>`;
  $$('button', el).forEach(b => b.onclick = () => {
    const key = b.parentElement.dataset.key, x = b.dataset.x;
    if (key === 'more') picks[x] = !picks[x]; else picks[key] = options.filter(y => (y === +x) !== picks[key].includes(y));
    renderSizes(); $(`[data-key="${key}"] [data-x="${x}"]`, el).focus(); queueEstimate();
  });
}
function queueEstimate() {
  clearTimeout(estTimer);
  if (!$('#svOwn').open) return;                                         // nobody sees it
  estTimer = setTimeout(() => {
    const el = $('#svEst');
    try {
      const e = cost(spotJob({ ...S, ...formValues() })), over = e.bytes > settings.memLimit * 1e6, more = over && memoryFor(e.bytes);
      el.innerHTML = `Needs about <b class="${over ? 'neg' : ''}">${gb(e.bytes)}</b> of memory${over ? `, more than your ${settings.memLimit / 1000} GB limit. Turn something off${more ? ` or <button type="button" class="ghost sm">allow ${more / 1000} GB</button>` : '.'}` : ''}`;
      if (more) $('button', el).onclick = () => setMemory(more);
    } catch (err) { el.textContent = err.message; }
  }, 250);
}

// ---------------- saved spots ----------------
async function refreshSaved() {
  const { where, spots } = await listSpots();
  const ul = $('#svSaved');
  ul.innerHTML = spots.length ? spots.map(s => `<li><button type="button" class="load" data-id="${esc(s.id)}">${esc(s.name || 'Spot')}<small>${esc((s.board || []).filter(Boolean).join(' '))} · pot ${esc(s.pot)}bb</small></button><button type="button" class="del" data-del="${esc(s.id)}" aria-label="Delete ${esc(s.name || 'spot')}">✕</button></li>`).join('')
    : `<li class="mute small">No saved spots yet${where === 'browser' ? ' (kept in this browser)' : ''}.</li>`;
  $$('[data-id]', ul).forEach(b => b.onclick = () => { const s = spots.find(x => x.id === b.dataset.id); if (s) { fill(s); submit(); } });
  $$('[data-del]', ul).forEach(b => b.onclick = async () => { b.disabled = true; await deleteSpot(b.dataset.del); refreshSaved(); });
}
function saveForm() {
  if ($('#svName')) return;
  const def = `${boardCards().join('')} · ${$('#svPot').value}bb`;
  $('#svSave').parentElement.insertAdjacentHTML('afterend', `<div class="row" id="svNameRow" style="margin-top:8px"><input id="svName" maxlength="60" value="${esc(def)}" aria-label="Spot name" style="flex:1"><button type="button" class="primary sm" id="svNameOk">Save</button><button type="button" class="ghost sm" id="svNameNo">Cancel</button></div>`);
  const inp = $('#svName'); inp.select();
  const done = () => $('#svNameRow')?.remove();
  $('#svNameNo').onclick = done;
  const ok = async () => {
    $('#svNameOk').disabled = true;
    try { await addSpot({ name: inp.value.trim() || def, oop: S.oop, ip: S.ip, ...(S.names && { names: S.names }), board: boardCards(), ...formValues() }); done(); refreshSaved(); }
    catch (e) { $('#svErr').textContent = e.message; done(); }
  };
  $('#svNameOk').onclick = ok;
  inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); ok(); } if (e.key === 'Escape') done(); };
}
export { listSpots };
