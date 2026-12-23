// Preflop page: big-blind defence against an open, solved with the preflop model (engine/preflop.js).
// Calibrate (engine/calibrate.js) replaces the model's fixed position edge with results from real flop solves.
import { CLASS_NAMES, CLASS_SIZE, parseRange, classWeights } from '../engine/poker.js';
import { PreflopSolver, defaultSizes, postflopSpot, sizesOk } from '../engine/preflop.js';
import { FLOP_COUNTS } from '../engine/flop-sample.js';
import { BETS_TEXT, MIN_COMBOS, PRESETS, calibrate, flopJob, flopRanges, flopSolver, setupKey } from '../engine/calibrate.js';
import { SolverClient } from '../solver/client.js';
import { estimate } from '../solver/coordinator.js';
import { chartText, onChartsChange } from '../open-charts.js';
import { $, $$, esc, pct, num, signed, drawGrid, miniGrid, actionColors, editRange, combosOf } from './common.js';
import { openFlop, solverSettings, solverUse } from './solver.js';
import { local } from '../storage.js';

const OPENERS = ['UTG', 'HJ', 'CO', 'BTN', 'SB'];
const POT_NAMES = { srp: 'Single-raised pot', '3bet': '3-bet pot' };   // the pots calibration measures
let solver = null, path = [], crumbs = [], view = 'strategy', pinned = null, hover = null, rep = null, openText = null;
let compare = null;      // after calibration: { before, after, rec } with both solved models
let run = null;          // the calibration in progress: { abort, client }

export function initPreflop() {
  $('#pfOpener').innerHTML = OPENERS.map(p => `<option>${p}</option>`).join('');
  $('#pcFlops').innerHTML = FLOP_COUNTS.map(n => `<option>${n}</option>`).join('');
  $('#pcBets').textContent = BETS_TEXT;
  const saved = local.get('preflop', null);
  if (saved) for (const [k, v] of Object.entries(saved)) { const el = $('#' + k); if (el) el.value = v; }
  openText = saved?.openText || null;
  $('#pfOpener').onchange = () => { openText = null; defaults(); renderRange(); };
  $('#pfStackP').onchange = () => { defaults(); refresh(); };
  for (const id of ['pfOpen', 'pfTB', 'pfFB', 'pfAnte', 'pfEdge']) $('#' + id).onchange = refresh;
  $('#pfRange').onclick = () => editRange(`${$('#pfOpener').value} opening range`, currentOpen(), t => { openText = t; renderRange(); });
  $('#pfGo').onclick = solve;
  $$('#v-preflop [data-view]').forEach(b => b.onclick = () => { view = b.dataset.view; $$('#v-preflop [data-view]').forEach(x => x.setAttribute('aria-pressed', x === b)); draw(); });
  $$('#pfWhich button').forEach(b => b.onclick = () => showVersion(b.dataset.which));
  const last = local.get('calibrateRun', {});
  $('#pcRun').value = last.run || 'quick'; $('#pcAcc').value = last.target || 1;
  $('#pcFlops').value = last.flops || PRESETS.quick.flops; $('#pcRounds').value = last.rounds || PRESETS.quick.rounds;
  $('#pcRun').onchange = () => { const p = PRESETS[$('#pcRun').value]; if (p) { $('#pcFlops').value = p.flops; $('#pcRounds').value = p.rounds; } refresh(); };
  for (const id of ['pcFlops', 'pcRounds']) $('#' + id).onchange = () => { const o = runOptions(); $('#pcRun').value = Object.keys(PRESETS).find(k => PRESETS[k].flops === o.flops && PRESETS[k].rounds === o.rounds) || 'custom'; refresh(); };
  $('#pcAcc').onchange = refresh;
  $('#pcGo').onclick = startCalibration;
  $('#pcStop').onclick = () => { run?.abort.abort(); run?.client.dispose(); };
  onChartsChange(renderRange);                                           // the range may come from My charts
  addEventListener('hashchange', () => { if (location.hash === '#preflop') refresh(); }); // solver settings may have changed
  if (!saved) defaults();
  renderRange();
}
const currentOpen = () => openText || chartText($('#pfOpener').value);
function defaults() {
  const d = defaultSizes($('#pfOpener').value, +$('#pfStackP').value || 100);
  $('#pfOpen').value = d.open; $('#pfTB').value = d.threeBet; $('#pfFB').value = d.fourBet;
}
function renderRange() {
  const el = $('#pfRange');
  let cw; try { cw = classWeights(parseRange(currentOpen())); } catch { cw = new Float64Array(169); }
  el.innerHTML = `<div class="mg"></div><div><b>${esc($('#pfOpener').value)} opening range</b><span>${(combosOf(cw) / 13.26).toFixed(0)}% of hands${openText ? ' · edited' : ' · from My charts'}</span></div><span class="mute small">Edit</span>`;
  miniGrid($('.mg', el), cw);
  refresh();
}

