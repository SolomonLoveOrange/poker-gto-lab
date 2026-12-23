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
      for (const i of idxs) { children[i] = b.child(st.board, st.contrib, st.street - 1, st.allin, st.cards[i]); this.solver.allocate(children[i]); }
      return { idxs, node: { type: 'chance', cards: st.cards, children } };
    });
    return { bytes: this.solver.bytes };
  }
  eval({ id, T, mode, t, oppReach, myReach }) {
    this.solver.t = t;
    const kd = this.kids[id], out = new Float64Array(this.H[T].n);
    this.solver.chanceSum(kd.node, kd.idxs, T, oppReach, myReach, 0, mode, out);
    return out;
  }
  report({ id, card, rest, reach, mode }) {
    const kd = this.kids[id], i = kd.node.cards.indexOf(card);
    for (const p of [0, 1]) for (const h of this.H[p].withCard[card]) reach[p][h] = 0;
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
  async evalStub(n, T, mode, oppReach, myReach) {
    const nT = this.H[T].n, nO = this.H[1 - T].n;
    const oR = Float64Array.from(oppReach.subarray(0, nO)), mR = myReach ? Float64Array.from(myReach.subarray(0, nT)) : null;
    const parts = await Promise.all(this.helpers.map(h => h.call({ cmd: 'eval', id: n.id, T, mode, t: this.t, oppReach: oR, myReach: mR })));
    const out = new Float64Array(nT), inv = 1 / (n.cards.length - 4);
    for (const p of parts) for (let h = 0; h < nT; h++) out[h] += p[h];
    for (let h = 0; h < nT; h++) out[h] *= inv;
    return out;
  }
  async awalk(n, T, oppReach, myReach, d, mode) {
    if (n.type === 'chance' && n.stub) { const v = await this.evalStub(n, T, mode, oppReach, myReach); const B = this.buf(d); B.out.set(v); return B.out; }
    if (n.type !== 'player') return this.walk(n, T, oppReach, myReach, d, mode);
    const B = this.buf(d), nT = this.H[T].n, nO = this.H[1 - T].n, out = B.out, nA = n.actions.length;
    if (n.player === T) {
      const s = mode === 'br' ? null : Float64Array.from(this.strategy(n, mode === 'ev', B.strat).subarray(0, nA * nT));
      const acts = new Float64Array(nA * nT), cr = mode === 'cfr' ? new Float64Array(nT) : null;
      for (let a = 0; a < nA; a++) {
        if (cr) for (let h = 0; h < nT; h++) cr[h] = myReach[h] * s[a * nT + h];
        acts.set((await this.awalk(n.children[a], T, oppReach, cr, d + 1, mode)).subarray(0, nT), a * nT);
      }
      if (mode === 'br') { for (let h = 0; h < nT; h++) { let m = -Infinity; for (let a = 0; a < nA; a++) m = Math.max(m, acts[a * nT + h]); out[h] = m; } return out; }
      for (let h = 0; h < nT; h++) { let v = 0; for (let a = 0; a < nA; a++) v += s[a * nT + h] * acts[a * nT + h]; out[h] = v; }
      if (mode === 'cfr') this.update(n, T, myReach, s, acts, out);
      return out;
    }
    const s = Float64Array.from(this.strategy(n, mode !== 'cfr', B.strat).subarray(0, nA * nO)), acc = new Float64Array(nT);
    for (let a = 0; a < nA; a++) {
      const r = new Float64Array(nO); let any = false;
      for (let o = 0; o < nO; o++) { const x = oppReach[o] * s[a * nO + o]; r[o] = x; if (x) any = true; }
      if (!any) continue;
      const v = await this.awalk(n.children[a], T, r, myReach, d + 1, mode);
      for (let h = 0; h < nT; h++) acc[h] += v[h];
    }
    out.set(acc);
    return out;
  }
  async iterateAsync() {
    this.t++;
    for (let T = 0; T < 2; T++) await this.awalk(this.tree.root, T, this.H[1 - T].w, this.H[T].w, 0, 'cfr');
  }
  async exploitabilityAsync() {
    const v = [];
    for (let T = 0; T < 2; T++) v.push(Float64Array.from((await this.awalk(this.tree.root, T, this.H[1 - T].w, null, 0, 'br')).subarray(0, this.H[T].n)));
    return this.explFrom(v);
  }
  // Both players' results at the start of the spot (see Solver.rootTotals). One walk at a time: they share buffers.
  async rootValuesAsync() {
    const run = async (T, mode) => Float64Array.from((await this.awalk(this.tree.root, T, this.H[1 - T].w, null, 0, mode)).subarray(0, this.H[T].n));
    const out = [];
    for (let T = 0; T < 2; T++) { const ev = await run(T, 'ev'); out.push(this.rootTotals(T, ev, await run(T, 'br'))); }
    return out;
  }
  async reportAsync(path, mode = 'ev') {
    const f = this.follow(this.tree.root, path, [Float64Array.from(this.H[0].w), Float64Array.from(this.H[1].w)]);
    const m = f.node;
    if (m.type === 'chance' && m.stub && f.rest.length) {
      const card = f.rest[0].c, i = m.cards.indexOf(card);
      if (i < 0) throw new Error('That card is not available here');
      return this.helpers[i % this.helpers.length].call({ cmd: 'report', id: m.id, card, rest: f.rest.slice(1), reach: f.reach, mode });
    }
    let actEV = null;
    if (m.type === 'player') {
      actEV = [];
      for (const c of m.children) actEV.push(Float64Array.from((await this.awalk(c, m.player, f.reach[1 - m.player], null, 1, mode)).subarray(0, this.H[m.player].n)));
    }
    return this.describe(m, f.reach, actEV);
  }
}

