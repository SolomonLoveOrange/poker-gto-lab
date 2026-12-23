// Push/fold page: who shoves with a short stack, and who calls, in chips or with ICM.
// Small blind against big blind is solved exactly and at once (engine/pushfold.js). The other seats take a moment (engine/shove.js).
import { CLASS_NAMES } from '../engine/poker.js';
import { solvePushFold, solveGeneral } from '../engine/pushfold.js';
import { SEATS, SHOVERS, shoveSteps } from '../engine/shove.js';
import { icmOutcomes, ICM_PRESETS } from '../engine/icm.js';
import { $, $$, esc, pct, drawGrid, rangeToText } from './common.js';
import { local } from '../storage.js';

const LOWEST = 5;                       // bb: with less, more than two players often call, and that is not solved for the other seats
let model = 'chip', who = 'SB', caller = 'BB', res = null, job = 0;
const done = new Map(), field = seat => $(`[data-stack="${seat}"]`);
const list = s => s.split(/[,\s]+/).filter(Boolean).map(Number).filter(x => x > 0);
const and = l => (l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0]);

export function initPushFold(restore) {
  const st = $('#pfStack'), saved = restore || local.get('pf', null);
  if (saved) {
    model = saved.model === 'icm' ? 'icm' : 'chip'; st.value = saved.stack ?? 10; $('#pfDead').value = saved.dead ?? 0;
    if (SHOVERS.includes(saved.who)) who = saved.who; if (SEATS.includes(saved.caller)) caller = saved.caller;
  }
  setIcm(saved?.icm || ICM_PRESETS[0]);
  $('#icmPreset').innerHTML = '<option value="">Choose…</option>' + ICM_PRESETS.map((p, i) => `<option value="${i}">${esc(p.name)}</option>`).join('');
  $('#icmPreset').onchange = e => { const p = ICM_PRESETS[+e.target.value]; if (p) { setIcm(p); go(); } e.target.value = ''; };
  $('#pfWho').innerHTML = SHOVERS.map(s => `<button type="button" data-who="${s}">${s}</button>`).join('');
  $$('#pfWho button').forEach(b => b.onclick = () => { who = b.dataset.who; go(); });
  st.addEventListener('input', go); $('#pfDead').addEventListener('change', go);
  $$('#pfIcm input').forEach(x => x.addEventListener('change', go)); $('#icmDead').addEventListener('change', go);
  $$('#v-pushfold [data-model]').forEach(b => b.onclick = () => { model = b.dataset.model; go(); });
  $$('[data-copy]').forEach(b => b.onclick = async () => {
    if (!res) return;
    try { await navigator.clipboard.writeText(rangeToText(b.dataset.copy === 'push' ? res.push.freq : called(res).freq)); b.textContent = 'Copied'; }
    catch { b.textContent = 'Copy blocked'; }
    setTimeout(() => (b.textContent = 'Copy range'), 1500);
  });
  go();
}
export const pushfoldState = () => ({ model, who, caller, stack: +$('#pfStack').value, dead: +$('#pfDead').value, icm: getIcm() });

// Examples, and what older versions saved, have the blinds and a list of others: those take the free seats, from the button on
function setIcm(p) {
  const more = p.stacks ? p.more : list(p.others), stacks = p.stacks || { SB: p.sb, BB: p.bb };
  if (!p.stacks) for (const s of ['BTN', 'CO', 'HJ', 'UTG']) if (more.length) stacks[s] = more.shift();
  for (const s of SEATS) field(s).value = stacks[s] || '';
  $('#icmOthers').value = Array.isArray(more) ? more.join(', ') : more || ''; $('#icmPay').value = p.pay; $('#icmDead').value = String(p.dead);
}
const getIcm = () => ({ stacks: Object.fromEntries(SEATS.map(s => [s, +field(s).value || 0])), more: $('#icmOthers').value, pay: $('#icmPay').value, dead: +$('#icmDead').value });

