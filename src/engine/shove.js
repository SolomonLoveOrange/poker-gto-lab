// Push/fold with more than two players: one player shoves, and everyone behind can call or fold.
// Solved with CFR+ over the 169 hand classes. Two players all-in use the exact equity table. For three, the hands are compared
// on dealt boards. At most two players can call. The small blind against the big blind alone is solved exactly in pushfold.js.
import { CLASS_OF_COMBO, CLASS_SIZE, COMBOS, evalHand } from './poker.js';
import { icmEquity } from './icm.js';
import { tables } from './pushfold.js';

export const SHOVERS = ['UTG', 'HJ', 'CO', 'BTN', 'SB'], SEATS = [...SHOVERS, 'BB'];
const N = 169, vec = () => new Float64Array(N);
const C1 = Uint8Array.from(COMBOS, c => c[0]), C2 = Uint8Array.from(COMBOS, c => c[1]);
// Who finishes where when three players are all-in: 0 = the one who shoved, 1 and 2 = the first and second caller
export const ORDERS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [2, 0, 1], [1, 2, 0], [2, 1, 0]];

// ---------------- dealt boards ----------------
// Every board keeps its possible hands from worst to best. ends: where each group of equal hands stops.
let boards = null;
export function dealBoards(count, seed = 1) {
  if (boards?.count === count && boards.seed === seed) return boards;
  let s = seed; const rnd = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const list = [], deck = [...Array(52).keys()], value = new Float64Array(1326), cards = new Array(7);
  for (let b = 0; b < count; b++) {
    for (let i = 0; i < 5; i++) { const j = i + Math.floor(rnd() * (52 - i)); [deck[i], deck[j]] = [deck[j], deck[i]]; cards[i] = deck[i]; }
    const ids = []; COMBOS.forEach(([x, y], i) => { for (let k = 0; k < 5; k++) if (cards[k] === x || cards[k] === y) return; cards[5] = x; cards[6] = y; value[i] = evalHand(cards); ids.push(i); });
    ids.sort((x, y) => value[x] - value[y]);
    const ends = []; ids.forEach((id, i) => { if (i === ids.length - 1 || value[ids[i + 1]] !== value[id]) ends.push(i + 1); });
    list.push({ ids: Uint16Array.from(ids), ends: Uint16Array.from(ends) });
  }
  return (boards = { count, seed, list });
}
// ranges: class weights. trios: [a, b, c] = indexes of three ranges. For each trio and each of its players: how likely every hand
// is to finish in each of the ORDERS. Hands that share a card with the player's own hand are left out. behind: also work out who
// comes second. That only matters with different stacks, and takes longer.
// The boards are only a sample. How a hand does against one opponent is known exactly, so that corrects how often it wins against two.
export function* threeWay(ranges, trios, { list }, behind, exact) {
  const R = ranges.length, T = trios.length, W = new Float64Array(1326 * R), zero = n => new Float64Array(n);
  for (let i = 0; i < 1326; i++) for (let r = 0; r < R; r++) W[i * R + r] = ranges[r][CLASS_OF_COMBO[i]];
  // jobs: one player of a trio, and the two opponents
  const jobs = trios.flatMap(t => [[t[1], t[2]], [t[0], t[2]], [t[0], t[1]]]), J = jobs.length, X = Uint8Array.from(jobs, j => j[0]), Y = Uint8Array.from(jobs, j => j[1]);
  const p = zero(J * 6 * N), n = zero(J * N), oneX = zero(J * N), oneY = zero(J * N), all = zero(R), low = zero(R), same = zero(R), allC = zero(52 * R), lowC = zero(52 * R), sameC = zero(52 * R), l = zero(R), e = zero(R), ahead = zero(J * 2), total = zero(J * 2);
  for (let b = 0; b < list.length; b++) {
    if (b % 25 === 24) yield; const { ids, ends } = list[b];
    const K = ids.length; all.fill(0); allC.fill(0); low.fill(0); lowC.fill(0);
    for (let k = 0; k < K; k++) { const o = ids[k] * R, a = C1[ids[k]] * R, b = C2[ids[k]] * R; for (let r = 0; r < R; r++) { const x = W[o + r]; all[r] += x; allC[a + r] += x; allC[b + r] += x; } }
    if (behind) { // how often the first opponent has a better hand than the second, and the other way round
      ahead.fill(0); total.fill(0); let from = 0; l.fill(0);
      for (const to of ends) { same.fill(0); for (let k = from; k < to; k++) { const o = ids[k] * R; for (let r = 0; r < R; r++) same[r] += W[o + r]; }
        for (let j = 0; j < J; j++) { const x = X[j], y = Y[j]; total[2 * j] += same[x] * (l[y] + same[y] / 2); total[2 * j + 1] += same[y] * (l[x] + same[x] / 2); }
        for (let r = 0; r < R; r++) l[r] += same[r]; from = to; }
    }
    let from = 0;
    for (const to of ends) {
      same.fill(0);
      for (let k = from; k < to; k++) { const o = ids[k] * R, a = C1[ids[k]] * R, b = C2[ids[k]] * R; for (let r = 0; r < R; r++) { const x = W[o + r]; same[r] += x; sameC[a + r] += x; sameC[b + r] += x; } }
      for (let k = from; k < to; k++) {
        const id = ids[k], o = id * R, a = C1[id] * R, b = C2[id] * R, h = CLASS_OF_COMBO[id];
        for (let r = 0; r < R; r++) { const own = W[o + r]; l[r] = low[r] - lowC[a + r] - lowC[b + r] + (same[r] - sameC[a + r] - sameC[b + r] + own) / 2; e[r] = all[r] - allC[a + r] - allC[b + r] + own; } // hands it beats (half of the equal ones), and all hands
        for (let j = 0; j < J; j++) {
          const x = X[j], y = Y[j], q = j * 6 * N + h, lx = l[x], ly = l[y], gx = e[x] - lx, gy = e[y] - ly; n[j * N + h] += e[x] * e[y]; oneX[j * N + h] += lx * e[y]; oneY[j * N + h] += ly * e[x];
          let below = 0.5, above = 0.5;
          if (behind) { const u = ahead[2 * j], v = ahead[2 * j + 1], s = total[2 * j] - u - (all[x] - low[x]) * low[y], t = total[2 * j + 1] - v - (all[y] - low[y]) * low[x]; if (u + v > 1e-12) below = u / (u + v); if (s + t > 1e-12) above = Math.min(1, Math.max(0, s / (s + t))); }
          const win = lx * ly, last = gx * gy; p[q] += win * below; p[q + N] += win * (1 - below); p[q + 2 * N] += gx * ly; p[q + 3 * N] += gy * lx; p[q + 4 * N] += last * above; p[q + 5 * N] += last * (1 - above);
        }
      }
      if (behind) for (let j = 0; j < J; j++) { const x = X[j], y = Y[j]; ahead[2 * j] += same[x] * (low[y] + same[y] / 2); ahead[2 * j + 1] += same[y] * (low[x] + same[x] / 2); }
      for (let k = from; k < to; k++) { const a = C1[ids[k]] * R, b = C2[ids[k]] * R; for (let r = 0; r < R; r++) { lowC[a + r] += sameC[a + r]; lowC[b + r] += sameC[b + r]; sameC[a + r] = 0; sameC[b + r] = 0; } }
      for (let r = 0; r < R; r++) low[r] += same[r];
      from = to;
    }
  }
  const solo = ranges.map(exact);
  for (let j = 0; j < J; j++) for (let h = 0; h < N; h++) {
    const o = j * N + h, m = n[o]; if (!(m > 0)) continue; const x = solo[X[j]][h], y = solo[Y[j]][h], won = (p[j * 6 * N + h] + p[(j * 6 + 1) * N + h]) / m; if (!(won > 0 && won < 1)) continue;
    const now = Math.min(x, y, won * x * m / oneX[o] * y * m / oneY[o]), up = now / won, down = (1 - now) / (1 - won); for (let i = 0; i < 6; i++) p[(j * 6 + i) * N + h] *= i < 2 ? up : down;
  }
  // from "me, my first opponent, my second opponent" to the order of the three seats
  const seat = [[0, 1, 2], [1, 0, 2], [2, 0, 1]], name = o => ORDERS.findIndex(q => q.every((v, i) => v === o[i]));
  return trios.map((_, t) => [0, 1, 2].map(me => { const j = t * 3 + me, out = []; ORDERS.forEach((q, i) => { out[name(q.map(v => seat[me][v]))] = vec().map((_, h) => (n[j * N + h] > 0 ? p[(j * 6 + i) * N + h] / n[j * N + h] : 0)); }); return out; }));
}

