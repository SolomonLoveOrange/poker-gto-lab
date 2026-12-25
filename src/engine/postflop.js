// Postflop solver for flop, turn and river spots, for two or three players.
// The game tree is betting rounds joined by chance nodes that deal the turn and river. It is solved
// with Discounted CFR, vectorised over every combo in both ranges, with exact card removal.
// The first street can be split off ("stubs") so later streets are solved by helper threads in
// parallel (see solver/coordinator.js). Works the same in a Web Worker or in Node.
import { evalHand, COMBOS, cardStr, CLASS_OF_COMBO } from './poker.js';
import { threeMass, threeShow } from './threeway.js';

const fmt = x => (Math.round(x * 100) / 100).toString();
export const boardKey = b => [...b].sort((x, y) => x - y).reduce((k, c) => k * 52 + c, 0);

// ---------------- tree builder ----------------
// cfg: { board:[card ints], pot, stack, oopBets, ipBets, raises (% pot), maxRaises, addAllIn, allInAt }
// For three players: bets = one list for each, in the order they act, instead of oopBets and ipBets. Everyone has the same stack.
// start: { player, c, bets, to, left, out } = begin in the middle of the first street, at a decision of `player`. c: what everyone has put
// in on this street, bets: how many bets and raises there were, to: the one size this player may bet or raise to here, in chips on this
// street. left: who still has to act, this player first. out: who has folded. All decisions after it have the usual sizes.
// oopBets / ipBets / raises: one list for every street ([33, 75]), or one list per street ([[33], [75], [75]] = flop, turn, river)
const betsOn = (list, street) => (Array.isArray(list[0]) ? list[street] || [] : list);
// Sizes as text: "33, 75" for every street, or "33 / 75 / 75, 150" for flop / turn / river
export function parseSizes(text) {
  const one = s => s.split(/[,\s]+/).filter(Boolean).map(Number).filter(x => x > 0 && x <= 1000), parts = String(text ?? '').split('/');
  if (parts.length !== 1 && parts.length !== 3) throw new Error('Write sizes as one list, or as three lists for flop / turn / river.');
  return parts.length === 1 ? one(parts[0]) : parts.map(one);
}
// split: false = the whole tree, true = the first street with stubs, 'all' = stubs after every street (for the graphics card)
// Nodes: { type: 'player', player, contrib, bets, left, out, ... }, 'chance', 'show' and 'fold' (winner: the only one left. out: who folded before the last fold).
export function makeBuilder(cfg, { split = false } = {}) {
  const P0 = cfg.pot, S = cfg.stack, thr = cfg.allInAt ?? 0.67, lists = cfg.bets || [cfg.oopBets, cfg.ipBets], all = lists.map((_, p) => p), none = all.map(() => false);
  const firstStreet = cfg.board.length - 3;
  const stubs = [];
  const stats = { player: 0, chance: 0, terminal: 0 };
  function round(board, c, street, out = none) {
    if (Math.max(...c) >= S - 1e-9 || S <= 0) return endRound(board, c, street, out);
    return node(all.filter(p => !out[p]), c, 0, out, board, street);
  }
  // left: the players who still have to act, in order
  function node(left, c, bets, out, board, street, own) {
    const me = left[0], rest = left.slice(1), top = Math.max(...c), facing = top - c[me], pot = P0 + c.reduce((a, b) => a + b, 0);
    const n = { type: 'player', player: me, contrib: c.slice(), bets, left, out, board, street, actions: [], children: [] };
    stats.player++;
    const add = (label, kind, amt, child) => { n.actions.push({ label, kind, amt }); n.children.push(child); };
    const next = (c, out) => (rest.length ? node(rest, c, bets, out, board, street) : endRound(board, c, street, out));
    const raise = to => { const nc = c.slice(); nc[me] = to; return node([...all.slice(me + 1), ...all.slice(0, me)].filter(p => !out[p]), nc, bets + 1, out, board, street); }; // everyone else has to answer it
    const typed = verb => { const to = Math.min(own, S), allin = to >= S - 1e-9; add(allin ? `All-in ${fmt(to - c[me])}` : `${verb} ${fmt(to)}`, allin ? 'allin' : facing ? 'raise' : 'bet', to - c[me], raise(to)); };
    if (facing === 0) {
      add('Check', 'check', 0, next(c, out));
      if (own) { typed('Bet'); return n; }
      const seen = new Set();
      for (const pct of betsOn(lists[me], street)) {
        let amt = Math.round(pot * pct) / 100;
        if (amt <= 0) continue;
        const allin = amt >= (S - c[me]) * thr;
        if (allin) amt = S - c[me];
        const key = amt.toFixed(2);
        if (seen.has(key)) continue; seen.add(key);
        add(allin ? `All-in ${fmt(amt)}` : `Bet ${fmt(amt)}`, allin ? 'allin' : 'bet', amt, raise(c[me] + amt));
      }
      if (cfg.addAllIn && S - c[me] > 0 && !seen.has((S - c[me]).toFixed(2))) add(`All-in ${fmt(S - c[me])}`, 'allin', S - c[me], raise(S));
    } else {
      stats.terminal++;
      const gone = out.with(me, true), alive = all.filter(p => !gone[p]);
      add('Fold', 'fold', 0, alive.length === 1 ? { type: 'fold', contrib: c.slice(), out, winner: alive[0] } : next(c, gone));
      add(`Call ${fmt(facing)}`, 'call', facing, next(c.with(me, top), out));
      if (own) typed('Raise to');
      else if (bets - 1 < cfg.maxRaises && top < S) {
        const seen = new Set(), potAfter = pot + facing;
        for (const pct of betsOn(cfg.raises, street)) {
          let to = top + Math.round(potAfter * pct) / 100;
          const allin = to >= S * thr || to >= S;
          if (allin) to = S;
          const key = to.toFixed(2);
          if (seen.has(key)) continue; seen.add(key);
          add(allin ? `All-in ${fmt(to - c[me])}` : `Raise to ${fmt(to)}`, allin ? 'allin' : 'raise', to - c[me], raise(to));
        }
      }
    }
    return n;
  }
  function endRound(board, c, street, out) {
    if (street === 2) { stats.terminal++; return { type: 'show', contrib: c.slice(), out, board, key: boardKey(board) }; }
    const allin = Math.max(...c) >= S - 1e-9;
    const cards = []; for (let card = 0; card < 52; card++) if (!board.includes(card)) cards.push(card);
    stats.chance++;
    if (split === 'all' || (split && street === firstStreet)) {
      const stub = { type: 'chance', stub: true, id: stubs.length, contrib: c.slice(), out, board, street: street + 1, allin, cards };
      stubs.push(stub);
      return stub;
    }
    return { type: 'chance', contrib: c.slice(), out, board, street: street + 1, cards, children: cards.map(card => child({ board, contrib: c, street: street + 1, allin, out }, card)) };
  }
  // What follows a stub once this card is dealt
  function child({ board, contrib: c, street, allin, out }, card) {
    const b2 = [...board, card];
    return allin ? endRound(b2, c, street, out) : round(b2, c, street, out);
  }
  const root = () => {
    const b = cfg.board.slice(), s = cfg.start; if (!s) return round(b, all.map(() => 0), firstStreet);
    const left = s.left || (Math.max(...s.c) > s.c[s.player] ? [s.player] : all.slice(s.player));
    return node(left, s.c, s.bets, s.out || none, b, firstStreet, s.to);
  };
  return { root, round, endRound, child, stubs, stats, firstStreet, P0, S,
    tree: () => ({ root: root(), pot: P0, stack: S, board: cfg.board.slice(), stubs, stats }) };
}
export function buildTree(cfg) { return makeBuilder(cfg).tree(); }

