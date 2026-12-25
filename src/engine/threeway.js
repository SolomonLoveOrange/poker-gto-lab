// Pots with three players: how often the hands of two opponents can both be there, and who wins.
// Against two opponents, a hand meets pairs of hands, one from each. All pairs would be a million a hand, so they are counted with sums:
//   (hands of the first) x (hands of the second) - (pairs that need the same card).
// The first two leave out my own two cards exactly. The last is exact in total. How much of it my own cards take away is an estimate,
// because an exact count would take about a hundred times as long. Tests compare it with a full count.

// One set of hands of each opponent, a and b, as they are added up. at: per card, the hands that hold it. st: the sum over all cards of
// (a's hands with it) x (b's hands with it). q: pairs with the same two cards, which st counts twice.
const set = () => ({ sum: 0, at: new Float64Array(52) });
const pairs = (a, b, st, q, qAt, u, v, sameA, sameB) => {
  const au = a.at[u] + a.at[v], bu = b.at[u] + b.at[v], x = a.sum - au + sameA, y = b.sum - bu + sameB, dx = 2 * a.sum - au, dy = 2 * b.sum - bu;
  if (!(dx > 0 && dy > 0)) return 0;
  return Math.max(0, x * y - (st - a.at[u] * b.at[u] - a.at[v] * b.at[v]) * (2 * x / dx) * (2 * y / dy) + q - qAt[u] - qAt[v] + sameA * sameB);
};
const others = T => [0, 1, 2].filter(p => p !== T);
const store = s => (s.three ??= { a: set(), b: set(), x: set(), q: new Float64Array(52), z: new Float64Array(52), all: new Float64Array(s.nMax) });
const clear = (...sets) => { for (const x of sets) { x.sum = 0; x.at.fill(0); } };

// For every hand of T: how many pairs of hands of the other two can be there with it
export function threeMass(s, T, R, out) {
  const { a, b, q } = store(s), [j, k] = others(T), me = s.H[T], A = s.H[j], B = s.H[k], ra = R[j], rb = R[k], sa = s.same[T][j], sb = s.same[T][k], both = s.same[j][k]; let st = 0, qs = 0;
  clear(a, b); q.fill(0);
  for (let i = 0; i < A.n; i++) { const r = ra[i]; if (!r) continue; const u = A.c1[i], v = A.c2[i], o = both[i]; a.sum += r; a.at[u] += r; a.at[v] += r; if (o >= 0 && rb[o]) { const x = r * rb[o]; qs += x; q[u] += x; q[v] += x; } }
  for (let i = 0; i < B.n; i++) { const r = rb[i]; if (r) { b.sum += r; b.at[B.c1[i]] += r; b.at[B.c2[i]] += r; } }
  for (let c = 0; c < 52; c++) st += a.at[c] * b.at[c];
  for (let h = 0; h < me.n; h++) out[h] = pairs(a, b, st, qs, q, me.c1[h], me.c2[h], sa[h] < 0 ? 0 : ra[sa[h]], sb[h] < 0 ? 0 : rb[sb[h]]);
  return out;
}

// Showdown: T's part of the pot, minus what T put in, x the pairs it can meet. n.out: who folded before (nobody, or one of the others).
// The hands of an opponent are added in two halves: one when they tie with mine, the other when they are weaker. So a hand that ties counts
// half, which is what a tie is worth against one opponent. Against two, multiplying them is right as well, except when both tie: that gives a
// quarter of the pot, and it should be a third.
export function threeShow(s, n, T, R, out) {
  const w = store(s), me = s.H[T], sd = s.showdownData(n.board, n.key), mine = sd[T], put = n.contrib[T], pot = s.tree.pot + n.contrib[0] + n.contrib[1] + n.contrib[2], all = threeMass(s, T, R, w.all);
  let [j, k] = others(T), full = w.b; if (n.out?.[j]) { [j, k] = [k, j]; full = w.a; } // j is still in
  const duel = !!n.out?.[k], A = s.H[j], B = s.H[k], ra = R[j], rb = R[k], sa = s.same[T][j], sb = s.same[T][k], both = s.same[j][k], as = sd[j], bs = sd[k];
  const a = w.x, b = full, q = w.z; clear(a); if (!duel) clear(b); q.fill(0); // k folded: all those hands count, because nobody else can hold them
  let st = 0, qs = 0, tieA = 0, tieB = 0, a1 = 0, a2 = 0, b1 = 0, b2 = 0;
  const addA = (i, weaker) => {
    const r = ra[i] / 2, u = A.c1[i], v = A.c2[i], o = both[i]; if (!r) return;
    a.sum += r; a.at[u] += r; a.at[v] += r; st += r * (b.at[u] + b.at[v]); tieA += weaker ? -2 * r : 2 * r;
    if (o >= 0) { const x = r * rb[o] * (duel ? 1 : weaker ? 1.5 : 0.5); qs += x; q[u] += x; q[v] += x; }
  };
  const addB = (i, weaker) => { const r = rb[i] / 2, u = B.c1[i], v = B.c2[i]; if (!r) return; b.sum += r; b.at[u] += r; b.at[v] += r; st += r * (a.at[u] + a.at[v]); tieB += weaker ? -2 * r : 2 * r; };
  for (let z = 0; z < me.n; z++) {
    const h = mine.asc[z], str = mine.str[h], u = me.c1[h], v = me.c2[h];
    for (; a2 < A.n && as.str[as.asc[a2]] <= str; a2++) addA(as.asc[a2], false);
    for (; a1 < A.n && as.str[as.asc[a1]] < str; a1++) addA(as.asc[a1], true);
    if (!duel) { for (; b2 < B.n && bs.str[bs.asc[b2]] <= str; b2++) addB(bs.asc[b2], false); for (; b1 < B.n && bs.str[bs.asc[b1]] < str; b1++) addB(bs.asc[b1], true); }
    const x = sa[h] < 0 ? 0 : ra[sa[h]] / 2, y = sb[h] < 0 ? 0 : rb[sb[h]] / (duel ? 1 : 2);
    let won = pairs(a, b, st, qs, q, u, v, x, y);
    if (!duel && a.sum > 0 && b.sum > 0) won += tieA * tieB / 12 * (a.sum - a.at[u] - a.at[v] + x) / a.sum * (b.sum - b.at[u] - b.at[v] + y) / b.sum;
    out[h] = pot * Math.min(won, all[h]) - put * all[h];
  }
  return out;
}
