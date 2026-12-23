// Calibration: replaces the preflop model's fixed position edge with results measured from real flop solves.
// Each round solves a fixed sample of flops for the single-raised pot and the 3-bet pot, measures how much
// of the pot every hand really wins, turns that into one bonus per hand, and solves the preflop model again.
// No DOM and no workers here: the caller passes in solveFlop, so it runs in the page, in Node and in tests.
import { CLASS_SIZE, parseCards, rangeFromClassWeights } from './poker.js';
import { tables } from './pushfold.js';
import { PreflopSolver, measuredShare } from './preflop.js';
import { flopSample } from './flop-sample.js';

export const CAL_VERSION = 1;                      // raise it when saved results or finished flops stop being valid
export const PRESETS = { quick: { flops: 12, rounds: 2 }, accurate: { flops: 24, rounds: 3 } };
export const BETS = { oopBets: [[33], [75], [75]], ipBets: [[33], [75], [75]], raises: [], maxRaises: 0 }; // flop, turn, river
export const BETS_TEXT = '33% of the pot on the flop, 75% on the turn, 75% on the river, no raises';
export const MIN_COMBOS = 20;                      // a pot either player reaches with fewer combos is not measured
const FILLER = 0.02;                               // extra weight, as a share of the range, for hands that never get there
const MEASURED = ['srp', '3bet'];                  // 4-bet pots keep the fixed edge
const ITERS = 1200, FLOOR_TOL = 5e-4;
const SOLVE = { maxSeconds: Infinity, maxIters: 1000, checkEvery: 5 }; // stop by accuracy only, so results don't depend on speed

const N = 169, ids = [...Array(N).keys()];
const sum = (n, f) => { let s = 0; for (let i = 0; i < n; i++) s += f(i); return s; };
const round = (x, d = 6) => (Number.isFinite(x) ? +x.toPrecision(d) : null);
export const combosIn = cw => sum(N, i => cw[i] * CLASS_SIZE[i]);

// ---------------- keys for saved results and finished flops ----------------
function hash(text) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (b >>> 0).toString(16).padStart(8, '0') + (a >>> 0).toString(16).padStart(8, '0');
}
// The exact setup a result belongs to. The range counts by its weights, so different text for the same hands matches.
export const setupKey = s => hash(JSON.stringify([CAL_VERSION, s.opener, s.stack, s.open, s.threeBet, s.fourBet, s.antes || 0, Array.from(s.openRange, x => +x.toFixed(3))]));
// Everything the flop solver is given: a finished flop is reused only for exactly the same job.
const flopKey = j => hash(JSON.stringify([CAL_VERSION, j.flop, j.pot, j.behind, j.ranges, j.bets, j.target, SOLVE.checkEvery]));

// ---------------- what to solve ----------------
// Ranges [OOP, IP] for one pot. Hands that never get there still need a result, because the next round may
// want to play them, so they get a tiny weight: at most 2% of the range in total. Only hands the opener
// opens count for the opener.
export function flopRanges(spot, pot) {
  const opener = 0, order = [1 - pot.ip, pot.ip];
  const real = order.map(p => combosIn(pot.ranges[p]));
  const ranges = order.map((p, k) => {
    const can = i => p !== opener || spot.openRange[i] > 0, all = sum(N, i => (can(i) ? CLASS_SIZE[i] : 0));
    return ids.map(i => (can(i) ? +Math.max(pot.ranges[p][i], FILLER * real[k] / all).toFixed(6) : 0));
  });
  return { ranges, combos: real };
}
export function flopJob(pot, flop, target, bets = BETS) {
  const board = parseCards(flop);
  return { kind: pot.kind, flop, pot: pot.pot, behind: pot.behind, ranges: pot.inputs, bets, target,
    cfg: { board, pot: pot.pot, stack: pot.behind, ...bets, addAllIn: false, allInAt: 0.67 }, weights: pot.inputs.map(rangeFromClassWeights) };
}
// Solves a job with a SolverClient. settings: { memLimit, threads }
export const flopSolver = (client, settings) => async (job, onProgress) => {
  const d = await client.solve(job.cfg, job.weights, { ...settings, ...SOLVE, target: job.target }, onProgress);
  if (d.stopped) throw new Error('Stopped.');
  return { expl: d.expl, t: d.t, seconds: d.elapsed, converged: d.converged, players: d.converged ? classTotals(await client.values(), job.pot) : null };
};

