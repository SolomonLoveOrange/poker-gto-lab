// Trainer: drills for opening, push/fold and ICM decisions, scored against the charts and solver.
import { CLASS_NAMES, CLASS_COMBOS, comboStr, CLASS_SIZE } from '../engine/poker.js';
import { solvePushFold, solveGeneral } from '../engine/pushfold.js';
import { icmOutcomes, ICM_PRESETS } from '../engine/icm.js';
import { RFI_POSITIONS, chartWeights, onChartsChange } from '../open-charts.js';
import { $, $$, esc, pct, drawGrid, cardHTML } from './common.js';
import { local } from '../storage.js';

let Q = null, answered = false, mode = 'rfi', timer = 0;
const spare = {};                                                                // the next situation of every drill, solved while you think
const score = local.get('trainerScore', { n: 0, ok: 0, streak: 0, mistakes: [] });

export function initTrainer() {
  $$('#v-trainer .seg button').forEach(b => b.onclick = () => { mode = b.dataset.mode; $$('#v-trainer .seg button').forEach(x => x.setAttribute('aria-pressed', x === b)); next(); });
  $('#trClose').onchange = next;
  $('#trReset').onclick = () => { Object.assign(score, { n: 0, ok: 0, streak: 0, mistakes: [] }); saveScore(); };
  onChartsChange(() => { if (Q?.mode === 'rfi') showChart(!answered); });
  addEventListener('keydown', e => {
    if (location.hash !== '#trainer' || e.target.closest('input,textarea,select,dialog')) return;
    const k = e.key.toLowerCase();
    if (!answered && 'rsc'.includes(k) && k.length === 1) { e.preventDefault(); answer('agg'); }
    else if (!answered && k === 'f') { e.preventDefault(); answer('fold'); }
    else if (answered && (k === ' ' || k === 'enter' || k === 'n')) { e.preventDefault(); next(); }
  });
  addEventListener('hashchange', prepare);
  saveScore(); next();
}
export const trainerScore = () => score;

function pickClass(isClose) {
  const close = $('#trClose').checked && Math.random() < 0.67 && CLASS_NAMES.some((_, id) => isClose(id)); // with ICM, shoving can be clearly right with every hand
  const pool = [];
  for (let id = 0; id < 169; id++) if (!close || isClose(id)) for (let k = 0; k < CLASS_SIZE[id]; k++) pool.push(id);
  return pool[Math.floor(Math.random() * pool.length)];
}
function edgeOf(w) {
  return id => {
    const r = Math.floor(id / 13), c = id % 13, v = w[id] >= 0.5;
    if (w[id] > 0 && w[id] < 1) return true;
    return [[r - 1, c], [r + 1, c], [r, c - 1], [r, c + 1]].some(([a, b]) => a >= 0 && a < 13 && b >= 0 && b < 13 && (w[a * 13 + b] >= 0.5) !== v);
  };
}

// A situation without a hand: { mode, seat, acts, close (which hands are close) } and, if it had to be solved, { res, evs }
function situation(mode) {
  if (mode === 'rfi') {
    const pos = RFI_POSITIONS[Math.floor(Math.random() * RFI_POSITIONS.length)];
    return { mode, pos, close: edgeOf(chartWeights(pos)), seat: [pos, '100 bb', 'Folded to you'], acts: [['agg', 'Raise', 'a'], ['fold', 'Fold', 'f']] };
  }
  const push = mode === 'push' || mode === 'icmpush', acts = push ? [['agg', 'Shove', 'a'], ['fold', 'Fold', 'f']] : [['agg', 'Call', 'c'], ['fold', 'Fold', 'f']];
  const solved = (res, near) => { const freq = push ? res.push : res.call, evs = push ? res.pushEV : res.callEV; return { res, evs, close: id => Math.abs(evs[id]) < near || (freq[id] > 0 && freq[id] < 1) }; };
  if (mode === 'icmpush' || mode === 'icmcall') {
    const P = ICM_PRESETS[Math.floor(Math.random() * ICM_PRESETS.length)];
    const vary = x => Math.max(2, Math.min(25, Math.round(x * (0.6 + Math.random()) * 2) / 2));
    const sb = vary(P.sb), bb = vary(P.bb);
    const list = t => t.split(/[,\s]+/).filter(Boolean).map(Number);
    const u = icmOutcomes({ sb, bb, others: list(P.others), payouts: list(P.pay), dead: P.dead });
    const sc = k => ({ sb: u[k].sb * 100, bb: u[k].bb * 100 });
    const r = solveGeneral({ sbFold: sc('sbFold'), bbFold: sc('bbFold'), sbWin: sc('sbWin'), bbWin: sc('bbWin') }, `icm|${P.name}|${sb}|${bb}`);
    return { mode, icm: true, S: Math.min(sb, bb), ...solved(r, 0.4), name: P.name, acts, seat: [P.name, `SB ${sb} bb`, `BB ${bb} bb`, push ? 'Folded to you in the SB' : 'SB shoves, you are the BB'] };
  }
  const S = Math.round((3 + Math.random() * 17) * 2) / 2, dead = Math.random() < 0.5 ? 0 : 1;
  return { mode, S, dead, ...solved(solvePushFold(S, dead), 0.6), acts, seat: [push ? 'Small blind' : 'Big blind', `${S} bb`, dead ? 'Antes 1 bb' : 'No antes', push ? 'Folded to you' : 'SB shoves'] };
}
// Solves the next situation of this drill, and then one of every other drill, in small steps between your clicks. So a new question
// never has to wait for its answer.
function prepare() {
  clearTimeout(timer);
  const want = $('#v-trainer').hidden ? null : [mode, 'push', 'call', 'icmpush', 'icmcall'].find(m => m !== 'rfi' && !spare[m]);
  if (want) timer = setTimeout(() => { spare[want] ??= situation(want); prepare(); }, 50);
}