// The same shape for both solvers: { push: { freq, ev, pct }, calls: [{ seat, freq, ev, pct }] }
const blinds = r => ({ push: { freq: r.push, ev: r.pushEV, pct: r.pushPct }, calls: [{ seat: 'BB', freq: r.call, ev: r.callEV, pct: r.callPct }] });
// Solves in small steps, so that the page stays smooth. Returns null if something else was asked in the meantime.
async function solve(args, mine) {
  const key = JSON.stringify(args); if (done.has(key)) return done.get(key);
  let t = performance.now();
  for (const steps = shoveSteps(args); ;) {
    const x = steps.next(); if (x.done) { const { push, calls } = x.value; done.set(key, { push, calls }); return done.get(key); }
    if (performance.now() - t > 12) { await new Promise(r => setTimeout(r)); if (mine !== job) return null; t = performance.now(); }
  }
}
const called = r => r.calls.find(c => c.seat === caller) || r.calls.at(-1);

async function go() {
  const mine = ++job, icm = model === 'icm', I = getIcm(), info = $('#icmInfo'), pay = list(I.pay), more = list(I.more), seated = icm ? SEATS.filter(s => I.stacks[s] > 0) : SEATS, seat = seated.includes(who) ? who : 'SB';
  $$('#v-pushfold [data-model]').forEach(b => b.setAttribute('aria-pressed', b.dataset.model === model));
  $$('#pfWho button').forEach(b => { b.setAttribute('aria-pressed', b.dataset.who === seat); b.disabled = !seated.includes(b.dataset.who); });
  $('#pfChip').hidden = icm; $('#pfIcm').hidden = !icm;
  const st = $('#pfStack'), low = seat === 'SB' ? 1 : LOWEST; st.min = low; if (+st.value < low) st.value = low;
  $('#pfS').textContent = st.value; $('#pfStackT').textContent = seat === 'SB' ? 'Effective stack (the smaller of the two)' : 'Stack of every player'; $('#pfLow').hidden = seat === 'SB';
  local.set('pf', pushfoldState());
  const behind = seated.slice(seated.indexOf(seat) + 1);
  $('#pfText').textContent = `${seat === seated[0] ? '' : `Everyone before ${seat} has folded. `}${seat} goes all-in or folds. Then ${and(behind)} ${behind.length > 1 ? 'call or fold' : 'calls or folds'}.`;

  let now = null, chip = null;
  if (icm) {
    const wrong = !(I.stacks.SB >= 1 && I.stacks.BB >= 1) ? 'Fill in the stacks of SB and BB, at least 1 bb each.' : seated.some(s => I.stacks[s] < 1) || more.some(x => x < 1) ? 'Stacks must be at least 1 bb.' : !pay.length ? 'Enter the payouts, e.g. 50, 30, 20.' : seated.length + more.length > 10 ? 'Up to 10 players in total.' : '';
    if (wrong) { info.textContent = wrong; return; }
    const rest = seated.slice(0, seated.indexOf(seat)).map(s => I.stacks[s]).concat(more), mineOnly = Object.fromEntries([seat, ...behind].map(s => [s, I.stacks[s]]));
    if (seat === 'SB') {
      const u = icmOutcomes({ sb: I.stacks.SB, bb: I.stacks.BB, others: rest, payouts: pay, dead: I.dead }), sc = k => ({ sb: u[k].sb * 100, bb: u[k].bb * 100 }); // in % of the prize pool
      now = blinds(solveGeneral({ sbFold: sc('sbFold'), bbFold: sc('bbFold'), sbWin: sc('sbWin'), bbWin: sc('bbWin') }, 'icm|' + JSON.stringify([I, rest])));
      chip = blinds(solvePushFold(Math.min(I.stacks.SB, I.stacks.BB), I.dead));
    } else {
      wait(seat); info.textContent = '';
      now = await solve({ shover: seat, stacks: I.stacks, dead: I.dead, others: more, payouts: pay }, mine); if (!now) return;
      chip = await solve({ shover: seat, stacks: mineOnly, dead: I.dead, boards: 300 }, mine); if (!chip) return;
    }
    const both = (r, c) => `<b>${pct(r.pct, 0)}</b> (chip EV ${pct(c.pct, 0)})`;
    info.innerHTML = `${seated.length + more.length} players, ${pay.length} paid. With ICM, ${and([`${seat} shoves ${both(now.push, chip.push)}`, ...now.calls.map((c, i) => `${c.seat} calls ${both(c, chip.calls[i])}`)])}.`
      + (seat !== 'SB' && [seat, ...behind].some(s => I.stacks[s] < LOWEST) ? ` With stacks under ${LOWEST} bb, more than two players often call. That is not counted here, so this is less exact.` : '');
  } else if (seat === 'SB') now = blinds(solvePushFold(+st.value, +$('#pfDead').value));
  else { const args = { shover: seat, stacks: +st.value, dead: +$('#pfDead').value }; if (!done.has(JSON.stringify(args))) { wait(seat); await new Promise(r => setTimeout(r, 150)); if (mine !== job) return; } now = await solve(args, mine); if (!now) return; } // a short pause while the slider moves
  res = now; show(seat, chip);
}
function wait(seat) {
  $('#pfPushT').innerHTML = `${seat} shoves<span>Working it out…</span>`; $('#pfCallT').innerHTML = '<span>Working it out…</span>'; $('#pfCallers').innerHTML = '';
  $('.pf').setAttribute('aria-busy', 'true'); for (const id of ['#pfHoverP', '#pfHoverC']) $(id).textContent = '';
}
function show(seat, chip) {
  const chips = model === 'chip', unit = chips ? ' bb' : '% of the prize pool'; let c = called(res);
  $('.pf').removeAttribute('aria-busy'); $$('#v-pushfold [data-icm]').forEach(el => { el.hidden = chips; });
  $('#pfPushT').innerHTML = `${seat} shoves<span>${pct(res.push.pct)} of hands</span>`;
  $('#pfHoverP').textContent = 'Point at a hand to see what shoving gains over folding.';
  const draw = (gridId, outId, r, base, col, verb) => {
    const out = $(outId), { freq, ev } = r, other = id => !!base && (base.freq[id] >= 0.5) !== (freq[id] >= 0.5);
    drawGrid($(gridId), id => ({
      segs: [[col, freq[id]], ['var(--fold)', 1 - freq[id]]],
      note: Number.isFinite(ev[id]) ? (ev[id] >= 0 ? '+' : '') + ev[id].toFixed(chips ? 1 : 2) : '', ring: other(id),
    }), { onHover: id => {
      const g = ev[id], f = freq[id];
      out.innerHTML = `<b>${CLASS_NAMES[id]}</b> ${f >= 1 ? verb : f <= 0 ? 'fold' : `${verb} ${Math.round(f * 100)}%`} · ${verb === 'shove' ? 'shoving' : 'calling'} ${g >= 0 ? 'gains' : 'loses'} <b>${Math.abs(g).toFixed(chips ? 2 : 3)}${unit}</b> vs folding`
        + (other(id) ? ` · chip EV would ${base.freq[id] >= 0.5 ? verb : 'fold'}` : '');
    } });
  };
  draw('#pfPush', '#pfHoverP', res.push, chip?.push, 'var(--accent)', 'shove');
  const calls = () => {
    c = called(res); $('#pfCallT').innerHTML = `${c.seat} calls<span>${pct(c.pct)} of hands</span>`;
    $('#pfHoverC').textContent = `Point at a hand to see what calling gains over folding.${res.calls.length > 1 ? ` This is for when nobody has called before ${c.seat}.` : ''}`;
    $('#pfCallers').innerHTML = res.calls.map(x => `<button type="button" data-seat="${x.seat}" aria-pressed="${x === c}">${x.seat} <small>${pct(x.pct, 0)}</small></button>`).join('');
    $$('#pfCallers button').forEach(b => b.onclick = () => { caller = b.dataset.seat; local.set('pf', pushfoldState()); calls(); $(`#pfCallers [data-seat="${caller}"]`).focus(); });
    draw('#pfCall', '#pfHoverC', c, chip?.calls.find(x => x.seat === c.seat), 'var(--call)', 'call');
  };
  calls();
}
