// Heads-up push/fold equilibrium (small blind shoves or folds, big blind calls or folds).
// Solved with CFR+ over the 169 hand classes, using a 169x169 all-in equity table and exact
// card-removal counts. Payoffs can be chips (chip EV) or prize-pool shares (ICM).
import { CLASS_COMBOS, COMBOS, CLASS_SIZE } from './poker.js';

let EQ = null;            // Float64Array(169*169): equity of class a vs class b
let PAIRS = null;         // Float64Array(169*169): number of non-clashing combo pairs
let NI = null;            // Float64Array(169): combo pairs of class i against any hand

export function setEquityTable(flat) {
  EQ = Float64Array.from(flat, x => x / 10000);
  PAIRS = new Float64Array(169 * 169);
  NI = new Float64Array(169);
  for (let a = 0; a < 169; a++) for (let b = 0; b < 169; b++) {
    let n = 0;
    for (const i of CLASS_COMBOS[a]) for (const j of CLASS_COMBOS[b]) {
      const [x0, x1] = COMBOS[i], [y0, y1] = COMBOS[j];
      if (x0 !== y0 && x0 !== y1 && x1 !== y0 && x1 !== y1) n++;
    }
    PAIRS[a * 169 + b] = n; NI[a] += n;
  }
}
export const equity = (a, b) => EQ[a * 169 + b];
export const ready = () => !!EQ;
const cache = new Map();

// Chip EV payoffs (in bb, change in stack) for stack S and antes D in the pot.
export function chipOutcomes(S, D = 0) {
  return {
    sbFold: { sb: -0.5, bb: 0.5 + D },
    bbFold: { sb: 1 + D, bb: -1 },
    sbWin: { sb: S + D, bb: -S },
    bbWin: { sb: -S, bb: S + D },
  };
}

export function solvePushFold(stack, dead = 0, iters = 1500) {
  const r = solveGeneral(chipOutcomes(stack, dead), 'chip|' + stack + '|' + dead, iters);
  return Object.assign(r, { stack, dead });
}

// u: { sbFold, bbFold, sbWin, bbWin } each { sb, bb } — what each player ends with.
export function solveGeneral(u, key = JSON.stringify(u), iters = 1500) {
  if (cache.has(key)) return cache.get(key);
  const Rp = new Float64Array(169), Rf = new Float64Array(169), Rc = new Float64Array(169), Rx = new Float64Array(169);
  const sp = new Float64Array(169).fill(0.5), sc = new Float64Array(169).fill(0.5);
  const avgP = new Float64Array(169), avgC = new Float64Array(169);
  const dW = u.sbWin.sb - u.bbWin.sb, bW = u.bbWin.sb;          // SB's called value = eq*dW + bW
  const dB = u.bbWin.bb - u.sbWin.bb, bB = u.sbWin.bb;          // BB's called value = eqBB*dB + bB
  let wsum = 0;
  for (let t = 1; t <= iters; t++) {
    for (let i = 0; i < 169; i++) {
      let vp = 0;
      for (let j = 0; j < 169; j++) {
        const n = PAIRS[i * 169 + j]; if (!n) continue;
        const c = sc[j];
        vp += n * ((1 - c) * u.bbFold.sb + c * (EQ[i * 169 + j] * dW + bW));
      }
      const vf = u.sbFold.sb * NI[i], s = sp[i], v = s * vp + (1 - s) * vf;
      Rp[i] = Math.max(0, Rp[i] + vp - v); Rf[i] = Math.max(0, Rf[i] + vf - v);
      const tot = Rp[i] + Rf[i]; sp[i] = tot > 0 ? Rp[i] / tot : 0.5;
    }
    for (let j = 0; j < 169; j++) {
      let vc = 0, reach = 0;
      for (let i = 0; i < 169; i++) {
        const w = sp[i] * PAIRS[j * 169 + i]; if (!w) continue;
        vc += w * (EQ[j * 169 + i] * dB + bB); reach += w;
      }
      const vf = u.bbFold.bb * reach, s = sc[j], v = s * vc + (1 - s) * vf;
      Rc[j] = Math.max(0, Rc[j] + vc - v); Rx[j] = Math.max(0, Rx[j] + vf - v);
      const tot = Rc[j] + Rx[j]; sc[j] = tot > 0 ? Rc[j] / tot : 0.5;
    }
    if (t > iters / 10) {
      wsum += t;
      for (let k = 0; k < 169; k++) { avgP[k] += t * sp[k]; avgC[k] += t * sc[k]; }
    }
  }
  const push = avgP.map(x => clean(x / wsum)), call = avgC.map(x => clean(x / wsum));
  const m = margins(push, call, u);
  const pct = arr => arr.reduce((s, x, i) => s + x * CLASS_SIZE[i], 0) / 1326;
  const res = { push, call, pushEV: m.sb, callEV: m.bb, pushPct: pct(push), callPct: pct(call), exploit: m.gain };
  cache.set(key, res);
  return res;
}
const clean = x => (x > 0.98 ? 1 : x < 0.02 ? 0 : Math.round(x * 100) / 100);

// Per class: SB's gain from shoving over folding, BB's gain from calling over folding (normalised),
// and how much either player could gain on average by deviating (0 at equilibrium).
function margins(push, call, u) {
  const sb = new Float64Array(169), bb = new Float64Array(169);
  const dW = u.sbWin.sb - u.bbWin.sb, bW = u.bbWin.sb, dB = u.bbWin.bb - u.sbWin.bb, bB = u.sbWin.bb;
  let gainSB = 0, gainBB = 0;
  const total = 1326 * 1225;
  for (let i = 0; i < 169; i++) {
    let vp = 0;
    for (let j = 0; j < 169; j++) {
      const n = PAIRS[i * 169 + j], c = call[j];
      vp += n * ((1 - c) * u.bbFold.sb + c * (EQ[i * 169 + j] * dW + bW));
    }
    const vf = u.sbFold.sb * NI[i];
    sb[i] = (vp - vf) / NI[i];
    gainSB += Math.max(vp, vf) - (push[i] * vp + (1 - push[i]) * vf);
  }
  for (let j = 0; j < 169; j++) {
    let vc = 0, reach = 0;
    for (let i = 0; i < 169; i++) {
      const w = push[i] * PAIRS[j * 169 + i]; if (!w) continue;
      vc += w * (EQ[j * 169 + i] * dB + bB); reach += w;
    }
    const vf = u.bbFold.bb * reach;
    bb[j] = reach ? (vc - vf) / reach : NaN;
    gainBB += Math.max(vc, vf) - (call[j] * vc + (1 - call[j]) * vf);
  }
  return { sb, bb, gain: (gainSB + gainBB) / total / 2 };
}
export const tables = () => ({ EQ, PAIRS, NI });