// Totals per hand class for [OOP, IP], as shares of the pot. Totals, not averages, so flops can be added up.
// gap: how much a perfect counter-strategy would add, averaged over every hand (also those outside the range).
export function classTotals(values, pot) {
  return values.map(v => {
    const m = new Float64Array(N), ev = new Float64Array(N), eq = new Float64Array(N); let gap = 0, all = 0;
    for (let h = 0; h < v.cls.length; h++) {
      const w = v.mass[h], c = v.cls[h]; if (!(w > 1e-12)) continue;
      m[c] += w; ev[c] += w * v.ev[h] / pot; eq[c] += w * v.equity[h]; gap += w * (v.best[h] - v.ev[h]) / pot; all += w;
    }
    return { m: Array.from(m, x => round(x)), ev: Array.from(ev, x => round(x)), eq: Array.from(eq, x => round(x)), gap: round(gap / all) };
  });
}

// ---------------- from flop results to bonuses ----------------
// Realization of every class: total EV / total equity over the flops (never an average of ratios).
export function realization(results, weights, p) {
  return ids.map(i => {
    const ev = sum(results.length, f => weights[f] * results[f].players[p].ev[i]), eq = sum(results.length, f => weights[f] * results[f].players[p].eq[i]);
    return eq > 0 ? ev / eq : NaN;
  });
}
// Average equity of every class on these flops
const seenEquity = (results, weights, p) => ids.map(i => sum(results.length, f => weights[f] * results[f].players[p].eq[i]) / sum(results.length, f => weights[f] * results[f].players[p].m[i]));
// How uncertain each class's average share is after these flops (standard error, as a share of the pot).
// Most of the difference between flops is just the hand's equity there, and the sample is balanced on equity.
// What counts as noise is the rest: how far each flop is from a curve of share against equity.
export function flopNoise(results, weights, p) {
  const n = results.length; if (n < 2) return ids.map(() => Infinity);
  const curve = e => [1, e, e * e, e ** 3], rows = [];
  for (const i of ids) results.forEach((r, f) => { const q = r.players[p], m = q.m[i]; if (m > 0) rows.push({ i, w: weights[f] * m, e: q.eq[i] / m, s: q.ev[i] / m }); });
  const fit = leastSquares(rows.map(r => curve(r.e)), rows.map(r => r.s), rows.map(r => r.w)), by = ids.map(() => []);
  for (const r of rows) by[r.i].push({ w: r.w, d: r.s - fit(curve(r.e)) });
  return by.map(list => {
    if (list.length < 2) return Infinity;
    const W = list.reduce((t, r) => t + r.w, 0), mean = list.reduce((t, r) => t + r.w * r.d, 0) / W;
    return Math.sqrt(list.length / (list.length - 1) * list.reduce((t, r) => t + (r.w / W * (r.d - mean)) ** 2, 0));
  });
}
// Average equity of each class against a range, from the all-in table (p = 1: in position)
function equityVs(opp) {
  const { EQ, PAIRS } = tables();
  return ids.map(i => { let m = 0, e = 0; for (let j = 0; j < N; j++) { const w = opp[j] * PAIRS[i * N + j]; m += w; e += w * EQ[i * N + j]; } return m > 0 ? { mass: m, eq: e / m } : { mass: 0, eq: NaN }; });
}
const isPair = i => +(CLASS_SIZE[i] === 6), isSuited = i => +(CLASS_SIZE[i] === 4);
// Weighted least squares; returns a function that predicts y from a row
function leastSquares(rows, y, w) {
  const K = rows[0].length, A = Array.from({ length: K }, () => new Float64Array(K + 1));
  rows.forEach((r, n) => { for (let a = 0; a < K; a++) { for (let b = 0; b < K; b++) A[a][b] += w[n] * r[a] * r[b]; A[a][K] += w[n] * r[a] * y[n]; } });
  for (let a = 0; a < K; a++) A[a][a] += 1e-9;
  for (let a = 0; a < K; a++) {
    let p = a; for (let b = a + 1; b < K; b++) if (Math.abs(A[b][a]) > Math.abs(A[p][a])) p = b; [A[a], A[p]] = [A[p], A[a]];
    for (let b = 0; b < K; b++) if (b !== a) { const f = A[b][a] / A[a][a]; for (let c = a; c <= K; c++) A[b][c] -= f * A[a][c]; }
  }
  return row => row.reduce((s, x, a) => s + x * A[a][K] / A[a][a], 0);
}
// The share of the pot each class should get: its realization R x its equity, with two limits.
//  1. A noisy result is not trusted on its own. It is pulled towards the trend of hands with similar equity (with
//     a bonus for pairs and suited hands), in proportion to its noise, so a few lucky flops can't create an
//     extreme value. seen = its equity on the flops that were solved: a lucky sample also counts as noise.
//  2. No share is below 0: a player can always check and fold.
export function shareTargets(R, noise, eq, seen, flops, deep) {
  const use = ids.filter(i => Number.isFinite(R[i]) && eq[i] > 0 && seen[i] > 0), W = use.reduce((s, i) => s + CLASS_SIZE[i], 0);
  const row = (i, e) => [1, e, e * e, isPair(i), isSuited(i)], raw = ids.map(i => R[i] * eq[i]), mean = f => use.reduce((s, i) => s + CLASS_SIZE[i] * f(i), 0) / W;
  const fit = leastSquares(use.map(i => row(i, eq[i])), use.map(i => raw[i]), use.map(i => CLASS_SIZE[i])), line = i => fit(row(i, eq[i]));
  const typical = mean(i => noise[i] ** 2), luck = i => fit(row(i, seen[i])) / seen[i] * eq[i] - line(i);
  const real = Math.max(0, mean(i => (raw[i] - line(i)) ** 2) - mean(i => noise[i] ** 2 + luck(i) ** 2)); // how much hands truly differ from the trend
  const out = ids.map(() => NaN), trust = ids.map(() => 0);
  for (const i of use) {
    const v = ((flops - 1) * noise[i] ** 2 + 4 * typical) / (flops + 3) + luck(i) ** 2; // few flops: lean on the typical noise of all hands
    trust[i] = Number.isFinite(v) && real > 0 ? real / (real + v) : 0;
    out[i] = Math.min(1 + deep, Math.max(0, line(i) + trust[i] * (raw[i] - line(i))));
  }
  return { share: out, trust };
}
// Bonuses x (in position) and y (out of position) so that share = e + x - y gives every class its target share.
// Adding the same number to every x and y changes nothing, so it is fixed by one rule: the out-of-position
// bonuses average 0 over that player's range. Then y says how a hand does compared with its own range, and
// the average x is the whole advantage of position.
export function fitBonuses(targets, ranges) {
  const { EQ, PAIRS } = tables(), side = [equityVs(ranges[1]), equityVs(ranges[0])], ok = [0, 1].map(p => ids.filter(i => ranges[p][i] > 0 && side[p][i].mass > 0 && Number.isFinite(targets[p][i])));
  const W = [0, 1].map(p => ids.map(i => ranges[p][i] * side[p][i].mass));
  // Both players' targets must add up to the whole pot. They miss it slightly, because boards block cards.
  const total = [0, 1].map(p => ok[p].reduce((s, i) => s + W[p][i] * targets[p][i], 0)), pot = ok[1].reduce((s, i) => s + W[1][i], 0), scale = pot / (total[0] + total[1]);
  const T = targets.map(t => t.map(x => x * scale)), x = new Float64Array(N), y = new Float64Array(N);
  for (let it = 0, moved = 1; it < 2000 && moved > 1e-12; it++) {
    moved = 0;
    for (const i of ok[1]) { let s = 0; for (const j of ok[0]) s += ranges[0][j] * PAIRS[i * N + j] * y[j]; const v = T[1][i] - side[1][i].eq + s / side[1][i].mass; moved = Math.max(moved, Math.abs(v - x[i])); x[i] = v; }
    for (const j of ok[0]) { let s = 0; for (const i of ok[1]) s += ranges[1][i] * PAIRS[j * N + i] * (EQ[i * N + j] + x[i]); const v = T[0][j] - 1 + s / side[0][j].mass; moved = Math.max(moved, Math.abs(v - y[j])); y[j] = v; }
  }
  const fit = { x: Array.from(x), y: Array.from(y), scale, share: T };
  const mean = ok[1].reduce((s, i) => s + W[1][i] * x[i], 0) / pot;
  ids.forEach(i => { if (!ok[1].includes(i)) fit.x[i] = mean; }); // hands the opener never opens: never used, keep them neutral
  return centre(fit, ranges);
}
function centre(fit, ranges) {
  const w = equityVs(ranges[1]).map((e, j) => ranges[0][j] * e.mass), W = w.reduce((a, b) => a + b, 0), c = fit.y.reduce((s, v, j) => s + v * w[j], 0) / W;
  return { ...fit, x: fit.x.map(v => v - c), y: fit.y.map(v => v - c) };
}
// Average share of the pot for each class of both players [OOP, IP] against the ranges [OOP, IP]
export function averageShares(m, ranges, deep) {
  const { EQ, PAIRS } = tables();
  return [0, 1].map(p => ids.map(i => {
    let mass = 0, s = 0;
    for (let j = 0; j < N; j++) { const w = ranges[1 - p][j] * PAIRS[i * N + j]; if (!w) continue; mass += w; s += w * (p ? measuredShare(EQ[i * N + j], m.x[i], m.y[j], deep) : 1 - measuredShare(EQ[j * N + i], m.x[j], m.y[i], deep)); }
    return mass > 1e-9 ? s / mass : NaN;
  }));
}
// Solves the preflop model with measured bonuses. The model's ranges are not the ones that were measured, so a
// weak hand's average share could dip below 0 against the new ones. Lift those hands back to 0 (the opponent
// gets that much less, so shares still add up to 1) and solve again until none is left. The bonuses that come
// back are the ones the model was solved with, shifted so the rule above holds for the model's own ranges.
export function solveMeasured(spot, measured, iters = ITERS) {
  let m = measured;
  for (let pass = 0; ; pass++) {
    const solver = new PreflopSolver({ ...spot, measured: m }), lifted = { ...m }, used = { ...m }; solver.iterate(iters);
    let worst = 0;
    for (const f of solver.flopSpots()) {
      if (!m[f.kind]) continue;
      const ranges = [f.ranges[1 - f.ip], f.ranges[f.ip]], deep = f.behind / f.pot;
      if (Math.min(...ranges.map(combosIn)) < 0.01) continue;
      const b = lifted[f.kind] = { x: [...m[f.kind].x], y: [...m[f.kind].y] }; used[f.kind] = centre(m[f.kind], ranges);
      const plays = (p, i) => (p === 1 ? f.ip : 1 - f.ip) !== 0 || spot.openRange[i] > 0; // the opener's folded hands don't count
      for (let k = 0; k < 20; k++) {
        const low = averageShares(b, ranges, deep).map((a, p) => a.map((s, i) => (s < 0 && plays(p, i) ? -s : 0))), top = Math.max(...low[0], ...low[1]);
        if (!k) worst = Math.max(worst, top);
        if (top < 1e-9) break;
        low[0].forEach((d, j) => { b.y[j] += d; }); low[1].forEach((d, i) => { b.x[i] += d; });
      }
    }
    if (worst <= FLOOR_TOL || pass >= 15) return { solver, measured: used, floorMiss: worst };
    m = lifted;
  }
}
// Later rounds were measured at better ranges, so round k counts k times.
const blend = (list, pick) => { const W = list.reduce((s, _, k) => s + k + 1, 0); return pick(list[0]).map((_, i) => list.reduce((s, a, k) => s + (k + 1) * pick(a)[i], 0) / W); };

