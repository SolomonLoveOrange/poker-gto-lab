// Shared UI pieces: helpers, the 13x13 hand grid, playing cards, card picker, range editor.
import { CLASS_NAMES, CLASS_SIZE, CLASS_COMBOS, parseRange, classWeights, comboWeights, rangeToText, RANKS, SUITS } from '../engine/poker.js';

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const pct = (x, d = 1) => (Number.isFinite(x) ? (x * 100).toFixed(d) + '%' : '–');
export const num = (x, d = 2) => (Number.isFinite(x) ? (Math.round(x * 10 ** d) < 0 ? '−' : '') + Math.abs(x).toFixed(d) : '–'); // no "−0.00"
// The numbers 1 to 100 shared out over the actions by how often each is taken: [first, last] for each action, or null if it gets none
export function shareNumbers(often) {
  const all = often.reduce((s, x) => s + x, 0); let sum = 0, last = 0;
  return often.map(x => { sum += x; const first = last + 1; last = Math.round(100 * sum / all); return last >= first ? [first, last] : null; });
}
// What to do with one hand, from how often each action is taken. Actions under 5% are left out: they can be just the small error of the solver.
// sure: the action that is taken 90% of the time or more, so there is no need to roll, or null. shares: the numbers from 1 to 100 of each action.
export function advice(often) {
  const all = often.reduce((s, x) => s + x, 0), kept = often.map(x => (x >= 0.05 * all ? x : 0)), top = Math.max(...kept);
  return { sure: top >= 0.9 * kept.reduce((s, x) => s + x, 0) ? kept.indexOf(top) : null, shares: shareNumbers(kept) };
}
export const combosOf = cw => cw.reduce((s, x, i) => s + x * CLASS_SIZE[i], 0);

// ---- action colours: fold blue, check/call green, bets and raises red, darker when bigger, all-in darkest ----
const BET_SHADES = ['#ffbfb7', '#fc958c', '#f56860', '#e23a39', '#c02528', '#9b1e20'], SPREAD = [[3], [1, 3], [0, 2, 4], [0, 1, 3, 4]];
const SIX_SHADES = ['#fed2cd', '#feaea5', '#fa887f', '#f16159', '#e03838', '#c02528'], LIGHT = [...BET_SHADES.slice(0, 3), ...SIX_SHADES.slice(0, 4)]; // six bets need smaller steps
// Button style for an action: dark text where the red is too light for white
export const actionStyle = col => `background:${col}${LIGHT.includes(col) ? ';color:#1a1012' : ''}`;
export function actionColors(actions) {
  const sized = actions.filter(a => a.kind === 'bet' || a.kind === 'raise');
  return actions.map(a => {
    if (a.kind === 'fold') return 'var(--fold)';
    if (a.kind === 'check' || a.kind === 'call') return 'var(--call)';
    if (a.kind === 'allin') return BET_SHADES[5];
    const i = sized.indexOf(a), n = sized.length;
    return n === 6 ? SIX_SHADES[i] : BET_SHADES[SPREAD[n - 1]?.[i] ?? Math.round((i / (n - 1)) * 4)];
  });
}

