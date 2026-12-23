// Solves the six-handed preflop table (src/engine/table.js) with Discounted CFR. Used by build_table.mjs and the tests.
// Every player is updated in one pass over the tree. Two approximations: folded players' cards are ignored, and
// postflop play is not solved. A flop's value is equity plus a bonus for position:
//   - two players, single-raised or 3-bet pot: bonuses per hand measured by calibration (engine/calibrate.js), if given;
//   - two players otherwise: share = e + edge * e * (1 - e) for the player in position, as on the big blind page;
//   - three players: equity against both opponents at once, plus the same fixed edge for the last player to act.
// Three-player equities come from dealt hands (build_table.mjs), four or more from the equities against each opponent.
import { CLASS_SIZE as SIZE } from '../src/engine/poker.js';
import { tables } from '../src/engine/pushfold.js';
import { buildTable, POST } from '../src/engine/table.js';

const N = 169, KIND = { 1: 'srp', 2: '3bet' }, vec = n => new Float64Array(n);
const TREMBLE = 0.002, SOFT = 0.5;  // everyone sometimes takes the "wrong" action, mostly with hands that lose little (SOFT, in bb), so rare lines get sensible answers too

export class TableSolver {
  // three: equity of i against j and k at [(j*N + k)*N + i] (-1 if impossible). lock(node): fixed strategy or null, for tests.
  constructor({ edge = 0.4, measured = {}, three = null, lock = null, first = 0 } = {}) {
    const { EQ, PAIRS } = tables(), t = this.t = buildTable({ first }), V = t.versions;
    Object.assign(this, { edge, measured, three, lock, it: 0 });
    // [j*N+i], for a player who holds i: the chance of facing j, the same x equity, and x e(1-e)
    this.M0 = vec(N * N); this.M1 = vec(N * N); this.M2 = vec(N * N); this.J = vec(N * N);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const p = PAIRS[i * N + j] / (SIZE[i] * 1225), e = EQ[i * N + j], k = j * N + i;
      this.M0[k] = p; this.M1[k] = p * e; this.M2[k] = p * e * (1 - e); this.J[k] = PAIRS[i * N + j] / (SIZE[i] * SIZE[j]);
    }
    // Per version: the range r, and against it, for each hand: A = chance that the opponent is there, B = A x equity, C, and D = their bonus
    this.r = Array.from({ length: V }, () => vec(N)); this.A = Array.from({ length: V }, () => null); this.B = []; this.C = []; this.D = [];
    this.gone = vec(V).fill(-1);                                       // versions that folded: how often that happened
    for (let p = 0; p < 6; p++) { this.r[p].fill(1); this.A[p] = vec(N).fill(1); if (p < first) this.gone[p] = 1; }
    for (const n of t.nodes) {
      const k = n.actions.length; n.regret = vec(k * N); n.sum = vec(k * N); n.now = vec(k * N); n.anyway = vec(k * N).fill(1 / k); n.mass = vec(N);
      n.v = n.folded.map(f => (f ? null : vec(N)));
      n.vers.forEach((v, a) => { if (n.actions[a].kind === 'fold') this.gone[v] = 0; else this.A[v] = vec(N); });
    }
    for (const e of t.ends) {
      e.v = [0, 1, 2, 3, 4, 5].map(p => (e.alive.includes(p) ? vec(N) : null)); if (e.type === 'win') continue;
      const heads = e.type === 'flop' && e.alive.length === 2, m = heads && measured[KIND[e.level]];
      for (const p of e.alive) {
        const v = e.ver[p], late = POST[p] > POST[e.alive.find(q => q !== p)]; this.B[v] ??= vec(N);
        if (m) { const id = KIND[e.level] + (late ? 'x' : 'y'); (this.D[v] ??= {})[id] ??= { b: late ? m.x : m.y, out: vec(N) }; } else if (heads) this.C[v] ??= vec(N);
      }
      if (e.alive.length > 2) e.eq = null;
    }
  }
  strategy(n, avg) {
    const L = this.lock?.(n), out = n.now, k = n.actions.length; if (L) { out.set(L); return out; }
    for (let h = 0; h < N; h++) {
      let src = avg ? n.sum : n.regret, tot = 0; for (let a = 0; a < k; a++) if (src[a * N + h] > 0) tot += src[a * N + h];
      if (avg && !(tot > 0)) { src = n.regret; for (let a = 0; a < k; a++) if (src[a * N + h] > 0) tot += src[a * N + h]; } // a hand that never gets here: what it would do now
      for (let a = 0; a < k; a++) { const x = src[a * N + h]; out[a * N + h] = tot > 0 ? (x > 0 ? x / tot : 0) : 1 / k; }
    }
    return out;
  }
  // Everyone's range at every point, from the top down
  forward(avg, tremble) {
    const { M0, M1, M2 } = this;
    for (const n of this.t.nodes) {
      const s = this.strategy(n, avg), R = this.r[n.ver[n.player]], eps = this.lock ? 0 : tremble;
      for (let a = 0; a < n.vers.length; a++) {
        const v = n.vers[a], r = this.r[v]; let top = 0;
        for (let h = 0; h < N; h++) { r[h] = R[h] * ((1 - eps) * s[a * N + h] + eps * n.anyway[a * N + h]); if (r[h] > top) top = r[h]; }
        if (this.gone[v] >= 0) { let x = 0; for (let h = 0; h < N; h++) x += r[h] * SIZE[h]; this.gone[v] = x / 1326; continue; }
        const A = this.A[v].fill(0), B = this.B[v]?.fill(0), C = this.C[v]?.fill(0), D = this.D[v] && Object.values(this.D[v]); D?.forEach(d => d.out.fill(0));
        for (let j = 0; j < N; j++) {
          const w = r[j], o = j * N; if (!(w > top * 1e-4)) continue;
          for (let i = 0; i < N; i++) A[i] += w * M0[o + i];
          if (B) for (let i = 0; i < N; i++) B[i] += w * M1[o + i];
          if (C) for (let i = 0; i < N; i++) C[i] += w * M2[o + i];
          if (D) for (const d of D) { const x = w * d.b[j], y = d.out; for (let i = 0; i < N; i++) y[i] += x * M0[o + i]; }
        }
      }
    }
  }
  // Equity of every hand against two ranges at once, for pots with three players. Slow, so it runs now and then, and
  // only for pots that come up more than once in 100 million hands. The others keep the estimate used for four players.
  threeWay() {
    if (!this.three) return;
    const T = this.three, { M0, J } = this, slim = r => { const top = r.reduce((a, b) => Math.max(a, b), 0); return [...r.keys()].filter(h => r[h] > top * 0.02); };
    const often = this.r.map(r => r.reduce((s, x, i) => s + x * SIZE[i], 0) / 1326);
    for (const e of this.t.ends) {
      if (e.type === 'win' || e.alive.length !== 3) continue;
      if (e.ver.reduce((x, v) => x * often[v], 1) < 1e-8) { e.eq = null; continue; }
      const list = e.alive.map(p => slim(this.r[e.ver[p]])); e.eq = {};
      e.alive.forEach((p, me) => {
        const [x, y] = [0, 1, 2].filter(q => q !== me), rx = this.r[e.ver[e.alive[x]]], ry = this.r[e.ver[e.alive[y]]], num = vec(N), den = vec(N);
        for (const j of list[x]) for (const k of list[y]) {
          const w = rx[j] * ry[k] * J[j * N + k], o = (j * N + k) * N, oj = j * N, ok = k * N; if (!w) continue;
          for (let i = 0; i < N; i++) { const q = T[o + i]; if (q >= 0) { const u = w * M0[oj + i] * M0[ok + i]; num[i] += u * q; den[i] += u; } }
        }
        e.eq[p] = num.map((v, i) => (den[i] > 0 ? v / den[i] : 0));
      });
    }
  }
  // Values at the end of the betting, for everyone still in, in bb x the chance that the others get there
  end(e) {
    let f = 1; for (let p = 0; p < 6; p++) if (!e.alive.includes(p)) f *= this.gone[e.ver[p]];
    if (e.type === 'win') { e.v[e.alive[0]].fill((e.pot - e.c[e.alive[0]]) * f); return; }
    if (e.alive.length === 2) {
      for (const p of e.alive) {
        const q = e.alive[0] === p ? e.alive[1] : e.alive[0], v = e.ver[q], A = this.A[v], B = this.B[v], out = e.v[p], paid = e.c[p], late = POST[p] > POST[q], m = e.type === 'flop' && this.measured[KIND[e.level]];
        if (e.type === 'allin') for (let i = 0; i < N; i++) out[i] = f * (e.pot * B[i] - paid * A[i]);
        else if (m) { const mine = late ? m.x : m.y, D = this.D[v][KIND[e.level] + (late ? 'y' : 'x')].out; for (let i = 0; i < N; i++) out[i] = f * (e.pot * Math.max(0, B[i] + mine[i] * A[i] - D[i]) - paid * A[i]); } // never below 0: a player can check and fold
        else { const C = this.C[v], g = late ? this.edge : -this.edge; for (let i = 0; i < N; i++) out[i] = f * (e.pot * (B[i] + g * C[i]) - paid * A[i]); }
      }
      return;
    }
    // three or more: each hand's equity against all opponents, scaled so that the players' average shares add up to 1
    const eq = {}, mass = {}, mean = {}; let tot = 0;
    for (const p of e.alive) {
      const w = mass[p] = vec(N).fill(1), x = eq[p] = e.eq?.[p] ?? vec(N).fill(1);
      for (const q of e.alive) if (q !== p) { const A = this.A[e.ver[q]], B = this.B[e.ver[q]]; for (let i = 0; i < N; i++) { w[i] *= A[i]; if (!e.eq) x[i] *= A[i] > 0 ? B[i] / A[i] : 0; } } // four or more: product of the equities against each one
      const r = this.r[e.ver[p]]; let a = 0, b = 0; for (let i = 0; i < N; i++) { const k = r[i] * SIZE[i] * w[i]; a += k * x[i]; b += k; }
      tot += mean[p] = b > 0 ? a / b : 1 / e.alive.length;
    }
    const c = tot > 0 ? 1 / tot : 1, last = e.alive.reduce((a, b) => (POST[b] > POST[a] ? b : a)), g = e.type === 'flop' ? this.edge : 0;
    let up = 0, b = 0; { const r = this.r[e.ver[last]]; for (let i = 0; i < N; i++) { const k = r[i] * SIZE[i] * mass[last][i], s = Math.min(1, c * eq[last][i]); up += k * (s + g * s * (1 - s)); b += k; } }
    const rest = b > 0 && c * mean[last] < 1 ? (1 - up / b) / (1 - c * mean[last]) : 1; // what the last player gains, the others lose
    for (const p of e.alive) { const out = e.v[p]; for (let i = 0; i < N; i++) { const s = Math.min(1, c * eq[p][i]); out[i] = f * mass[p][i] * (e.pot * (p === last ? s + g * s * (1 - s) : s * rest) - e.c[p]); } }
  }
  // Values of every decision, from the bottom up. mode: 'cfr' (learn), 'ev' (value of the strategies) or 'best' (each player's best answer to the others)
  back(mode) {
    for (const e of this.t.ends) this.end(e);
    const T = this.it, keep = T ** 1.5 / (T ** 1.5 + 1), fade = (T / (T + 1)) ** 2, learn = mode === 'cfr' && (T % 10 === 0 || T < 10);
    for (let z = this.t.nodes.length - 1; z >= 0; z--) {
      const n = this.t.nodes[z], p = n.player, k = n.actions.length, s = n.now, m = n.mass, out = n.v[p];
      for (let q = 0; q < 6; q++) if (n.v[q] && q !== p) { const o = n.v[q].fill(0); for (const c of n.children) { const x = c.v[q]; if (x) for (let i = 0; i < N; i++) o[i] += x[i]; } }
      let f = 1; for (let q = 0; q < 6; q++) if (n.folded[q]) f *= this.gone[n.ver[q]]; m.fill(f);
      for (let q = 0; q < 6; q++) if (q !== p && !n.folded[q]) { const A = this.A[n.ver[q]]; for (let i = 0; i < N; i++) m[i] *= A[i]; }
      const paid = n.c[p], val = n.children.map((c, a) => (n.actions[a].kind === 'fold' ? m.map(x => -paid * x) : c.v[p]));
      if (mode === 'best' && !this.lock?.(n)) { for (let i = 0; i < N; i++) { let b = -Infinity; for (let a = 0; a < k; a++) if (val[a][i] > b) b = val[a][i]; out[i] = b; } continue; }
      out.fill(0); for (let a = 0; a < k; a++) { const u = val[a]; for (let i = 0; i < N; i++) out[i] += s[a * N + i] * u[i]; }
      if (mode !== 'cfr') continue;
      const me = this.r[n.ver[p]];
      for (let a = 0; a < k; a++) { const u = val[a]; for (let i = 0; i < N; i++) { const o = a * N + i, r = n.regret[o]; n.regret[o] = (r > 0 ? r * keep : r * 0.5) + u[i] - out[i]; n.sum[o] = n.sum[o] * fade + me[i] * s[o]; } }
      if (learn) for (let i = 0; i < N; i++) {                         // which hands would take each action if they had to
        let b = -Infinity, tot = 0; for (let a = 0; a < k; a++) b = Math.max(b, val[a][i]);
        for (let a = 0; a < k; a++) { const x = m[i] > 0 ? Math.exp((val[a][i] - b) / m[i] / SOFT) : 1; n.anyway[a * N + i] = x > 0.01 ? x : 0; tot += n.anyway[a * N + i]; }
        for (let a = 0; a < k; a++) n.anyway[a * N + i] /= tot;
      }
    }
  }
  iterate(count) {
    for (let i = 0; i < count; i++) { this.it++; this.forward(false, TREMBLE); this.back('cfr'); if (this.it === 10 || this.it % 40 === 0) { this.forward(true, TREMBLE); this.threeWay(); } }
  }
  // Leaves the average strategies in node.now. Returns each seat's EV and what it could still gain by playing perfectly against the others (bb per hand)
  check() {
    const seat = () => this.t.root.v.map(v => (v ? v.reduce((s, x, i) => s + x * SIZE[i], 0) / 1326 : 0));
    this.forward(true, TREMBLE); this.threeWay(); this.forward(true, 0); this.back('best'); const best = seat(); this.back('ev'); const ev = seat();
    return { ev, gain: best.map((x, i) => x - ev[i]) };
  }
}
