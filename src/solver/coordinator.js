// Parallel solving: the first street lives in a Coordinator; everything after the first card dealt
// is split between helpers by card (helper k holds cards k, k+K, k+2K ...). Each CFR pass walks
// the first street and, at each chance node, asks every helper for its share of the values.
import { makeBuilder, makeHands, Solver, treeBytes } from '../engine/postflop.js';
import { cardStr } from '../engine/poker.js';

// ---------- helper side (runs in a helper worker, or in-process) ----------
export class HelperCore {
  init({ cfg, weights, k, K }) {
    this.H = makeHands(cfg.board, weights);
    const b = makeBuilder(cfg, { split: true });
    const tree = b.tree();
    this.solver = new Solver({ root: null, pot: cfg.pot, stack: cfg.stack, board: cfg.board }, this.H);
    this.kids = tree.stubs.map(st => {
      const idxs = [], children = new Array(st.cards.length);
      st.cards.forEach((card, i) => { if (i % K === k) idxs.push(i); });
      for (const i of idxs) { children[i] = b.child(st, st.cards[i]); this.solver.allocate(children[i]); }
      return { idxs, node: { type: 'chance', cards: st.cards, out: st.out, children } };
    });
    return { bytes: this.solver.bytes };
  }
  eval({ id, T, mode, t, R }) {
    this.solver.t = t;
    const kd = this.kids[id], out = new Float64Array(this.H[T].n);
    this.solver.chanceSum(kd.node, kd.idxs, T, R, 0, mode, out);
    return out;
  }
  report({ id, card, rest, reach, mode }) {
    const kd = this.kids[id], i = kd.node.cards.indexOf(card);
    this.H.forEach((x, p) => { for (const h of x.withCard[card]) reach[p][h] = 0; });
    return this.solver.reportFrom(kd.node.children[i], rest, reach, mode);
  }
}
export class LocalHelper {
  constructor() { this.core = new HelperCore(); }
  call(msg) { try { return Promise.resolve(this.core[msg.cmd](msg)); } catch (e) { return Promise.reject(e); } }
}