// ---------------- ranges on a board ----------------
export function makeHands(board, weights) {
  return weights.map(w => {
    const idx = [];
    for (let i = 0; i < 1326; i++) { const [a, b] = COMBOS[i]; if (w[i] > 0 && !board.includes(a) && !board.includes(b)) idx.push(i); }
    const n = idx.length, h = { n, idx: Int32Array.from(idx), w: new Float64Array(n), c1: new Int8Array(n), c2: new Int8Array(n), cls: new Int16Array(n) };
    idx.forEach((ci, k) => { const [a, b] = COMBOS[ci]; h.w[k] = w[ci]; h.c1[k] = a; h.c2[k] = b; h.cls[k] = CLASS_OF_COMBO[ci]; });
    const lists = Array.from({ length: 52 }, () => []);
    for (let k = 0; k < n; k++) { lists[h.c1[k]].push(k); lists[h.c2[k]].push(k); }
    h.withCard = lists.map(l => Int32Array.from(l));
    return h;
  });
}

// Strategy-table bytes (regrets + averages, Float32) of a (sub)tree. sizes: the number of hands of every player
export function treeBytes(node, ...sizes) {
  let bytes = 0;
  (function walk(n) {
    if (!n) return;
    if (n.type === 'player') { bytes += n.actions.length * sizes[n.player] * 8; n.children.forEach(walk); }
    else if (n.type === 'chance' && n.children) n.children.forEach(walk);
  })(node);
  return bytes;
}