// The setup on the page, with a numeric edge. "Measured" also brings its saved result (rec), if there is one:
// 4-bet pots, and pots that were not measured, then use the edge that calibration started from.
function readSpot() {
  const spot = { opener: $('#pfOpener').value, defender: 'BB', stack: +$('#pfStackP').value, open: +$('#pfOpen').value, threeBet: +$('#pfTB').value, fourBet: +$('#pfFB').value, antes: +$('#pfAnte').value };
  if (!sizesOk(spot)) throw new Error('Sizes must grow: open < 3-bet < 4-bet, and none can be more than the stack.');
  spot.openRange = classWeights(parseRange(currentOpen()));
  if (!spot.openRange.some(x => x > 0)) throw new Error('The opening range is empty.');
  const rec = results()[setupKey(spot)], menu = $('#pfEdge').value;
  spot.edge = menu === 'measured' ? rec?.spot.edge ?? 0.4 : +menu;
  return { spot, rec, measured: menu === 'measured' };
}
const remember = () => local.set('preflop', { ...Object.fromEntries(['pfOpener', 'pfStackP', 'pfOpen', 'pfTB', 'pfFB', 'pfAnte', 'pfEdge'].map(k => [k, $('#' + k).value])), openText });
const edgeName = e => ({ 0.25: 'Small', 0.4: 'Medium', 0.55: 'Large' })[e] || e;

async function solve() {
  const err = $('#pfErr'); err.textContent = '';
  let got; try { got = readSpot(); } catch (e) { err.textContent = e.message; return; }
  if (got.measured && !got.rec) { err.textContent = 'Not measured for this setup yet. Press Calibrate below, or pick another edge.'; return; }
  remember();
  $('#pfGo').disabled = true; $('#pfStatus').textContent = 'Solving…';
  try {
    const { spot, rec } = got;
    if (got.measured) await openResult(rec);
    else { compare = null; solver = await solveSpot(spot); }
    path = []; crumbs = []; pinned = null;
    status(); show(); refresh();
  } catch (e) { err.textContent = e.message; $('#pfStatus').textContent = ''; }
  finally { $('#pfGo').disabled = !!run; }
}
async function solveSpot(spot) {
  const s = new PreflopSolver(spot);
  for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); s.iterate(200); }
  return s;
}
async function openResult(rec) {
  const after = await solveSpot({ ...rec.spot, measured: rec.measured });
  compare = { rec, after, before: await solveSpot(rec.spot) };
  solver = after;
}
function status() {
  const g = solver.exploitability();
  $('#pfStatus').textContent = `Solved · within ${g < 0.01 ? '0.01' : g.toFixed(2)} bb of perfect for this model${compare ? ' (not counting calibration error)' : ''}`;
}
// Before and after come from the same setup, so the place in the tree stays the same
function showVersion(which) {
  if (!compare) return;
  solver = compare[which]; status(); show();
}