// ---- 13x13 grid ----
// cell(id) -> { segs:[[colour, share]], fill:0..1, note?, dim?, ring? }
export function drawGrid(el, cell, opts = {}) {
  if (!el._built) {
    el.classList.add('grid');
    if (opts.mini) el.classList.add('mini-grid');
    el.innerHTML = CLASS_NAMES.map((n, id) => `<div class="cell" data-id="${id}"><i></i><b>${opts.mini ? '' : n}</b><small></small></div>`).join('');
    el._built = true;
    el.addEventListener('pointerover', e => { const c = e.target.closest('.cell'); if (c && el._hover) el._hover(+c.dataset.id); });
    el.addEventListener('click', e => { const c = e.target.closest('.cell'); if (c && el._click) el._click(+c.dataset.id); });
  }
  el._hover = opts.onHover; el._click = opts.onClick;
  const cells = el.children;
  for (let id = 0; id < 169; id++) {
    const c = cell(id), d = cells[id], bar = d.firstChild;
    let x = 0;
    const segs = (c.segs || []).filter(s => s[1] > 0.001);
    bar.style.background = segs.length ? `linear-gradient(to right, ${segs.map(([col, f]) => `${col} ${x * 100}% ${(x += f) * 100}%`).join(', ')})` : 'transparent';
    bar.style.height = Math.max(0, Math.min(1, c.fill ?? 1)) * 100 + '%';
    if (!opts.mini) d.lastChild.textContent = c.note ?? '';
    d.classList.toggle('dim', !!c.dim);
    d.classList.toggle('ring', !!c.ring);
  }
}
export function miniGrid(el, cw, color = 'var(--accent)') {
  drawGrid(el, id => ({ segs: [[color, 1]], fill: cw[id] }), { mini: true });
}

// ---- playing cards ----
const SUIT_SYM = { s: '♠', h: '♥', d: '♦', c: '♣' };
export function cardHTML(cs, size = '') {
  if (!cs) return `<span class="card ${size} back"></span>`;
  const r = cs[0] === 'T' ? '10' : cs[0], s = cs[1];
  return `<span class="card ${size} s-${s}"><b>${r}</b><i>${SUIT_SYM[s]}</i></span>`;
}

// ---- card picker popover ----
let picker;
export function pickCard(anchor, used, onPick) {
  picker ??= (() => { const d = document.createElement('div'); d.className = 'picker'; d.hidden = true; document.body.append(d); return d; })();
  picker.innerHTML = [...'shdc'].map(s => `<div class="prow">${[...RANKS].reverse().map(r => {
    const cs = r + s, taken = used.includes(cs);
    return `<button type="button" class="pc s-${s}" data-c="${cs}" ${taken ? 'disabled' : ''}>${r === 'T' ? '10' : r}<i>${SUIT_SYM[s]}</i></button>`;
  }).join('')}</div>`).join('') + '<div class="row end"><button type="button" class="ghost sm" data-c="">Clear</button></div>';
  const r = anchor.getBoundingClientRect();
  picker.hidden = false;
  const w = picker.offsetWidth;
  picker.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + scrollX)) + 'px';
  picker.style.top = r.bottom + scrollY + 6 + 'px';
  const close = () => { picker.hidden = true; removeEventListener('pointerdown', outside, true); removeEventListener('keydown', key, true); };
  const outside = e => { if (!picker.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) close(); };
  const key = e => { if (e.key === 'Escape') close(); };
  picker.onclick = e => { const b = e.target.closest('button[data-c]'); if (!b) return; close(); onPick(b.dataset.c || null); };
  addEventListener('pointerdown', outside, true); addEventListener('keydown', key, true);
}