// ---------------- solver ----------------
// Floats per storage block: 16 MB, so many threads don't each waste a big half-empty block. Slightly less, because Chrome
// rounds a block up to whole steps of 2 MB with its own data included, and all blocks of a tab must fit in 16 GB.
const POOL = (1 << 22) - (1 << 14);
// R: the reach of every player, how much of each hand gets to a node. T: the player whose values are worked out.
export class Solver {
  constructor(tree, hands) {
    this.tree = tree; this.H = hands; this.P = hands.length; this.players = hands.map((_, p) => p); this.t = 0;
    const pos = hands.map(h => { const at = new Int32Array(1326).fill(-1); h.idx.forEach((ci, k) => { at[ci] = k; }); return at; });
    this.same = hands.map(h => pos.map(at => Int32Array.from(h.idx, ci => at[ci]))); // same[p][q][h]: the hand of player q with the same two cards, or -1
    this.nMax = Math.max(...hands.map(h => h.n), 1);
    this.sd = new Map(); this.scratch = []; this.maxA = 1; this.bytes = 0;
    this.cs = new Float64Array(52); this.cl = new Float64Array(52);
    this.blocks = []; this.blockUsed = POOL;
    if (tree.root) this.allocate(tree.root);
  }
  take(len) {
    if (this.blockUsed + len > POOL) { this.blocks.push(new Float32Array(Math.max(POOL, len))); this.blockUsed = 0; }
    const b = this.blocks[this.blocks.length - 1], v = b.subarray(this.blockUsed, this.blockUsed + len);
    this.blockUsed += len; this.bytes += len * 4;
    return v;
  }
  allocate(root) {
    const stack = [root];
    while (stack.length) {
      const n = stack.pop();
      if (n.type === 'player') {
        const len = n.actions.length * this.H[n.player].n;
        n.regret = this.take(len); n.ssum = this.take(len);
        if (n.actions.length > this.maxA) { this.maxA = n.actions.length; this.scratch = []; }
        for (const c of n.children) stack.push(c);
      } else if (n.type === 'chance' && n.children) for (const c of n.children) stack.push(c);
    }
  }
  buf(d) {
    let b = this.scratch[d];
    if (!b) {
      const n = this.nMax;
      b = this.scratch[d] = { out: new Float64Array(n), acts: new Float64Array(this.maxA * n), strat: new Float64Array(this.maxA * n), rA: new Float64Array(n) };
    }
    return b;
  }
  showdownData(board, key) {
    let s = this.sd.get(key);
    if (!s) {
      s = this.H.map(h => {
        const str = new Int32Array(h.n);
        for (let k = 0; k < h.n; k++) str[k] = board.includes(h.c1[k]) || board.includes(h.c2[k]) ? -1 : evalHand([h.c1[k], h.c2[k], ...board]);
        const asc = Int32Array.from([...Array(h.n).keys()].sort((x, y) => str[x] - str[y]));
        return { str, asc };
      });
      this.sd.set(key, s);
    }
    return s;
  }
  strategy(n, avg, out) {
    const nH = this.H[n.player].n, nA = n.actions.length, src = avg ? n.ssum : n.regret;
    for (let h = 0; h < nH; h++) {
      let tot = 0;
      for (let a = 0; a < nA; a++) { const r = src[a * nH + h]; if (r > 0) tot += r; }
      for (let a = 0; a < nA; a++) { const r = src[a * nH + h]; out[a * nH + h] = tot > 0 ? (r > 0 ? r / tot : 0) : 1 / nA; }
    }
    return out;
  }
  // How much of the other players' hands can be there when T holds each hand
  mass(T, R, out) {
    if (this.P > 2) return threeMass(this, T, R, out);
    const me = this.H[T], op = this.H[1 - T], oppReach = R[1 - T], sm = this.same[T][1 - T], cs = this.cs;
    cs.fill(0); let total = 0;
    for (let o = 0; o < op.n; o++) { const r = oppReach[o]; if (r) { total += r; cs[op.c1[o]] += r; cs[op.c2[o]] += r; } }
    for (let h = 0; h < me.n; h++) out[h] = total - cs[me.c1[h]] - cs[me.c2[h]] + (sm[h] >= 0 ? oppReach[sm[h]] : 0);
    return out;
  }
  // The values where the betting ends, or where T has folded
  terminal(n, T, R, out) {
    if (n.type === 'fold' || n.out?.[T]) {
      const amt = n.type === 'fold' && n.winner === T ? this.tree.pot + this.players.reduce((s, p) => (p === T ? s : s + n.contrib[p]), 0) : -n.contrib[T];
      this.mass(T, R, out); for (let h = 0; h < this.H[T].n; h++) out[h] *= amt;
      return out;
    }
    if (this.P > 2) return threeShow(this, n, T, R, out);
    const me = this.H[T], op = this.H[1 - T], oppReach = R[1 - T], P0 = this.tree.pot, sm = this.same[T][1 - T], cs = this.cs;
    cs.fill(0);
    let total = 0;
    for (let o = 0; o < op.n; o++) { const r = oppReach[o]; if (r) { total += r; cs[op.c1[o]] += r; cs[op.c2[o]] += r; } }
    const sd = this.showdownData(n.board, n.key), ms = sd[T], os = sd[1 - T];
    const c = n.contrib[0], win = P0 + c, lose = -c, tie = P0 / 2, cl = this.cl;
    const b = this.sdBuf ??= { below: new Float64Array(this.nMax), above: new Float64Array(this.nMax) };
    cl.fill(0);
    let j = 0, sum = 0;
    for (let k = 0; k < me.n; k++) {
      const h = ms.asc[k], s = ms.str[h];
      while (j < op.n && os.str[os.asc[j]] < s) { const o = os.asc[j], r = oppReach[o]; if (r) { sum += r; cl[op.c1[o]] += r; cl[op.c2[o]] += r; } j++; }
      b.below[h] = sum - cl[me.c1[h]] - cl[me.c2[h]];
    }
    cl.fill(0); j = op.n - 1; sum = 0;
    for (let k = me.n - 1; k >= 0; k--) {
      const h = ms.asc[k], s = ms.str[h];
      while (j >= 0 && os.str[os.asc[j]] > s) { const o = os.asc[j], r = oppReach[o]; if (r) { sum += r; cl[op.c1[o]] += r; cl[op.c2[o]] += r; } j--; }
      b.above[h] = sum - cl[me.c1[h]] - cl[me.c2[h]];
    }
    for (let h = 0; h < me.n; h++) {
      const cp = total - cs[me.c1[h]] - cs[me.c2[h]] + (sm[h] >= 0 ? oppReach[sm[h]] : 0);
      out[h] = b.below[h] * win + b.above[h] * lose + (cp - b.below[h] - b.above[h]) * tie;
    }
    return out;
  }
  // DCFR update of one node of T once its action values are known
  update(n, T, myReach, s, acts, out) {
    const nT = this.H[T].n, nA = n.actions.length, t = this.t;
    const pos = Math.pow(t, 1.5) / (Math.pow(t, 1.5) + 1), neg = 0.5, g = Math.pow(t / (t + 1), 2);
    const R = n.regret, SS = n.ssum;
    for (let a = 0; a < nA; a++) for (let h = 0; h < nT; h++) {
      const i = a * nT + h;
      let r = R[i]; r = r > 0 ? r * pos : r * neg;
      R[i] = r + acts[i] - out[h];
      SS[i] = SS[i] * g + myReach[h] * s[i];
    }
  }
  // The same reach without the hands that hold this card
  without(R, card) {
    return R.map((r, p) => { if (!r) return null; const x = Float64Array.from(r.subarray(0, this.H[p].n)); for (const h of this.H[p].withCard[card]) x[h] = 0; return x; });
  }
  // Sum of child values over some dealt cards (blocked hands excluded); caller divides
  chanceSum(n, idxs, T, R, d, mode, out) {
    const me = this.H[T], nT = me.n;
    out.fill(0, 0, nT);
    for (const i of idxs) {
      const card = n.cards[i], v = this.walk(n.children[i], T, this.without(R, card), d + 1, mode);
      for (const h of me.withCard[card]) v[h] = 0;
      for (let h = 0; h < nT; h++) out[h] += v[h];
    }
    return out;
  }
  // mode: 'cfr' (update T's tables), 'ev' (average strategies) or 'br' (T best-responds). R[T] is only needed for 'cfr'.
  walk(n, T, R, d, mode) {
    const B = this.buf(d), nT = this.H[T].n, out = B.out;
    if (n.type === 'fold' || n.type === 'show' || n.out?.[T]) return this.terminal(n, T, R, out);
    if (n.type === 'chance') {
      const all = n._all ??= n.cards.map((_, i) => i);
      this.chanceSum(n, all, T, R, d, mode, out);
      const inv = 1 / (n.cards.length - 2 * this.P);
      for (let h = 0; h < nT; h++) out[h] *= inv;
      return out;
    }
    const nA = n.actions.length;
    if (n.player === T) {
      const s = mode === 'br' ? null : this.strategy(n, mode === 'ev', B.strat), acts = B.acts, mine = R[T];
      for (let a = 0; a < nA; a++) {
        let to = R;
        if (mode === 'cfr') { const cr = B.rA; for (let h = 0; h < nT; h++) cr[h] = mine[h] * s[a * nT + h]; to = R.with(T, cr); }
        acts.set(this.walk(n.children[a], T, to, d + 1, mode).subarray(0, nT), a * nT);
      }
      if (mode === 'br') { for (let h = 0; h < nT; h++) { let m = -Infinity; for (let a = 0; a < nA; a++) m = Math.max(m, acts[a * nT + h]); out[h] = m; } return out; }
      for (let h = 0; h < nT; h++) { let v = 0; for (let a = 0; a < nA; a++) v += s[a * nT + h] * acts[a * nT + h]; out[h] = v; }
      if (mode === 'cfr') this.update(n, T, mine, s, acts, out);
      return out;
    }
    const s = this.strategy(n, mode !== 'cfr', B.strat), acc = B.acts, o = n.player, nO = this.H[o].n, from = R[o];
    acc.fill(0, 0, nT);
    for (let a = 0; a < nA; a++) {
      const r = B.rA; let any = false;
      for (let h = 0; h < nO; h++) { const x = from[h] * s[a * nO + h]; r[h] = x; if (x) any = true; }
      if (!any) continue;
      const v = this.walk(n.children[a], T, R.with(o, r), d + 1, mode);
      for (let h = 0; h < nT; h++) acc[h] += v[h];
    }
    out.set(acc.subarray(0, nT));
    return out;
  }
  dealt() { return this.H.map(h => h.w); }
  // What T's hands win at the start of the spot, for every hand
  rootOnce(T, mode) { return Float64Array.from(this.walk(this.tree.root, T, this.dealt(), 0, mode).subarray(0, this.H[T].n)); }
  iterate(k = 1) {
    for (let i = 0; i < k; i++) { this.t++; for (const T of this.players) this.walk(this.tree.root, T, this.dealt(), 0, 'cfr'); }
  }
  // A player's average over all hands
  average(T, vals) {
    const w = this.H[T].w, m = this.mass(T, this.dealt(), new Float64Array(this.H[T].n)); let s = 0, z = 0;
    for (let h = 0; h < w.length; h++) { s += w[h] * vals[h]; z += w[h] * m[h]; }
    return s / z;
  }
  // How far the strategies are from perfect, in % of the pot: what a player could still win by playing perfectly against the others, on
  // average over the players. best, now: what every hand wins at the start, for each player. Two players don't need `now`: together they
  // win the pot.
  explFrom(best, now) {
    const sum = list => list.reduce((s, v, T) => s + this.average(T, v), 0);
    return Math.max(0, (sum(best) - (now ? sum(now) : this.tree.pot)) / this.P) / this.tree.pot * 100;
  }
  exploitability() { const all = mode => this.players.map(T => this.rootOnce(T, mode)); return this.explFrom(all('br'), this.P > 2 ? all('ev') : null); }
  // ----- results at the start of the spot, for every player -----
  // One entry per hand of player T: weight in range, mass (how much of the others' ranges it can face), equity,
  // ev (average strategies) and best (a perfect counter-strategy), in chips per hand. Hands that
  // can't face any opponent hand have mass 0 and NaN results.
  rootTotals(T, evVals, brVals) {
    const me = this.H[T], mass = this.mass(T, this.dealt(), new Float64Array(me.n));
    const per = v => Float64Array.from(mass, (m, h) => (m > 1e-12 ? v[h] / m : NaN));
    return { combo: me.idx, cls: me.cls, weight: me.w, mass, ev: per(evVals), best: per(brVals), equity: this.equity(this.tree.board, T, this.dealt()) };
  }
  rootValues() { return this.players.map(T => this.rootTotals(T, this.rootOnce(T, 'ev'), this.rootOnce(T, 'br'))); }
  // ----- reports -----
  // Follow path steps ({a} action / {c} card) from node n; reach vectors are changed in place.
  // Stops at a stub chance node and returns the rest of the path.
  follow(n, path, reach) {
    for (let i = 0; i < path.length; i++) {
      const step = path[i];
      if (n.type === 'chance') {
        if (n.stub) return { node: n, reach, rest: path.slice(i) };
        const k = n.cards.indexOf(step.c); if (k < 0) throw new Error('That card is not available here');
        for (const p of this.players) for (const h of this.H[p].withCard[step.c]) reach[p][h] = 0;
        n = n.children[k];
      } else if (n.type === 'player') {
        const nH = this.H[n.player].n, s = this.strategy(n, true, new Float64Array(n.actions.length * nH)), r = reach[n.player];
        for (let h = 0; h < nH; h++) r[h] *= s[step.a * nH + h];
        n = n.children[step.a];
      } else break;
    }
    return { node: n, reach, rest: [] };
  }
  // Plain-data description of a node: every range (combos left in each hand class) and, for a decision, the strategy,
  // per-action EVs and equity of every hand. When no more betting is possible: how much of the pot each player wins.
  // Before the river is over: also the weight left of each of the 1326 combos, so that it can be solved again from here with other bet sizes.
  describe(n, reach, actEV) {
    const ranges = reach.map((r, p) => { const w = new Array(169).fill(0); this.H[p].cls.forEach((c, h) => { w[c] += r[h]; }); return w; });
    const out = n.out || this.players.map(() => false), base = { type: n.type, board: n.board || this.tree.board, contrib: n.contrib, out, pot: this.tree.pot + n.contrib.reduce((a, b) => a + b, 0), ranges }, weights = () => reach.map((r, p) => { const w = new Float64Array(1326); this.H[p].idx.forEach((ci, h) => { w[ci] = r[h]; }); return w; });
    if (n.type === 'chance') {
      const allin = Math.max(...n.contrib) >= this.tree.stack - 1e-9, combos = weights();
      return { ...base, cards: n.cards, street: n.street, allin, combos, ...(allin && { share: this.shares(n.board, reach, out) }) };
    }
    if (n.type === 'show') return { ...base, share: this.shares(n.board, reach, out) };
    if (n.type !== 'player') return base;
    const pl = n.player, me = this.H[pl], nA = n.actions.length;
    const strat = this.strategy(n, true, new Float64Array(nA * me.n));
    const compat = this.mass(pl, reach, new Float64Array(me.n));
    const eq = this.equity(n.board, pl, reach, out);
    const hands = [];
    for (let h = 0; h < me.n; h++) {
      if (n.board.includes(me.c1[h]) || n.board.includes(me.c2[h])) continue;
      const cp = compat[h];
      const s = Array.from({ length: nA }, (_, a) => strat[a * me.n + h]);
      const ev = Array.from({ length: nA }, (_, a) => (cp > 0 ? actEV[a][h] / cp : NaN));
      hands.push({ combo: cardStr(me.c1[h]) + cardStr(me.c2[h]), cls: me.cls[h], weight: reach[pl][h], strat: s, actEV: ev,
        ev: s.reduce((x, p, a) => x + p * (Number.isFinite(ev[a]) ? ev[a] : 0), 0), equity: eq[h] });
    }
    return { ...base, player: pl, bets: n.bets, left: n.left, stack: this.tree.stack, combos: weights(), hands, actions: n.actions.map((a, i) => ({ ...a, ends: n.children[i].type === 'fold' || n.children[i].type === 'show' })) };
  }
  // report for a whole tree held here (no stubs below the node). mode: how the player whose turn it is goes on after each action:
  // 'ev' = by the average strategy, 'br' = as well as possible. Only 'br' is fair to an action the solver never takes: the average
  // strategy has hardly learned what to do after it.
  reportFrom(n, path, reach, mode = 'ev') {
    const f = this.follow(n, path, reach);
    const m = f.node;
    const actEV = m.type === 'player' ? m.children.map(c => Float64Array.from(this.walk(c, m.player, f.reach, 1, mode).subarray(0, this.H[m.player].n))) : null;
    return this.describe(m, f.reach, actEV);
  }
  report(path, mode) { return this.reportFrom(this.tree.root, path, this.H.map(h => Float64Array.from(h.w)), mode); }
  // The part of the pot each range wins when the rest of the board is dealt without betting. out: who has folded
  shares(board, reach, out) {
    const won = this.players.map(p => {
      if (out?.[p]) return 0;
      const mass = this.mass(p, reach, new Float64Array(this.H[p].n)), eq = this.equity(board, p, reach, out); let all = 0, win = 0;
      for (let h = 0; h < this.H[p].n; h++) { const m = reach[p][h] * mass[h]; if (m > 0 && Number.isFinite(eq[h])) { all += m; win += m * eq[h]; } }
      return all > 0 ? win / all : 0;
    }), sum = won.reduce((a, b) => a + b, 0);
    return sum > 0 ? won.map(x => x / sum) : null;
  }
  // showdown equity of pl's hands against the others still in, over all remaining runouts
  equity(board, pl, reach, out) {
    const me = this.H[pl], res = new Float64Array(me.n), norm = new Float64Array(me.n);
    const rest = []; for (let c = 0; c < 52; c++) if (!board.includes(c)) rest.push(c);
    const boards = [];
    if (board.length === 5) boards.push(board);
    else if (board.length === 4) for (const c of rest) boards.push([...board, c]);
    else for (let i = 0; i < rest.length; i++) for (let j = i + 1; j < rest.length; j++) boards.push([...board, rest[i], rest[j]]);
    const P = this.tree.pot, v = new Float64Array(me.n), cmp = new Float64Array(me.n), r = reach.map((x, p) => new Float64Array(this.H[p].n));
    for (const b of boards) {
      const extra = b.slice(board.length);
      for (const p of this.players) if (p !== pl) { r[p].set(reach[p].subarray(0, this.H[p].n)); for (const c of extra) for (const o of this.H[p].withCard[c]) r[p][o] = 0; }
      this.terminal({ type: 'show', contrib: this.players.map(() => 0), out, board: b, key: boardKey(b) }, pl, r, v);
      this.mass(pl, r, cmp);
      for (let h = 0; h < me.n; h++) {
        if (extra.includes(me.c1[h]) || extra.includes(me.c2[h])) continue;
        res[h] += v[h] / P; norm[h] += cmp[h];
      }
    }
    for (let h = 0; h < me.n; h++) res[h] = norm[h] > 0 ? res[h] / norm[h] : NaN;
    return res;
  }
}