// ---------- coordinator side ----------
export class Coordinator extends Solver {
  constructor(cfg, weights, helpers) {
    const hands = makeHands(cfg.board, weights);
    const tree = makeBuilder(cfg, { split: true }).tree();
    super(tree, hands);
    this.cfg = cfg; this.weights = weights; this.helpers = helpers;
  }
  async start() {
    if (!this.tree.stubs.length) return;
    const K = this.helpers.length;
    if (!K) throw new Error('No solver threads to run this spot.');
    await Promise.all(this.helpers.map((h, k) => h.call({ cmd: 'init', cfg: this.cfg, weights: this.weights, k, K })));
  }
  async evalStub(n, T, mode, R) {
    const nT = this.H[T].n, copy = R.map((r, p) => (r ? Float64Array.from(r.subarray(0, this.H[p].n)) : null));
    const parts = await Promise.all(this.helpers.map(h => h.call({ cmd: 'eval', id: n.id, T, mode, t: this.t, R: copy })));
    const out = new Float64Array(nT), inv = 1 / (n.cards.length - 2 * this.P);
    for (const p of parts) for (let h = 0; h < nT; h++) out[h] += p[h];
    for (let h = 0; h < nT; h++) out[h] *= inv;
    return out;
  }
  // As Solver.walk, but the helpers do everything after the first street
  async awalk(n, T, R, d, mode) {
    if (n.type === 'chance' && n.stub && !n.out[T]) { const v = await this.evalStub(n, T, mode, R); const B = this.buf(d); B.out.set(v); return B.out; }
    if (n.type !== 'player' || n.out[T]) return this.walk(n, T, R, d, mode);
    const B = this.buf(d), nT = this.H[T].n, out = B.out, nA = n.actions.length;
    if (n.player === T) {
      const s = mode === 'br' ? null : Float64Array.from(this.strategy(n, mode === 'ev', B.strat).subarray(0, nA * nT));
      const acts = new Float64Array(nA * nT), cr = mode === 'cfr' ? new Float64Array(nT) : null;
      for (let a = 0; a < nA; a++) {
        if (cr) for (let h = 0; h < nT; h++) cr[h] = R[T][h] * s[a * nT + h];
        acts.set((await this.awalk(n.children[a], T, cr ? R.with(T, cr) : R, d + 1, mode)).subarray(0, nT), a * nT);
      }
      if (mode === 'br') { for (let h = 0; h < nT; h++) { let m = -Infinity; for (let a = 0; a < nA; a++) m = Math.max(m, acts[a * nT + h]); out[h] = m; } return out; }
      for (let h = 0; h < nT; h++) { let v = 0; for (let a = 0; a < nA; a++) v += s[a * nT + h] * acts[a * nT + h]; out[h] = v; }
      if (mode === 'cfr') this.update(n, T, R[T], s, acts, out);
      return out;
    }
    const o = n.player, nO = this.H[o].n, s = Float64Array.from(this.strategy(n, mode !== 'cfr', B.strat).subarray(0, nA * nO)), acc = new Float64Array(nT);
    for (let a = 0; a < nA; a++) {
      const r = new Float64Array(nO); let any = false;
      for (let h = 0; h < nO; h++) { const x = R[o][h] * s[a * nO + h]; r[h] = x; if (x) any = true; }
      if (!any) continue;
      const v = await this.awalk(n.children[a], T, R.with(o, r), d + 1, mode);
      for (let h = 0; h < nT; h++) acc[h] += v[h];
    }
    out.set(acc);
    return out;
  }
  async iterateAsync() {
    this.t++;
    for (const T of this.players) await this.awalk(this.tree.root, T, this.dealt(), 0, 'cfr');
  }
  async rootOf(T, mode) { return Float64Array.from((await this.awalk(this.tree.root, T, this.dealt(), 0, mode)).subarray(0, this.H[T].n)); }
  // One walk at a time: they share buffers.
  async rootsOf(mode) { const out = []; for (const T of this.players) out.push(await this.rootOf(T, mode)); return out; }
  async exploitabilityAsync() { return this.explFrom(await this.rootsOf('br'), this.P > 2 ? await this.rootsOf('ev') : null); }
  // Every player's results at the start of the spot (see Solver.rootTotals)
  async rootValuesAsync() { const ev = await this.rootsOf('ev'), best = await this.rootsOf('br'); return this.players.map(T => this.rootTotals(T, ev[T], best[T])); }
  async reportAsync(path, mode = 'ev') {
    const f = this.follow(this.tree.root, path, this.H.map(h => Float64Array.from(h.w)));
    const m = f.node;
    if (m.type === 'chance' && m.stub && f.rest.length) {
      const card = f.rest[0].c, i = m.cards.indexOf(card);
      if (i < 0) throw new Error('That card is not available here');
      return this.helpers[i % this.helpers.length].call({ cmd: 'report', id: m.id, card, rest: f.rest.slice(1), reach: f.reach, mode });
    }
    let actEV = null;
    if (m.type === 'player') {
      actEV = [];
      for (const c of m.children) actEV.push(Float64Array.from((await this.awalk(c, m.player, f.reach, 1, mode)).subarray(0, this.H[m.player].n)));
    }
    return this.describe(m, f.reach, actEV);
  }
}

// Exact equity of every hand on a board, for both players. share: how often the hand is dealt together with a hand of the other player
export function boardEquity(board, weights) {
  const H = makeHands(board, weights), s = new Solver({ root: null, pot: 1, stack: 0, board }, H);
  return [0, 1].map(p => {
    const me = H[p], op = H[1 - p], eq = s.equity(board, p, H.map(h => h.w)), used = Array.from(op.withCard, l => l.reduce((t, o) => t + op.w[o], 0)), all = op.w.reduce((t, x) => t + x, 0), same = new Map(Array.from(op.idx, (c, o) => [c, op.w[o]]));
    return Array.from({ length: me.n }, (_, h) => ({ combo: cardStr(me.c1[h]) + cardStr(me.c2[h]), cls: me.cls[h], eq: eq[h], share: Number.isFinite(eq[h]) ? me.w[h] * (all - used[me.c1[h]] - used[me.c2[h]] + (same.get(me.idx[h]) || 0)) : 0 }));
  });
}

// Solve settings as sent by a page. Without threads the tree would have no helpers and every value would be 0.
export function checkSettings(s) {
  if (!(s.threads >= 1 && s.memLimit > 0 && s.target > 0 && s.maxSeconds > 0 && s.maxIters >= 1)) throw new Error('Solver settings are missing or invalid.');
}

// Memory estimate without building the whole tree: one subtree per first-street chance node, times its cards
export function estimate(cfg, weights) {
  const combos = makeHands(cfg.board, weights).map(h => h.n);
  const b = makeBuilder(cfg, { split: true }), tree = b.tree();
  let bytes = treeBytes(tree.root, ...combos);
  for (const st of tree.stubs) bytes += treeBytes(b.child(st, st.cards[0]), ...combos) * st.cards.length;
  return { bytes, combos, stubs: tree.stubs.length, street: cfg.board.length - 3 };
}