// Bonuses for each measured pot, from the flops of every round so far. keep(f): which sample flops to use.
function bonuses(rounds, keep = () => true) {
  const out = {};
  for (const kind of MEASURED) {
    const fits = [];
    for (const r of rounds) {
      const p = r.pots.find(q => q.kind === kind && q.results); if (!p) continue;
      const use = p.results.map((_, f) => f).filter(keep), res = use.map(f => p.results[f]), w = use.map(f => p.weights[f]), deep = p.behind / p.pot;
      const R = [0, 1].map(k => realization(res, w, k)), noise = [0, 1].map(k => flopNoise(res, w, k)), seen = [0, 1].map(k => seenEquity(res, w, k)), eq = [0, 1].map(k => equityVs(p.inputs[1 - k]).map(e => e.eq));
      const t = [0, 1].map(k => shareTargets(R[k], noise[k], eq[k], seen[k], res.length, deep));
      fits.push({ ...fitBonuses(t.map(q => q.share), p.inputs), R, noise, trust: t.map(q => q.trust) });
    }
    if (fits.length) out[kind] = { ...fits.at(-1), x: blend(fits, f => f.x), y: blend(fits, f => f.y) };
  }
  return out;
}
// How often each action is used at the start, by the big blind facing the open: { fold, call, raise, allin }
export function rootMix(solver) {
  const r = solver.report([]), W = sum(N, i => r.classes[i].weight * CLASS_SIZE[i]);
  return { fold: 0, call: 0, raise: 0, allin: 0, ...Object.fromEntries(r.actions.map((a, k) => [a.kind, sum(N, i => r.classes[i].strat[k] * r.classes[i].weight * CLASS_SIZE[i]) / W])) };
}
export const biggestChange = (a, b) => Math.max(...Object.keys(a).map(k => Math.abs(a[k] - b[k])));