// ---------------- what everyone ends with ----------------
// Stacks after an all-in between the players in `inn`, best hand first. put: what each player has paid so far.
export function settle(stacks, put, dead, inn) {
  const after = stacks.map((s, i) => s - (put[i] || 0)), paid = put.slice();
  const most = i => Math.min(stacks[i], Math.max(...inn.filter(j => j !== i).map(j => stacks[j])));
  for (const i of inn) { paid[i] = most(i); after[i] = stacks[i] - paid[i]; }
  let from = 0; const levels = [...new Set(inn.map(i => paid[i]))].sort((a, b) => a - b);
  levels.forEach((level, k) => {
    let pot = k ? 0 : dead; paid.forEach(x => { pot += Math.max(0, Math.min(x, k === levels.length - 1 ? Infinity : level) - from); });
    after[inn.find(i => paid[i] >= level)] += pot; from = level;
  });
  return after;
}
// What a player's stack is worth: chips won, or a share of the prizes. Players who go out together: the bigger stack finishes higher.
export function worth(before, after, payouts) {
  if (!payouts) return after.map((x, i) => x - before[i]);
  const q = icmEquity(after.map(x => (x > 1e-9 ? x : 0)), payouts), out = after.map((x, i) => i).filter(i => !(after[i] > 1e-9)).sort((a, b) => before[b] - before[a]), left = after.length - out.length;
  out.forEach(i => { const tied = out.map((j, k) => [j, k]).filter(([j]) => before[j] === before[i]); q[i] = tied.reduce((s, [, k]) => s + (payouts[left + k] || 0), 0) / tied.length; });
  return q;
}