function next() {
  answered = false;
  Q = spare[mode] || situation(mode); delete spare[mode];
  Q.cls = pickClass(Q.close); Q.ev = Q.evs?.[Q.cls];
  const combos = CLASS_COMBOS[Q.cls];
  Q.combo = comboStr(combos[Math.floor(Math.random() * combos.length)]);
  $('#trSeat').innerHTML = Q.seat.map(s => `<span class="pill">${esc(s)}</span>`).join('');
  $('#trHole').innerHTML = cardHTML(Q.combo.slice(0, 2), 'lg') + cardHTML(Q.combo.slice(2), 'lg');
  $('#trChoices').innerHTML = Q.acts.map(([k, l, c]) => `<button type="button" class="${c}" data-k="${k}">${l}</button>`).join('');
  $$('#trChoices button').forEach(b => b.onclick = () => answer(b.dataset.k));
  $('#trFb').className = 'fb';
  $('#trFb').innerHTML = `<h3>Your move</h3><p class="mute">${CLASS_NAMES[Q.cls]}</p>`;
  showChart(true); prepare();
}

function current() {
  if (Q.mode === 'rfi') return { w: chartWeights(Q.pos), col: 'var(--accent)', title: `${Q.pos} open chart` };
  const push = Q.mode === 'push' || Q.mode === 'icmpush', tag = Q.icm ? ` · ICM, ${Q.name}` : ` at ${Q.S} bb`;
  return push ? { w: Q.res.push, col: 'var(--accent)', title: `SB shove${tag}` } : { w: Q.res.call, col: 'var(--call)', title: `BB call${tag}` };
}
function showChart(hide) {
  const { w, col, title } = current();
  Q.freq = w[Q.cls];
  $('#trChartTitle').textContent = hide ? 'Chart' : title;
  drawGrid($('#trGrid'), id => hide ? { segs: [], fill: 0 } : { segs: [[col, w[id]], ['var(--fold)', 1 - w[id]]], ring: id === Q.cls });
  $('#trLegend').innerHTML = hide ? '<span>Shown after you answer.</span>' : `<span><i style="background:${col}"></i>${Q.mode === 'rfi' ? 'Raise' : /push/.test(Q.mode) ? 'Shove' : 'Call'}</span><span><i style="background:var(--fold)"></i>Fold</span>`;
}

function answer(k) {
  if (answered) return;
  answered = true;
  showChart(false);
  const f = Q.freq, agg = k === 'agg';
  const mixed = f > 0.25 && f < 0.75, ok = mixed || (agg ? f >= 0.5 : f < 0.5);
  const word = Q.mode === 'rfi' ? 'raise' : Q.mode === 'push' || Q.mode === 'icmpush' ? 'shove' : 'call';
  const verdict = f >= 0.99 ? `${word}s` : f <= 0.01 ? 'folds' : `${word}s ${Math.round(f * 100)}%`;
  const why = Q.mode === 'rfi' ? `Your ${Q.pos} chart opens ${pct(chartWeights(Q.pos).reduce((s, x, i) => s + x * CLASS_SIZE[i], 0) / 1326, 0)} of hands.`
    : `${word === 'shove' ? 'Shoving' : 'Calling'} ${Q.ev >= 0 ? 'wins' : 'loses'} ${Math.abs(Q.ev).toFixed(2)}${Q.icm ? '% of the prize pool' : ' bb'} vs folding.`;
  score.n++;
  if (ok) { score.ok++; score.streak++; }
  else {
    score.streak = 0;
    score.mistakes.unshift(`${Q.combo} · ${Q.seat.slice(0, 2).join(' ')} · chart ${verdict}`);
    score.mistakes = score.mistakes.slice(0, 8);
  }
  saveScore();
  $('#trFb').className = 'fb ' + (ok ? 'ok' : 'bad');
  $('#trFb').innerHTML = `<h3>${ok ? (mixed ? 'Fine, it\'s a mixed hand' : 'Correct') : 'Mistake'}</h3><p>The chart ${verdict} <b>${CLASS_NAMES[Q.cls]}</b>. ${why}</p>`;
  $('#trChoices').innerHTML = '<button type="button" class="primary" id="trNext">Next hand</button>';
  $('#trNext').onclick = next; $('#trNext').focus({ preventScroll: true });
}

function saveScore() {
  local.set('trainerScore', score);
  $('#trPct').textContent = score.n ? pct(score.ok / score.n, 0) : '–';
  $('#trN').textContent = score.n; $('#trStreak').textContent = score.streak;
  $('#trMist').innerHTML = score.mistakes.length ? score.mistakes.map(m => `<li>${esc(m)}</li>`).join('') : '<li>None yet.</li>';
}