// ---------------- the whole calibration ----------------
// spot: a preflop spot with a numeric edge. options: { flops, rounds, target (% of pot), bets?, iters? }
// io: { solveFlop(job, onProgress), load?(key), save?(key, result), onProgress?(state), signal?, pause? }
// Finished flops go through load/save, so a stopped run picks up where it left off.
export async function calibrate(spot, options, io) {
  const { flops, rounds, target = 1, bets = BETS, iters = ITERS } = options, sample = flopSample(flops), pause = io.pause || (() => new Promise(r => setTimeout(r, 0)));
  const base = new PreflopSolver({ ...spot, measured: undefined }); base.iterate(iters);
  const before = rootMix(base), solved = [base.flopSpots()], done = [], history = [];
  let last = null, finished = 0, reused = 0;
  for (let r = 1; r <= rounds; r++) {
    const pots = solved[0].filter(p => MEASURED.includes(p.kind)).map(p => {
      const same = solved.map(s => s.find(q => q.kind === p.kind)), ranges = [0, 1].map(k => blend(same, q => q.ranges[k]));
      const { ranges: inputs, combos } = flopRanges(spot, { ...p, ranges });
      return { kind: p.kind, pot: p.pot, behind: p.behind, ip: p.ip, inputs, combos, weights: sample.map(s => s.weight), results: Math.min(...combos) >= MIN_COMBOS && p.behind > 0 ? [] : null };
    });
    const live = pots.filter(p => p.results), total = finished + (rounds - r + 1) * live.length * flops;
    for (const { flop } of sample) for (const p of live) {
      io.signal?.throwIfAborted();
      const job = flopJob(p, flop, target, bets), key = flopKey(job), state = { round: r, rounds, done: finished, total, reused, kind: p.kind, flop };
      let res = await io.load?.(key);
      if (res) reused++;
      else {
        io.onProgress?.(state);
        res = await io.solveFlop(job, s => io.onProgress?.({ ...state, solve: s }));
        io.signal?.throwIfAborted();
        if (!res.converged) throw new Error(`Flop ${flop} did not reach ${target}% accuracy, so it was not used.`);
        await io.save?.(key, res);
      }
      p.results.push(res); finished++;
      io.onProgress?.({ ...state, done: finished, reused, seconds: res.seconds });
    }
    done.push({ pots });
    await pause();
    last = solveMeasured(spot, bonuses(done), iters);
    solved.push(last.solver.flopSpots()); history.push(rootMix(last.solver));
    await pause();
  }
  // How sure is the answer? Leave out a sixth of the flops at a time and see how much it moves.
  const G = Math.min(6, flops), parts = [];
  if (done.some(d => d.pots.some(p => p.results))) for (let g = 0; g < G; g++) { io.signal?.throwIfAborted(); parts.push(rootMix(solveMeasured(spot, bonuses(done, f => f % G !== g), iters / 2).solver)); await pause(); }
  const error = parts.length && Object.fromEntries(Object.keys(before).map(k => { const m = parts.reduce((s, p) => s + p[k], 0) / G; return [k, Math.sqrt((G - 1) / G * parts.reduce((s, p) => s + (p[k] - m) ** 2, 0))]; }));
  const fits = bonuses(done), tidy = a => a.map(x => round(x, 5));
  // What was measured, from the last round that solved the pot. share is what each hand wins in the final model.
  const lastTime = kind => { const all = done.map(d => d.pots.find(p => p.kind === kind)); return all.filter(p => p.results).at(-1) || all.at(-1); };
  const final = kind => { const f = last.solver.flopSpots().find(q => q.kind === kind); return averageShares(last.measured[kind], [f.ranges[1 - f.ip], f.ranges[f.ip]], f.behind / f.pot); };
  return {
    version: CAL_VERSION, key: setupKey(spot), spot: { ...spot, measured: undefined, openRange: Array.from(spot.openRange) }, options: { flops, rounds, target, bets },
    measured: Object.fromEntries(Object.entries(last.measured).map(([k, m]) => [k, { x: m.x.map(v => round(v, 8)), y: m.y.map(v => round(v, 8)) }])),
    pots: done.at(-1).pots.map(({ kind }) => {
      const p = lastTime(kind), f = fits[kind], res = p.results || [];
      return { kind: p.kind, pot: p.pot, behind: p.behind, ip: p.ip, combos: p.combos.map(x => round(x, 4)), measured: !!f, expl: res.length ? Math.max(...res.map(x => x.expl)) : null,
        gap: [0, 1].map(k => (res.length ? res.reduce((s, x) => s + x.players[k].gap, 0) / res.length : null)),
        ...(f ? { R: f.R.map(tidy), noise: f.noise.map(tidy), share: final(kind).map(tidy), trust: f.trust.map(tidy) } : {}) };
    }),
    before, history, after: history.at(-1), error: error || null, change: biggestChange(history.at(-1), history.at(-2) || before), floorMiss: last.floorMiss,
    flopsSolved: finished - reused, flopsReused: reused,
  };
}