// ---------------- calibration ----------------
const results = () => local.get('calibrations', {});
const runOptions = () => ({ flops: +$('#pcFlops').value, rounds: +$('#pcRounds').value, target: +$('#pcAcc').value });
const fmtTime = s => (s < 90 ? `${Math.max(1, Math.round(s))} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
const gb = b => (b / 1e9).toFixed(1) + ' GB';

// Memory and time for one flop of each pot. The time starts from a typical desktop and is corrected by the
// flops this computer has already solved (calSpeed).
const ITERATIONS = { 2: 35, 1: 50, 0.5: 70 };
function flopCost(spot, target) {
  const { threads } = solverSettings(), eff = threads <= 8 ? threads * 0.96 : 7.7 + (threads - 8) * 0.31;
  return new PreflopSolver(spot).flopSpots().filter(p => POT_NAMES[p.kind] && p.behind > 0).map(p => {
    const job = flopJob({ ...p, inputs: flopRanges(spot, p).ranges }, 'Kh7d2c', target), { bytes } = estimate(job.cfg, job.weights);
    return { kind: p.kind, bytes, seconds: 3 + (ITERATIONS[target] || 50) * bytes / 1e9 * 4.7 / eff };
  });
}
const speed = () => { const s = local.get('calSpeed', 1); return s > 0.05 && s < 50 ? s : 1; };

// Everything around the Calibrate button that depends on the setup, the saved results and the solver settings
let refreshTimer = null;
function refresh() { clearTimeout(refreshTimer); refreshTimer = setTimeout(refreshNow, 60); }
function refreshNow() {
  if (run) return;
  const set = solverSettings(), use = $('#pcUse');
  use.innerHTML = `Uses ${set.threads} thread${set.threads > 1 ? 's' : ''} and up to ${set.memLimit / 1000} GB, from <a href="#solver" style="color:inherit">Solver settings</a>.`;
  let got; try { got = readSpot(); } catch { $('#pcSaved').textContent = ''; $('#pcEst').textContent = ''; $('#pcResult').innerHTML = ''; return; }
  const cost = flopCost(got.spot, runOptions().target), one = cost.reduce((s, c) => s + c.seconds, 0) * speed(), o = runOptions();
  for (const [k, p] of Object.entries(PRESETS)) $(`#pcRun option[value=${k}]`).textContent = `${k[0].toUpperCase() + k.slice(1)} · ${p.flops} flops, ${p.rounds} rounds · about ${fmtTime(one * p.flops * p.rounds)}`;
  $('#pcEst').textContent = `About ${fmtTime(one * o.flops * o.rounds)} · ${gb(Math.max(0, ...cost.map(c => c.bytes)))} of memory`;
  $('#pcSaved').textContent = got.rec ? `Measured on ${new Date(got.rec.created).toLocaleDateString()}` : 'Not measured for this setup yet';
  drawResult(got.rec);
}
const setupIds = ['pfOpener', 'pfStackP', 'pfOpen', 'pfTB', 'pfFB', 'pfAnte', 'pfEdge', 'pfRange', 'pfGo', 'pcRun', 'pcFlops', 'pcRounds', 'pcAcc', 'pcGo'];