// Exact equity of every hand on a board, for both players. share: how often the hand is dealt together with a hand of the other player
export function boardEquity(board, weights) {
  const H = makeHands(board, weights), s = new Solver({ root: null, pot: 1, stack: 0, board }, H);
  return [0, 1].map(p => {
    const me = H[p], op = H[1 - p], eq = s.equity(board, p, op.w), used = Array.from(op.withCard, l => l.reduce((t, o) => t + op.w[o], 0)), all = op.w.reduce((t, x) => t + x, 0), same = new Map(Array.from(op.idx, (c, o) => [c, op.w[o]]));
    return Array.from({ length: me.n }, (_, h) => ({ combo: cardStr(me.c1[h]) + cardStr(me.c2[h]), cls: me.cls[h], eq: eq[h], share: Number.isFinite(eq[h]) ? me.w[h] * (all - used[me.c1[h]] - used[me.c2[h]] + (same.get(me.idx[h]) || 0)) : 0 }));
  });
}

// Solve settings as sent by a page. Without threads the tree would have no helpers and every value would be 0.
export function checkSettings(s) {
  if (!(s.threads >= 1 && s.memLimit > 0 && s.target > 0 && s.maxSeconds > 0 && s.maxIters >= 1)) throw new Error('Solver settings are missing or invalid.');
}

// Memory estimate without building the whole tree: one subtree per first-street chance node, times its cards
export function estimate(cfg, weights) {
  const hands = makeHands(cfg.board, weights), n0 = hands[0].n, n1 = hands[1].n;
  const b = makeBuilder(cfg, { split: true }), tree = b.tree();
  let bytes = treeBytes(tree.root, n0, n1), sub = 0;
  for (const st of tree.stubs) {
    const one = b.child(st.board, st.contrib, st.street - 1, st.allin, st.cards[0]);
    sub += treeBytes(one, n0, n1) * st.cards.length;
  }
  return { bytes: bytes + sub, combos: [n0, n1], stubs: tree.stubs.length, street: cfg.board.length - 3 };
}