const blinds = (seats, stacks) => stacks.map((s, i) => Math.min(s, { SB: 0.5, BB: 1 }[seats[i]] || 0));
const unopposed = (stacks, put, dead, who) => stacks.map((s, i) => (i === who ? s + dead + put.reduce((a, b) => a + b, 0) - put[i] : s - put[i])); // everyone else folds

// ---------------- one player shoves ----------------
// stacks: everyone's, with the players still to act first: [shover, next, ..., BB, others]. seats: names of the first ones.
// pass: what everyone has if the shover folds. A generator: it yields now and then, so that a page can stay responsive.
function* solveSeat({ seats, stacks, dead, payouts, pass, rounds, fresh, boards: count, seed }) {
  const { EQ, PAIRS, NI } = tables(), n = seats.length, P = PAIRS.map((x, i) => x / NI[Math.floor(i / N)]), bits = [...Array(n).keys()];
  const put = blinds(seats, stacks), value = inn => worth(stacks, settle(stacks, put, dead, inn), payouts);
  const against = w => vec().map((_, h) => { let a = 0, b = 0; const o = h * N; for (let j = 0; j < N; j++) { const x = P[o + j] * w[j]; a += x * EQ[o + j]; b += x; } return b > 0 ? a / b : 0; }); // how often each hand beats a range
  const uneven = !!payouts || stacks.slice(0, n).some(x => x !== stacks[0]);
  // who called: none, one player, or two
  const ends = [{ inn: [], u: [worth(stacks, unopposed(stacks, put, dead, 0), payouts)] }];
  for (let x = 1; x < n; x++) ends.push({ inn: [x], u: [value([0, x]), value([x, 0])] });
  const trios = []; for (let x = 1; x < n; x++) for (let y = x + 1; y < n; y++) { const s = [0, x, y], e = { inn: [x, y], u: ORDERS.map(o => value(o.map(k => s[k]))), three: null }; ends.push(e); trios.push(e); }
  // decisions: the shove, then every player behind, when nobody or one player has called
  const nodes = [{ p: 0, called: [] }]; for (let p = 1; p < n; p++) { nodes.push({ p, called: [] }); for (let x = 1; x < p; x++) nodes.push({ p, called: [x] }); }
  for (const d of nodes) Object.assign(d, { now: vec().fill(0.5), sum: vec(), up: vec(), down: vec(), in: vec(), gain: vec() });
  const at = (p, called) => nodes.find(d => d.p === p && d.called.length === called.length && d.called.every((x, i) => x === called[i]));
  // the decisions that lead to an end, and what each player did there
  for (const e of ends) e.path = bits.slice(1).map(p => { const before = e.inn.filter(x => x < p); return before.length < 2 ? { d: at(p, before), call: e.inn.includes(p) } : null; }).filter(Boolean);
  const range = (e, i) => (i === 0 ? nodes[0] : at(e.inn[i - 1], e.inn.slice(0, i - 1)));
  const chance = s => s.call ? s.d.in : s.d.out;
  let weight = 0; const average = d => (weight ? d.sum.map(x => x / weight) : d.now);
  function* refresh(now = average, few = 1) { // three players: slow, so now and then, with the average ranges so far. few: only a part of the boards
    if (!trios.length) return; const used = [...new Set(trios.flatMap(e => [0, 1, 2].map(i => range(e, i))))];
    const res = yield* threeWay(used.map(now), trios.map(e => [0, 1, 2].map(i => used.indexOf(range(e, i)))), { list: dealBoards(count, seed).list.slice(0, Math.ceil(count * few)) }, uneven, against);
    trios.forEach((e, t) => { e.three = res[t]; });
  }
  function reach() { for (const d of nodes) { const w = d.now, o = d.in; d.out ??= vec(); for (let h = 0; h < N; h++) { let s = 0; const r = h * N; for (let j = 0; j < N; j++) s += P[r + j] * w[j]; o[h] = s; d.out[h] = 1 - s; } } }
  const mean = (w, x) => { let a = 0, b = 0; for (let h = 0; h < N; h++) { const q = w[h] * CLASS_SIZE[h]; a += q * x[h]; b += q; } return b > 0 ? a / b : 0; };
  // value of an end for player p (in the hand: per hand; not in the hand: the average), given that it is reached
  function worthAt(e, p) {
    const i = p === 0 ? 0 : e.inn.indexOf(p) + 1, out = vec();
    if (!e.inn.length) return out.fill(e.u[0][p]);
    if (p !== 0 && !i) { let v = 0; e.odds.forEach((x, k) => { v += x * e.u[k][p]; }); return out.fill(v); }
    if (e.inn.length === 1) { const w = range(e, 1 - i).now, A = range(e, 1 - i).in, win = e.u[i][p], lose = e.u[1 - i][p]; for (let h = 0; h < N; h++) { let s = 0; const r = h * N; for (let j = 0; j < N; j++) s += P[r + j] * w[j] * EQ[r + j]; const q = A[h] > 0 ? s / A[h] : 0; out[h] = q * win + (1 - q) * lose; if (i === 0) (e.win ??= vec())[h] = q; } return out; }
    e.three[i].forEach((x, k) => { const u = e.u[k][p]; for (let h = 0; h < N; h++) out[h] += x[h] * u; }); return out;
  }
  function values() { // up: value of going in, down: value of folding, both times how likely the others get there
    for (const e of ends) {
      const w = nodes[0].now.slice(); e.v0 = worthAt(e, 0); for (const s of e.path) { const c = chance(s); for (let h = 0; h < N; h++) w[h] *= c[h]; }
      e.often = w.reduce((s, x, h) => s + x * CLASS_SIZE[h], 0) / 1326; const q = e.inn.length === 1 && mean(w, e.win); e.odds = !e.inn.length ? [1] : e.inn.length === 1 ? [q, 1 - q] : e.three[0].map(x => mean(w, x));
    }
    for (const d of nodes) {
      d.up.fill(0); d.down.fill(0);
      if (d.p === 0) { d.down.fill(pass[0]); for (const e of ends) for (let h = 0; h < N; h++) { let f = e.v0[h]; for (const s of e.path) f *= chance(s)[h]; d.up[h] += f; } continue; }
      for (const e of ends) { const me = e.path.find(s => s.d === d); if (!me) continue;
        const v = worthAt(e, d.p), o = me.call ? d.up : d.down, before = nodes[0].in; for (let h = 0; h < N; h++) { let f = v[h] * before[h]; for (const s of e.path) if (s !== me) f *= chance(s)[h]; o[h] += f; } }
      const all = d.all ??= vec(), first = ends.find(e => e.path.some(s => s.d === d)).path; for (let h = 0; h < N; h++) { let f = nodes[0].in[h]; for (const s of first) { if (s.d === d) break; f *= chance(s)[h]; } all[h] = f; }
    }
  }
  for (const d of nodes) { d.ru = vec(); d.rd = vec(); }
  for (let t = 1; t <= rounds; t++) {
    reach(); if (fresh.includes(t)) yield* refresh(average, t < rounds / 4 ? 1 / 6 : 1); if (t % 5 === 0) yield;
    values();
    for (const d of nodes) for (let h = 0; h < N; h++) { const s = d.now[h], v = s * d.up[h] + (1 - s) * d.down[h]; d.ru[h] = Math.max(0, d.ru[h] + d.up[h] - v); d.rd[h] = Math.max(0, d.rd[h] + d.down[h] - v); const all = d.ru[h] + d.rd[h]; d.now[h] = all > 0 ? d.ru[h] / all : 0.5; }
    if (t > rounds / 10) { weight += t; for (const d of nodes) for (let h = 0; h < N; h++) d.sum[h] += t * d.now[h]; }
  }
  const clean = x => (x > 0.98 ? 1 : x < 0.02 ? 0 : Math.round(x * 100) / 100), share = w => w.reduce((s, x, h) => s + x * CLASS_SIZE[h], 0) / 1326;
  for (const d of nodes) d.now = d.sum.map(x => clean(x / weight));
  reach(); yield* refresh(d => d.now); values();
  // gain: how much going in wins over folding, per hand. left: what each player could still win by playing perfectly, on average
  const left = seats.map(() => 0);
  for (const d of nodes) for (let h = 0; h < N; h++) { const a = d.p ? d.all[h] : 1; d.gain[h] = a > 1e-12 ? (d.up[h] - d.down[h]) / a : NaN; left[d.p] += CLASS_SIZE[h] / 1326 * (Math.max(d.up[h], d.down[h]) - d.now[h] * d.up[h] - (1 - d.now[h]) * d.down[h]); }
  // what everyone has on average, for the player before the shover
  const all = share(nodes[0].now), next = pass.map(x => x * (1 - all));
  for (const e of ends) e.odds.forEach((x, k) => e.u[k].forEach((u, i) => { next[i] += e.often * x * u; }));
  const show = d => ({ freq: d.now, ev: d.gain, pct: share(d.now) });
  return { seats, push: show(nodes[0]), calls: bits.slice(1).map(p => ({ seat: seats[p], ...show(at(p, [])) })), nodes, left, next };
}