async function startCalibration() {
  if (run) return;
  const err = $('#pcErr'), stat = $('#pcStatus'), prog = $('#pcProg'); err.textContent = $('#pfErr').textContent = ''; stat.textContent = '';
  let spot; const o = runOptions(), set = solverSettings();
  try {
    spot = readSpot().spot;                                              // a frozen copy: later edits can't reach this run
    if (solverUse().busy) throw new Error('The Solver page is still solving. Stop it first, because both need a lot of memory.');
    const need = Math.max(0, ...flopCost(spot, o.target).map(c => c.bytes));
    if (!need) throw new Error('This setup has no pot that reaches a flop with money left to bet.');
    if (need > set.memLimit * 1e6) throw new Error(`Each flop needs about ${gb(need)}, more than your ${set.memLimit / 1000} GB memory limit. Raise the limit in Solver settings.`);
  } catch (e) { err.textContent = e.message; return; }
  const client = new SolverClient();
  if (!client.threaded) { client.dispose(); err.textContent = 'Calibration needs Web Workers, and this browser is not allowing them.'; return; }
  remember(); local.set('calibrateRun', { run: $('#pcRun').value, ...o });
  run = { abort: new AbortController(), client };
  setupIds.forEach(id => { $('#' + id).disabled = true; });
  $('#pcStop').hidden = false; prog.style.width = '0%'; stat.textContent = 'Solving preflop…';
  // Finished flops are kept for one setup at a time, so a stopped run can go on and a longer run can reuse them
  const key = setupKey(spot), held = solverUse().bytes;
  if (local.get('calFlopsFor', null) !== key) { local.keys('calFlop:').forEach(k => local.remove(k)); local.set('calFlopsFor', key); }
  let secs = [], unsaved = false, kept = 0;
  const guess = Object.fromEntries(flopCost(spot, o.target).map(c => [c.kind, c.seconds])), before = speed();
  const typical = Object.values(guess).reduce((a, b) => a + b, 0) / Object.keys(guess).length;
  try {
    const rec = await calibrate(spot, o, {
      signal: run.abort.signal, solveFlop: flopSolver(client, set),
      load: k => local.get('calFlop:' + k, null), save: (k, r) => { if (local.set('calFlop:' + k, r)) kept++; else unsaved = true; },
      onProgress: s => {
        if (s.seconds && !s.solve && s.done > s.reused) {
          secs.push(s.seconds / guess[s.kind]);
          local.set('calSpeed', secs.reduce((a, b) => a + b, 0) / secs.length);
        }
        const k = s.solve && Number.isFinite(s.solve.expl) ? Math.min(0.95, Math.max(0, Math.log(100 / s.solve.expl) / Math.log(100 / o.target))) : 0;
        const left = (s.total - s.done - k) * typical * (secs.length ? speed() : before);
        prog.style.width = 100 * (s.done + k) / s.total + '%';
        stat.textContent = `Round ${s.round} of ${s.rounds} · flop ${Math.min(s.done + 1, s.total)} of ${s.total} (${s.flop}, ${POT_NAMES[s.kind].toLowerCase()})${s.solve?.phase === 'solve' && Number.isFinite(s.solve.expl) ? ` · ${s.solve.expl.toFixed(1)}% from perfect` : ''} · about ${fmtTime(left)} left${s.reused ? ` · ${s.reused} reused` : ''}${held > 3e8 ? ` · the Solver page also holds ${gb(held)}; reload the page if memory is tight` : ''}`;
        if (unsaved) err.textContent = 'Progress can\'t be saved: this browser\'s storage is full or turned off. Stopping would lose the finished flops.';
      },
    });
    rec.created = Date.now();
    const all = Object.entries({ ...results(), [rec.key]: rec }).sort((a, b) => b[1].created - a[1].created).slice(0, 12);
    const stored = local.set('calibrations', Object.fromEntries(all));
    if (!stored) err.textContent = 'The result could not be saved: this browser\'s storage is full or turned off. It will be gone after a reload.';
    stat.textContent = 'Solving preflop with the measured results…';
    await openResult(rec);
    if (stored) { $('#pfEdge').value = 'measured'; remember(); }
    path = []; crumbs = []; pinned = null;
    status(); show(); $('#pcSaved').textContent = 'Measured just now'; drawResult(rec);
    prog.style.width = '100%';
    stat.textContent = `Done · ${rec.flopsSolved} flops solved${rec.flopsReused ? `, ${rec.flopsReused} reused` : ''}`;
  } catch (e) {
    const stopped = run.abort.signal.aborted;
    prog.style.width = '0%';
    stat.textContent = `${stopped ? 'Stopped' : 'Calibration ended early'}. ${unsaved ? 'Finished flops could not be saved.' : 'Finished flops are kept: press Calibrate to go on from here.'}`;
    if (!stopped) err.textContent = e.message;
  } finally {
    client.dispose(); run = null;                                        // gives the memory back
    setupIds.forEach(id => { $('#' + id).disabled = false; });
    $('#pcStop').hidden = true;
    if (!compare || compare.rec.key !== key) refresh();
  }
}

