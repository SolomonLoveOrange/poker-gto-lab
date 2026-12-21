// Push/fold page: heads-up shove/call ranges by stack depth, in chip EV or with ICM.
import { CLASS_NAMES } from '../engine/poker.js';
import { solvePushFold, solveGeneral } from '../engine/pushfold.js';
import { icmOutcomes, ICM_PRESETS } from '../engine/icm.js';
import { $, $$, esc, pct, drawGrid, rangeToText } from './common.js';
import { local } from '../storage.js';


let model = 'chip', res = null, chip = null;
const list = s => s.split(/[,\s]+/).filter(Boolean).map(Number).filter(x => x >= 0);

export function initPushFold(restore) {
  const st = $('#pfStack');
  const saved = restore || local.get('pf', null);
  if (saved) {
    model = saved.model || 'chip'; st.value = saved.stack ?? 10; $('#pfDead').value = saved.dead ?? 0;
    if (saved.icm) setIcm(saved.icm);
  }
  if (!saved?.icm) setIcm(ICM_PRESETS[0]);
  $('#icmPreset').innerHTML = '<option value="">Choose…</option>' + ICM_PRESETS.map((p, i) => `<option value="${i}">${esc(p.name)}</option>`).join('');
  $('#icmPreset').onchange = e => { const p = ICM_PRESETS[+e.target.value]; if (p) { setIcm(p); go(); } e.target.value = ''; };
  st.addEventListener('input', go); $('#pfDead').addEventListener('change', go);
  for (const id of ['icmSB', 'icmBB', 'icmOthers', 'icmPay', 'icmDead']) $('#' + id).addEventListener('change', go);
  $$('#v-pushfold .seg button').forEach(b => b.onclick = () => { model = b.dataset.model; go(); });
  $$('[data-copy]').forEach(b => b.onclick = async () => {
    const txt = rangeToText(res[b.dataset.copy]);
    try { await navigator.clipboard.writeText(txt); b.textContent = 'Copied'; }
    catch { b.textContent = 'Copy blocked'; }
    setTimeout(() => (b.textContent = 'Copy range'), 1500);
  });
  go();
}
export const pushfoldState = () => ({ model, stack: +$('#pfStack').value, dead: +$('#pfDead').value, icm: getIcm() });

function setIcm(p) {
  $('#icmSB').value = p.sb; $('#icmBB').value = p.bb; $('#icmOthers').value = p.others; $('#icmPay').value = p.pay;
  $('#icmDead').value = String(p.dead);
}
function getIcm() {
  return { sb: +$('#icmSB').value, bb: +$('#icmBB').value, others: $('#icmOthers').value, pay: $('#icmPay').value, dead: +$('#icmDead').value };
}

function go() {
  $$('#v-pushfold .seg button').forEach(b => b.setAttribute('aria-pressed', b.dataset.model === model));
  $('#pfChip').hidden = model !== 'chip'; $('#pfIcm').hidden = model !== 'icm';
  local.set('pf', pushfoldState());
  if (model === 'chip') {
    const S = +$('#pfStack').value;
    $('#pfS').textContent = S;
    res = solvePushFold(S, +$('#pfDead').value);
    chip = null;
    $('#pfPP').textContent = pct(res.pushPct); $('#pfCP').textContent = pct(res.callPct);
  } else {
    const I = getIcm(), others = list(I.others), pay = list(I.pay);
    const info = $('#icmInfo');
    if (!(I.sb >= 1 && I.bb >= 1) || !pay.length || others.length > 8) {
      info.textContent = !pay.length ? 'Enter the payouts, e.g. 50, 30, 20.' : others.length > 8 ? 'Up to 10 players in total.' : 'Stacks must be at least 1 bb.';
      return;
    }
    const u = icmOutcomes({ sb: I.sb, bb: I.bb, others, payouts: pay, dead: I.dead });
    const scale = 100;   // show as % of the prize pool
    const sc = k => ({ sb: u[k].sb * scale, bb: u[k].bb * scale });
    res = solveGeneral({ sbFold: sc('sbFold'), bbFold: sc('bbFold'), sbWin: sc('sbWin'), bbWin: sc('bbWin') }, 'icm|' + JSON.stringify(I));
    chip = solvePushFold(Math.min(I.sb, I.bb), I.dead);
    info.innerHTML = `${2 + others.length} players, ${pay.length} paid. With ICM the small blind shoves <b>${pct(res.pushPct, 0)}</b> (chip EV ${pct(chip.pushPct, 0)}) and the big blind calls <b>${pct(res.callPct, 0)}</b> (chip EV ${pct(chip.callPct, 0)}). Outlined hands play differently than in chip EV.`;
  }
  $('#pfPP2').textContent = pct(res.pushPct) + ' of hands'; $('#pfCP2').textContent = pct(res.callPct) + ' of hands';
  const unit = model === 'chip' ? ' bb' : '% of the prize pool';
  const draw = (gridId, outId, freq, ev, base, col, verb) => {
    const out = $(outId);
    drawGrid($(gridId), id => ({
      segs: [[col, freq[id]], ['var(--fold)', 1 - freq[id]]],
      note: Number.isFinite(ev[id]) ? (ev[id] >= 0 ? '+' : '') + ev[id].toFixed(model === 'chip' ? 1 : 2) : '',
      ring: base ? (base[id] >= 0.5) !== (freq[id] >= 0.5) : false,
    }), { onHover: id => {
      const g = ev[id], f = freq[id];
      out.innerHTML = `<b>${CLASS_NAMES[id]}</b> ${f >= 1 ? verb : f <= 0 ? 'fold' : `${verb} ${Math.round(f * 100)}%`} · ${verb === 'shove' ? 'shoving' : 'calling'} ${g >= 0 ? 'gains' : 'loses'} <b>${Math.abs(g).toFixed(model === 'chip' ? 2 : 3)}${unit}</b> vs folding`
        + (base && (base[id] >= 0.5) !== (f >= 0.5) ? ` · chip EV would ${base[id] >= 0.5 ? verb : 'fold'}` : '');
    } });
  };
  draw('#pfPush', '#pfHoverP', res.push, res.pushEV, chip?.push, 'var(--accent)', 'shove');
  draw('#pfCall', '#pfHoverC', res.call, res.callEV, chip?.call, 'var(--call)', 'call');
}