// shover: a seat. stacks: { UTG: 10, ... }, or one number for everyone. A seat without a stack is empty. dead: antes in the pot.
// others, payouts: the stacks of players at other tables and the prizes, for ICM. Without payouts, everything is in chips (bb).
export function* shoveSteps({ shover, stacks, dead = 0, others = [], payouts = null, rounds = 400, fresh = [1, 10, 30, 60, 100, 150, 220, 300], boards = payouts ? 300 : 600, seed = 1 }) {
  const table = SEATS.filter(x => typeof stacks === 'number' || stacks[x] > 0), first = table.indexOf(shover), total = payouts?.reduce((a, b) => a + b, 0), prizes = payouts?.map(x => x / total * 100);
  let res = null;
  // With prizes, folding is worth more when the players behind may knock each other out. So their all-ins are solved first.
  for (let s = payouts ? table.length - 2 : first; s >= first; s--) {
    const seats = table.slice(s), names = [...seats, ...table.slice(0, s), ...others.map((_, i) => i)], now = names.map(x => (typeof x === 'number' ? others[x] : typeof stacks === 'number' ? stacks : stacks[x]));
    const pass = names.map(res ? x => res.next.get(x) : (w => (_, i) => w[i])(worth(now, unopposed(now, blinds(seats, now), dead, seats.length - 1), prizes)));
    if (!payouts) pass[0] = -blinds(seats, now)[0];
    res = yield* solveSeat({ seats, stacks: now, dead, payouts: prizes, pass, rounds, fresh, boards, seed }); res.next = new Map(names.map((x, i) => [x, res.next[i]]));
  }
  return res;
}
export const finish = steps => { for (;;) { const x = steps.next(); if (x.done) return x.value; } };
export const solveShove = args => finish(shoveSteps(args));