// Before and after for the big blind's first decision, how sure it is, and what was measured
function drawResult(rec) {
  const el = $('#pcResult'); if (!rec) { el.innerHTML = ''; return; }
  const pts = x => (100 * x).toFixed(1), one = rec.history.length < 2, prev = rec.history.at(-2);
  const rows = [['fold', 'Fold'], ['call', 'Call'], ['raise', '3-bet'], ['allin', 'All-in']];
  const pots = rec.pots.map(p => {
    const opener = p.ip === 0 ? 1 : 0, bb = 1 - opener, who = p.combos[bb] < MIN_COMBOS ? 'the big blind' : rec.spot.opener;
    return `<li><b>${POT_NAMES[p.kind]}</b> (${num(p.pot, 1)} bb, ${num(p.behind, 1)} bb behind): ${p.measured ? `measured with ${p.combos[bb].toFixed(0)} big-blind and ${p.combos[opener].toFixed(0)} ${esc(rec.spot.opener)} combos` : `not measured, because ${esc(who)} gets there with fewer than ${MIN_COMBOS} combos. It keeps the ${edgeName(rec.spot.edge)} edge`}.</li>`;
  }).join('');
  el.innerHTML = `<div class="scroll" style="margin-top:16px"><table><thead><tr><th>Big blind facing the open</th><th>Before (${edgeName(rec.spot.edge)})</th><th>After</th><th>Uncertainty</th><th>Moved in last round</th></tr></thead><tbody>
    ${rows.map(([k, n]) => `<tr><td>${n}</td><td>${pct(rec.before[k])}</td><td><b>${pct(rec.after[k])}</b></td><td>${rec.error ? '± ' + pts(rec.error[k]) : '–'}</td><td>${one ? '–' : signed(100 * (rec.after[k] - prev[k]), 1)}</td></tr>`).join('')}</tbody></table></div>
    <p class="mute small" style="margin:10px 0 0">${rec.options.flops} flops, ${rec.options.rounds} round${rec.options.rounds > 1 ? 's' : ''}, ${rec.options.target}% accuracy. ${one ? 'One round only, so there is no second round to compare with.' : `The last round changed the strategy by up to ${pts(rec.change)} points${rec.change > 0.03 ? ', so it has not settled yet: more rounds may move it further' : ''}.`} Uncertainty comes from the choice of flops, not from the bet sizes.</p>
    <ul class="mute small" style="margin:8px 0 0;padding-left:18px">${pots}<li>4-bet pots always keep the ${edgeName(rec.spot.edge)} edge, so big pairs may call a 3-bet more, and 4-bet less, than they should.</li></ul>
    <div class="row" style="margin-top:10px"><button type="button" class="ghost sm" id="pcForget">Delete this result</button></div>`;
  $('#pcForget').onclick = () => {
    const all = results(); delete all[rec.key]; local.set('calibrations', all);
    if ($('#pfEdge').value === 'measured') { $('#pfEdge').value = String(rec.spot.edge); remember(); }
    if (compare?.rec.key === rec.key) { solver = compare.before; compare = null; status(); show(); }
    $('#pcStatus').textContent = ''; $('#pcProg').style.width = '0%';
    refresh();
  };
}