// ---- range editor dialog (paint the grid, use a preset, or type a range) ----
let dlg, presetSource = () => [];
export function setRangePresets(fn) { presetSource = fn; }
// onApply(text, seat): seat is set when the range started from one of the presets. Exact hands like AhQh keep their suits.
export function editRange(title, text, onApply) {
  dlg ??= buildDialog();
  let hands, cw, seat;                                                    // the weights of the 1326 combos, and of the 169 squares
  const use = w => { hands = w; cw = classWeights(w); };
  try { use(parseRange(text)); } catch { use(new Float64Array(1326)); }
  $('#reTitle').textContent = title;
  const grid = $('#reGrid'), txt = $('#reText'), w = $('#reWeight'), wv = $('#reWeightVal');
  const presets = presetSource();
  $('#rePreset').innerHTML = '<option value="">Start from…</option>' + presets.map((p, i) => `<option value="${i}">${esc(p.name)}</option>`).join('');
  const redraw = () => {
    drawGrid(grid, id => ({ segs: [['var(--accent)', 1]], fill: cw[id] }));
    const n = combosOf(cw);
    $('#reCount').textContent = `${n.toFixed(0)} combo${n.toFixed(0) === '1' ? '' : 's'} · ${(n / 13.26).toFixed(1)}%`;
  };
  const paint = (id, x) => { for (const i of CLASS_COMBOS[id]) hands[i] = x; cw[id] = x; };
  const sync = () => { txt.value = rangeToText(hands); $('#reErr').textContent = ''; redraw(); };
  let painting = false, paintVal = 1;
  grid.onpointerdown = e => {
    const c = e.target.closest('.cell'); if (!c) return;
    e.preventDefault();
    const id = +c.dataset.id, target = w.value / 100;
    paintVal = Math.abs(cw[id] - target) < 1e-6 ? 0 : target;
    painting = true; paint(id, paintVal); sync();
  };
  grid.onpointermove = e => {
    if (!painting) return;
    const t = document.elementFromPoint(e.clientX, e.clientY)?.closest('#reGrid .cell');
    if (t && cw[+t.dataset.id] !== paintVal) { paint(+t.dataset.id, paintVal); sync(); }
  };
  onpointerup = () => { painting = false; };
  txt.oninput = () => {
    try { use(parseRange(txt.value)); $('#reErr').textContent = ''; redraw(); }
    catch (e) { $('#reErr').textContent = e.message; }
  };
  w.oninput = () => { wv.textContent = w.value + '%'; };
  $('#rePreset').onchange = e => { const p = presets[+e.target.value]; if (p) { use(parseRange(p.text)); seat = p.seat; sync(); } e.target.value = ''; };
  $('#reClear').onclick = () => { use(new Float64Array(1326)); seat = undefined; sync(); };
  $('#reAll').onclick = () => { use(new Float64Array(1326).fill(1)); seat = undefined; sync(); };
  $('#reTop').onclick = () => { use(comboWeights(topRange(parseFloat($('#reTopPct').value) / 100))); seat = undefined; sync(); };
  $('#reApply').onclick = () => { dlg.close(); onApply(rangeToText(hands), seat); };
  $('#reCancel').onclick = () => dlg.close();
  txt.value = text; $('#reErr').textContent = ''; redraw();
  dlg.showModal();
}
function buildDialog() {
  const d = document.createElement('dialog');
  d.innerHTML = `<div class="re">
    <div class="row between"><h2 id="reTitle"></h2><span id="reCount" class="mute"></span></div>
    <div class="re-body">
      <div id="reGrid"></div>
      <div class="re-side">
        <select id="rePreset" aria-label="Preset ranges"></select>
        <label>Brush weight <b id="reWeightVal">100%</b><input id="reWeight" type="range" min="5" max="100" step="5" value="100"></label>
        <div class="row"><button type="button" id="reAll" class="ghost sm">All</button><button type="button" id="reClear" class="ghost sm">Clear</button>
          <span class="row" style="gap:4px;margin-left:auto"><input id="reTopPct" type="number" min="1" max="100" value="20" aria-label="Top percent" style="width:64px"><button type="button" id="reTop" class="ghost sm">Top %</button></span></div>
        <textarea id="reText" rows="7" spellcheck="false" aria-label="Range text"></textarea>
        <p id="reErr" class="err"></p>
      </div>
    </div>
    <div class="row end"><button type="button" id="reCancel" class="ghost">Cancel</button><button type="button" id="reApply" class="primary">Use range</button></div>
  </div>`;
  document.body.append(d);
  return d;
}

// Hand ranking by all-in equity against a random hand (set once the equity table loads)
let ORDER = null;
export function setHandOrder(order) { ORDER = order; }
export function topRange(p) {
  const cw = new Float64Array(169);
  if (!ORDER) return cw;
  let acc = 0;
  for (const id of ORDER) { if (acc >= p * 1326 - 0.5) break; cw[id] = 1; acc += CLASS_SIZE[id]; }
  return cw;
}
export { rangeToText, RANKS, SUITS };
