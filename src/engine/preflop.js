// Preflop model: an open-raise vs one defender, solved with Discounted CFR over the 169 hand classes.
// All-ins use exact all-in equity. When the hand goes to a flop, postflop play is NOT solved here: each
// player's share of the pot comes from their equity plus either
//   - a fixed bonus for being in position: share = e + edge * e * (1 - e), or
//   - bonuses measured from real flop solves (engine/calibrate.js): share = e + x - y.
// Both players' shares always add up to 1. Folded players' blinds are dead money.
import { tables } from './pushfold.js';
import { CLASS_SIZE, rangeToText } from './poker.js';

export const ORDER = ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB'];          // preflop action order (6-max)
const POST = { SB: 0, BB: 1, UTG: 2, HJ: 3, CO: 4, BTN: 5 };          // postflop order: higher acts later
const BLIND = { SB: 0.5, BB: 1 };

// Usual raise sizes for a stack, never more than the stack itself
export function defaultSizes(opener, stack) {
  const half = x => Math.min(stack, Math.round(x * 2) / 2), open = opener === 'SB' ? 3 : 2.5;
  const threeBet = half(opener === 'SB' ? open * 3 : Math.round(open * 4.5 * 2) / 2);
  return { open, threeBet, fourBet: half(threeBet * 2.2) };
}
// Sizes must grow, and only an all-in may equal the stack. After an all-in 3-bet the 4-bet size is never used.
export const sizesOk = s => s.open >= 1 && s.threeBet > s.open && s.threeBet <= s.stack && s.fourBet <= s.stack && (s.fourBet > s.threeBet || s.threeBet === s.stack);

// A pot from flopSpots() as a postflop spot, with both ranges as text. Hands that get there less than 1% of the time are left out.
export function postflopSpot(f) {
  const text = cw => rangeToText(cw.map(w => (w < 0.01 ? 0 : +w.toFixed(2))));
  return { pot: +f.pot.toFixed(2), stack: +f.behind.toFixed(2), oop: text(f.ranges[1 - f.ip]), ip: text(f.ranges[f.ip]) };
}

// spot: { opener, defender, stack, open, threeBet, fourBet, antes, edge, openRange (169 weights), measured? }
// measured: { srp?: { x, y }, '3bet'?: { x, y } } with one bonus per hand class. Pots without one use the edge.
export function buildPreflop(spot) {
  const S = spot.stack, A = 0, B = 1;
  const posts = [BLIND[spot.opener] || 0, BLIND[spot.defender] || 0];
  const dead = (spot.antes || 0) + ['SB', 'BB'].filter(p => p !== spot.opener && p !== spot.defender).reduce((s, p) => s + BLIND[p], 0);
  const ip = POST[spot.opener] > POST[spot.defender] ? A : B;
  const nodes = [];
  const f = x => (Math.round(x * 10) / 10).toString();
  const POTS = { 1: 'srp', 2: '3bet', 3: '4bet' };                    // which pot a call at each level makes
  function node(player, c, level) {
    const n = { type: 'player', player, contrib: c.slice(), actions: [], children: [], id: nodes.length };
    nodes.push(n);
    const me = player, op = 1 - me, add = (label, kind, child) => { n.actions.push({ label, kind }); n.children.push(child); };
    add('Fold', 'fold', { type: 'fold', loser: me, contrib: c.slice() });
    const callC = c.slice(); callC[me] = c[op];
    add(`Call ${f(c[op] - c[me])}`, 'call', c[op] >= S ? { type: 'allin', contrib: callC } : { type: 'flop', pot: POTS[level], contrib: callC });
    if (c[op] < S) {
      const to = level === 1 ? spot.threeBet : level === 2 ? spot.fourBet : S;
      const sizes = [];
      if (to < S * 0.6 && level <= 2) sizes.push([to, level === 1 ? `3-bet to ${f(to)}` : `4-bet to ${f(to)}`, 'raise']);
      sizes.push([S, 'All-in', 'allin']);
      for (const [amt, label, kind] of sizes) { const nc = c.slice(); nc[me] = amt; add(label, kind, node(op, nc, amt >= S ? 9 : level + 1)); }
    }
    return n;
  }
  const c0 = [spot.open, posts[1]];
  const root = node(B, c0, 1);
  return { root, nodes, dead, ip, stack: S };
}