// ---------------- the strategy ----------------
function show() { rep = solver.report(path); draw(); drawSend(); }
// One button for each pot that reaches a flop: opens it in the postflop solver with both ranges, the pot and the stacks
function drawSend() {
  const el = $('#pfSend'), names = { ...POT_NAMES, '4bet': '4-bet pot' }, who = `${solver.spot.opener} vs BB`;
  const pots = solver.flopSpots().map(f => ({ kind: f.kind, ...postflopSpot(f) })).filter(p => p.stack > 0 && p.oop && p.ip);
  el.hidden = !pots.length;
  el.innerHTML = '<span class="mute small">Open in the Postflop solver:</span>' + pots.map((p, i) => `<button type="button" class="ghost sm" data-i="${i}">${names[p.kind]} · ${num(p.pot, 1)} bb ›</button>`).join('') + '<span class="err" role="alert"></span>';
  $$('button', el).forEach(b => b.onclick = () => {
    if (solverUse().busy) { $('.err', el).textContent = 'The Postflop solver is still solving. Stop it first.'; return; }
    const p = pots[+b.dataset.i], bet = p.kind === '3bet' ? '50' : '33'; // one size keeps a flop small; 50% gets most 3-bet stacks in by the river
    openFlop({ ...p, ob: bet, ib: bet, rs: '', mr: 0, ai: false }, `Ranges from the Preflop page: ${who}, ${names[p.kind].toLowerCase()}. Pick a flop, then press Solve.`);
  });
}
function draw() {
  if (!rep) return;
  const names = [solver.spot.opener, 'BB'];
  $('#pfWhich').hidden = !compare;
  $$('#pfWhich button').forEach(b => b.setAttribute('aria-pressed', !!compare && compare[b.dataset.which] === solver));
  $('#pfCrumb').innerHTML = ['<button type="button" data-d="0">BB faces the open</button>', ...crumbs.map((c, i) => `<span class="mute">›</span><button type="button" data-d="${i + 1}">${c}</button>`)].join('');
  $$('#pfCrumb button').forEach(b => b.onclick = () => { const d = +b.dataset.d; path = path.slice(0, d); crumbs = crumbs.slice(0, d); pinned = null; show(); });
  const acts = rep.actions, cols = actionColors(acts);
  const W = rep.classes.reduce((s, c, i) => s + c.weight * CLASS_SIZE[i], 0);
  const freq = acts.map((a, k) => rep.classes.reduce((s, c, i) => s + c.strat[k] * c.weight * CLASS_SIZE[i], 0) / (W || 1));
  $('#pfActs').innerHTML = acts.map((a, i) => `<button type="button" class="act" data-a="${i}" style="background:${cols[i]}" ${a.ends ? 'aria-disabled="true"' : ''}>${esc(a.label)}<small>${pct(freq[i])}${a.ends ? '' : ' ›'}</small></button>`).join('');
  $$('#pfActs .act').forEach(b => b.onclick = () => { const a = +b.dataset.a; if (acts[a].ends) return; path = [...path, a]; crumbs = [...crumbs, `${names[rep.player]} ${esc(acts[a].label)}`]; pinned = null; show(); });
  $('#pfBar').innerHTML = freq.map((f, i) => `<span style="width:${f * 100}%;background:${cols[i]}"></span>`).join('');
  $('#pfWho').textContent = `${names[rep.player]} to act · pot ${num(rep.pot, 1)} bb · ${pct(W / 1326, 0)} of hands`;
  drawGrid($('#pfGrid'), id => {
    const c = rep.classes[id];
    if (c.weight <= 1e-6) return { segs: [], fill: 0, dim: true, ring: id === (pinned ?? hover) };
    const fill = Math.min(1, c.weight) * 0.85 + 0.15;
    if (view === 'strategy') return { segs: c.strat.map((x, a) => [cols[a], x]), fill, ring: id === (pinned ?? hover) };
    const best = Math.max(...c.actEV.filter(Number.isFinite));
    return { segs: [[best >= 0 ? 'var(--call)' : 'var(--fold)', 1]], fill: Math.min(1, Math.abs(best) / 10) * 0.85 + 0.15, note: best.toFixed(1), ring: id === (pinned ?? hover) };
  }, { onHover: id => { hover = id; if (pinned == null) detail(cols); }, onClick: id => { pinned = pinned === id ? null : id; draw(); } });
  $('#pfLegend').innerHTML = view === 'strategy' ? acts.map((a, i) => `<span><i style="background:${cols[i]}"></i>${esc(a.label)}</span>`).join('') : '<span>Best action\'s EV in bb (from the start of the hand)</span>';
  detail(cols);
}
function detail(cols) {
  let id = pinned ?? hover;
  if (id == null || rep.classes[id].weight <= 1e-6) id = rep.classes.findIndex(c => c.weight > 0);
  if (id < 0) return;
  const c = rep.classes[id];
  $('#pfDetail').innerHTML = `<div class="row between"><h2>${CLASS_NAMES[id]}</h2><span class="mute small">equity ${pct(c.equity, 0)} vs their range</span></div>
    <table style="margin-top:8px"><thead><tr><th>Action</th><th>Plays it</th><th>EV (bb)</th></tr></thead><tbody>
    ${rep.actions.map((a, i) => `<tr><td><i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${cols[i]};margin-right:6px"></i>${esc(a.label)}</td><td>${pct(c.strat[i], 0)}</td><td>${num(c.actEV[i])}</td></tr>`).join('')}</tbody></table>
    ${measuredFor(id)}<p class="mute small" style="margin-top:10px">EVs count from the start of the hand, blinds included. ${solver.spot.measured ? 'Single-raised and 3-bet pots use measured flop results where available.' : 'Postflop results are estimated from equity and position.'}</p>`;
}
// What the flop solves say about one hand of the player to act
function measuredFor(id) {
  if (!compare || solver !== compare.after) return '';
  const lines = compare.rec.pots.filter(p => p.measured).map(p => {
    const k = rep.player === p.ip ? 1 : 0, share = p.share[k][id], R = p.R[k][id], noise = p.noise[k][id];
    return share == null || R == null ? '' : `<li>${POT_NAMES[p.kind]}: wins ${pct(Math.max(0, share), 0)}${noise == null ? '' : ` ± ${(100 * noise).toFixed(0)}%`} of the pot on average (it won ${num(R)} × its equity on the flops${compare.rec.options.rounds > 1 ? ' of the last round' : ''})</li>`;
  }).join('');
  return lines && `<ul class="mute small" style="margin:10px 0 0;padding-left:18px">${lines}</ul>`;
}