// In-position player's share of the pot for one matchup: equity e, their hand's bonus x, the opponent's bonus y.
// It counts later bets too, so it can be below 0 or above 1, but never by more than the stacks allow
// (deep = stack behind / pot). The other player gets 1 - share.
export const measuredShare = (e, x, y, deep) => Math.max(-deep, Math.min(1 + deep, e + x - y));

export class PreflopSolver {
  constructor(spot) {
    const { EQ, PAIRS } = tables();
    this.spot = spot; this.g = buildPreflop(spot); this.t = 0;
    const edge = spot.edge ?? 0.4, ip = this.g.ip;
    // M[p][i*169+j]: combo pairs x share of the pot for player p holding i vs j, on a flop / all-in
    const flop = [new Float64Array(169 * 169), new Float64Array(169 * 169)], allin = new Float64Array(169 * 169);
    for (let i = 0; i < 169; i++) for (let j = 0; j < 169; j++) {
      const n = PAIRS[i * 169 + j], e = EQ[i * 169 + j], eOpp = EQ[j * 169 + i];
      const ipShare = x => x + edge * x * (1 - x);
      flop[ip][i * 169 + j] = n * ipShare(e);
      flop[1 - ip][i * 169 + j] = n * (1 - ipShare(eOpp));
      allin[i * 169 + j] = n * e;
    }
    const measured = {};
    for (const n of this.flops()) {
      const m = spot.measured?.[n.pot]; if (!m) continue;
      const deep = (this.g.stack - n.contrib[0]) / this.pot(n.contrib), M = measured[n.pot] = [new Float64Array(169 * 169), new Float64Array(169 * 169)];
      for (let i = 0; i < 169; i++) for (let j = 0; j < 169; j++) {
        const s = measuredShare(EQ[i * 169 + j], m.x[i], m.y[j], deep), k = PAIRS[i * 169 + j];
        M[ip][i * 169 + j] = k * s; M[1 - ip][j * 169 + i] = k * (1 - s);
      }
    }
    this.M = { flop, allin, measured, PAIRS };
    this.reach0 = [Float64Array.from(spot.openRange), new Float64Array(169).fill(1)];
    for (const n of this.g.nodes) { n.regret = new Float64Array(n.actions.length * 169); n.ssum = new Float64Array(n.actions.length * 169); }
  }
  pot(c) { return c[0] + c[1] + this.g.dead; }
  // terminals where both players see a flop
  flops() { return this.g.nodes.flatMap(n => n.children.filter(c => c.type === 'flop')); }
  // Each pot that reaches a flop: its size, the stack behind and both ranges [opener, defender] there (average strategies)
  flopSpots() {
    const out = [];
    const walk = (n, reach) => {
      if (n.type === 'flop') out.push({ kind: n.pot, pot: this.pot(n.contrib), behind: this.g.stack - n.contrib[0], ranges: reach, ip: this.g.ip });
      if (n.type !== 'player') return;
      const s = this.strat(n, true);
      n.children.forEach((c, a) => walk(c, reach.map((r, p) => (p === n.player ? r.map((w, h) => w * s[a * 169 + h]) : r))));
    };
    walk(this.g.root, this.reach0);
    return out;
  }
  strat(n, avg) {
    const nA = n.actions.length, out = new Float64Array(nA * 169), src = avg ? n.ssum : n.regret;
    for (let h = 0; h < 169; h++) {
      let tot = 0; for (let a = 0; a < nA; a++) { const r = src[a * 169 + h]; if (r > 0) tot += r; }
      for (let a = 0; a < nA; a++) { const r = src[a * 169 + h]; out[a * 169 + h] = tot > 0 ? (r > 0 ? r / tot : 0) : 1 / nA; }
    }
    return out;
  }
  terminal(n, T, opp) {
    const out = new Float64Array(169), { PAIRS } = this.M, pot = this.pot(n.contrib), inv = n.contrib[T];
    const Msh = n.type === 'flop' ? (this.M.measured[n.pot] || this.M.flop)[T] : n.type === 'allin' ? this.M.allin : null;
    for (let i = 0; i < 169; i++) {
      let mass = 0, share = 0;
      for (let j = 0; j < 169; j++) { const r = opp[j]; if (!r) continue; mass += r * PAIRS[i * 169 + j]; if (Msh) share += r * Msh[i * 169 + j]; }
      if (n.type === 'fold') out[i] = mass * (n.loser === T ? -inv : pot - inv);
      else out[i] = pot * share - inv * mass;
    }
    return out;
  }
  walk(n, T, opp, mine, mode) {
    if (n.type !== 'player') return this.terminal(n, T, opp);
    const nA = n.actions.length, s = n.player === T && mode === 'br' ? null : this.strat(n, mode !== 'cfr');
    if (n.player === T) {
      const vals = [], out = new Float64Array(169);
      for (let a = 0; a < nA; a++) {
        let cr = null;
        if (mode === 'cfr') { cr = new Float64Array(169); for (let h = 0; h < 169; h++) cr[h] = mine[h] * s[a * 169 + h]; }
        vals.push(this.walk(n.children[a], T, opp, cr, mode));
      }
      for (let h = 0; h < 169; h++) {
        if (mode === 'br') { let m = -Infinity; for (let a = 0; a < nA; a++) m = Math.max(m, vals[a][h]); out[h] = m; }
        else { let v = 0; for (let a = 0; a < nA; a++) v += s[a * 169 + h] * vals[a][h]; out[h] = v; }
      }
      if (mode === 'cfr') {
        const t = this.t, pos = Math.pow(t, 1.5) / (Math.pow(t, 1.5) + 1), g = Math.pow(t / (t + 1), 2);
        for (let a = 0; a < nA; a++) for (let h = 0; h < 169; h++) {
          const i = a * 169 + h; let r = n.regret[i]; r = r > 0 ? r * pos : r * 0.5;
          n.regret[i] = r + vals[a][h] - out[h];
          n.ssum[i] = n.ssum[i] * g + mine[h] * s[i];
        }
      }
      n._vals = vals;
      return out;
    }
    const out = new Float64Array(169);
    for (let a = 0; a < nA; a++) {
      const r = new Float64Array(169); let any = false;
      for (let j = 0; j < 169; j++) { r[j] = opp[j] * s[a * 169 + j]; if (r[j]) any = true; }
      if (!any) continue;
      const v = this.walk(n.children[a], T, r, mine, mode);
      for (let h = 0; h < 169; h++) out[h] += v[h];
    }
    return out;
  }
  iterate(k) { for (let i = 0; i < k; i++) { this.t++; for (const T of [1, 0]) this.walk(this.g.root, T, this.reach0[1 - T], this.reach0[T], 'cfr'); } }
  // how much (bb per hand, averaged over both players) a perfect counter-strategy would gain
  exploitability() {
    const { PAIRS } = tables();
    let g = 0;
    for (const T of [0, 1]) {
      const opp = this.reach0[1 - T], mine = this.reach0[T];
      const br = this.walk(this.g.root, T, opp, null, 'br'), ev = this.walk(this.g.root, T, opp, null, 'ev');
      let num = 0, den = 0;
      for (let h = 0; h < 169; h++) {
        if (!mine[h]) continue;
        num += mine[h] * (br[h] - ev[h]);
        let m = 0; for (let j = 0; j < 169; j++) m += opp[j] * PAIRS[h * 169 + j];
        den += mine[h] * m;
      }
      g += num / den;
    }
    return g / 2;
  }
  // node report: strategy, EV per action and equity per class for the player to act
  report(path) {
    const { EQ, PAIRS } = tables();
    const reach = [Float64Array.from(this.reach0[0]), Float64Array.from(this.reach0[1])];
    let n = this.g.root;
    for (const a of path) { const s = this.strat(n, true); for (let h = 0; h < 169; h++) reach[n.player][h] *= s[a * 169 + h]; n = n.children[a]; }
    const pl = n.player, opp = reach[1 - pl], s = this.strat(n, true), nA = n.actions.length;
    const act = n.children.map(c => this.walk(c, pl, opp, null, 'ev'));
    const classes = [];
    for (let i = 0; i < 169; i++) {
      let mass = 0, eq = 0;
      for (let j = 0; j < 169; j++) { const r = opp[j]; if (!r) continue; mass += r * PAIRS[i * 169 + j]; eq += r * PAIRS[i * 169 + j] * EQ[i * 169 + j]; }
      classes.push({ weight: reach[pl][i], strat: Array.from({ length: nA }, (_, a) => s[a * 169 + i]),
        actEV: act.map(v => (mass ? v[i] / mass : NaN)), equity: mass ? eq / mass : NaN });
    }
    return { player: pl, contrib: n.contrib, pot: this.pot(n.contrib), actions: n.actions.map((a, i) => ({ ...a, ends: n.children[i].type !== 'player' })), classes };
  }
}
