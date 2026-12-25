// The programs that run on the graphics card (WGSL). See gpu.js for the order they run in.
// A node has one number per hand for every board it is played on. Nodes that are worked out together form a group, and their numbers
// lie side by side: number = start + (board * hands + hand) * (nodes in the group). So the card reads them together, which is much faster.
export const MAX_ACTIONS = 8, NODE = 52;                                    // numbers per node in the table: see makeTable in gpu.js
// lanes: how many nodes a fold or showdown program does side by side
// half: keep what is learned as 16-bit numbers. That is precise enough, takes half the memory, and there is less to move.
// players: 2 or 3. Only the folds and showdowns are different.
export const shaders = (lanes, half, players = 2) => /* wgsl */`${half ? 'enable f16;\nalias Kept = f16;' : 'alias Kept = f32;'}
fn keep(x: f32) -> Kept { return Kept(clamp(x, -65000.0, 65000.0)); }
struct Step {
  list: u32, count: u32, me: u32, mode: u32,        // nodes (from "list" on), whose values are worked out, 0 = learn, 1 = value, 2 = best answer
  level: u32, base1: u32, base2: u32, deals: u32,   // first board of this batch on the 2nd and 3rd street; cards dealt per board
  n: vec4u, cards: vec4u, swap: vec4u,              // for every player: the number of hands, and where their cards and swaps are in the table
  boardsAt: vec4u,                                  // where the boards of every street are
  wide: u32, first: u32, player: u32, nPlayer: u32,
  inv: f32, pot: f32, scale: f32, deal: u32,        // scale brings regrets into the range of 16-bit numbers
  order: u32, orderWide: u32, nodes: u32, actions: u32,
  below: u32, boards: u32, j: u32, k: u32,          // boards of the next street and of this street in this batch; the other players
  sameJ: u32, sameK: u32, both: u32, slot: u32,     // my hand -> the same cards at j and at k, a hand of j -> the same cards at k; where j's place in the order is
}
struct Round { pos: f32, neg: f32, avg: f32, none: f32 }
struct Place { at: u32, by: u32 }                    // where a node's numbers start, and the steps between them
@group(0) @binding(0) var<uniform> S: Step;
@group(0) @binding(1) var<uniform> R: Round;
@group(0) @binding(2) var<storage, read> tab: array<u32>;
@group(0) @binding(3) var<storage, read_write> regret: array<Kept>;
@group(0) @binding(4) var<storage, read_write> total: array<Kept>;
@group(0) @binding(5) var<storage, read_write> reach: array<f32>;
@group(0) @binding(6) var<storage, read_write> value: array<f32>;

fn nodeAt(k: u32) -> u32 { return S.nodes + ${NODE}u * tab[S.list + k]; }
fn boardAt(level: u32, i: u32) -> u32 {              // place of a board in the table: [parent, dealt cards, order]
  if (level == 0u) { return S.boardsAt.x; }
  if (level == 1u) { return S.boardsAt.y + 3u * (S.base1 + i); }
  return S.boardsAt.z + 3u * (S.base2 + i);
}
fn boardNo(i: u32) -> u32 { return select(select(S.base2 + i, S.base1 + i, S.level == 1u), 0u, S.level == 0u); }
// The reach of player p for board i of this street. It may have been set on an earlier street.
fn reachOf(node: u32, p: u32, i: u32) -> Place {
  let at = tab[node + 4u + 3u * p]; let by = tab[node + 5u + 3u * p]; let level = tab[node + 6u + 3u * p]; let n = S.n[p];
  if (level == S.level) { return Place(at + i * n * by, by); }
  if (level == 0u) { return Place(at, by); }
  return Place(at + (tab[boardAt(2u, i)] - S.base1) * n * by, by);
}
fn valueOf(node: u32, i: u32) -> Place { let by = tab[node + 3u]; return Place(tab[node + 2u] + i * S.wide * by, by); }

// Down the tree: how often each hand gets to each child
@compute @workgroup_size(64) fn down(@builtin(global_invocation_id) id: vec3u) {
  let h = id.x / S.count; let n = S.nPlayer; if (h >= n) { return; }
  let node = nodeAt(id.x % S.count); let nA = S.actions; let by = tab[node + 1u]; let at = tab[node] + (boardNo(id.y) * nA * n + h) * by; let next = n * by;
  var w: array<f32, ${MAX_ACTIONS}>; var sum = 0.0;
  for (var a = 0u; a < nA; a++) { var x = 0.0; if (S.mode == 0u) { x = max(f32(regret[at + a * next]), 0.0); } else { x = f32(total[at + a * next]); } w[a] = x; sum += x; }
  let from_ = reachOf(node, S.player, id.y); let r = reach[from_.at + h * from_.by];
  for (var a = 0u; a < nA; a++) { reach[tab[node + 32u + 2u * a] + (id.y * n + h) * tab[node + 33u + 2u * a]] = r * select(1.0 / f32(nA), w[a] / sum, sum > 0.0); }
}

// Up the tree: the value of every hand of "me", and what the solver learns from it
@compute @workgroup_size(64) fn up(@builtin(global_invocation_id) id: vec3u) {
  let h = id.x / S.count; let n = S.n[S.me]; if (h >= n) { return; }
  let node = nodeAt(id.x % S.count); let nA = S.actions; let k = id.y * S.wide + h; let to = tab[node + 2u] + k * tab[node + 3u];
  var v: array<f32, ${MAX_ACTIONS}>; for (var a = 0u; a < nA; a++) { v[a] = value[tab[node + 16u + 2u * a] + k * tab[node + 17u + 2u * a]]; }
  var out = 0.0;
  if (S.player != S.me) { for (var a = 0u; a < nA; a++) { out += v[a]; } value[to] = out; return; }
  if (S.mode == 2u) { out = v[0]; for (var a = 1u; a < nA; a++) { out = max(out, v[a]); } value[to] = out; return; }
  let by = tab[node + 1u]; let at = tab[node] + (boardNo(id.y) * nA * n + h) * by; let next = n * by;
  var old: array<f32, ${MAX_ACTIONS}>; var sum = 0.0;
  for (var a = 0u; a < nA; a++) { if (S.mode == 0u) { old[a] = f32(regret[at + a * next]); } else { old[a] = f32(total[at + a * next]); } sum += max(old[a], 0.0); }
  var w: array<f32, ${MAX_ACTIONS}>;
  for (var a = 0u; a < nA; a++) { w[a] = select(1.0 / f32(nA), max(old[a], 0.0) / sum, sum > 0.0); out += w[a] * v[a]; }
  value[to] = out;
  if (S.mode != 0u) { return; }
  let from_ = reachOf(node, S.me, id.y); let r = reach[from_.at + h * from_.by];
  for (var a = 0u; a < nA; a++) {
    let i = at + a * next;
    regret[i] = keep(old[a] * select(R.neg, R.pos, old[a] > 0.0) + (v[a] - out) * S.scale);
    total[i] = keep(f32(total[i]) * R.avg + 64.0 * r * w[a]);
  }
}

${players > 2 ? THREE(lanes) : TWO(lanes)}
// Between two streets: the average over the cards that can come. Cards that were not solved use the hand with its suits swapped.
@compute @workgroup_size(64) fn deal(@builtin(global_invocation_id) id: vec3u) {
  let h = id.x / S.count; let n = S.n[S.me]; if (h >= n) { return; }
  let node = nodeAt(id.x % S.count); let at = tab[node + 16u]; let by = tab[node + 17u]; let swap = S.swap[S.me]; let base = select(S.base2, S.base1, S.level == 0u);
  let list = S.deal + boardNo(id.y) * S.deals; var sum = 0.0;
  for (var k = 0u; k < S.deals; k++) {
    let e = tab[list + k]; let b = (e & 0xffffu) - base;                     // boards of other batches: a huge number, skipped
    if (b < S.below) { sum += value[at + (b * S.wide + tab[swap + (e >> 16u) * n + h]) * by]; }
  }
  let to = valueOf(node, id.y); let z = to.at + h * to.by;
  value[z] = select(value[z], 0.0, S.first == 1u) + sum * S.inv;
}
`;

// ---------------- folds and showdowns ----------------
const TWO = lanes => /* wgsl */`var<workgroup> held: array<array<f32, 52>, ${lanes}>; // reach of the other player's hands that hold each card

// Somebody folded. One program per node and board, all in one long line.
@compute @workgroup_size(${lanes}) fn fold(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) me: u32) {
  let line = id.x + id.y * ${lanes * 1024}u; let board = line / S.count; if (board >= S.boards) { return; }
  let node = nodeAt(line % S.count); let op = S.j; let dealt = tab[boardAt(S.level, board) + 1u]; let x = dealt & 255u; let y = dealt >> 8u;
  let nO = S.n[op]; let n = S.n[S.me]; let theirs = reachOf(node, op, board);
  let oc = S.cards[op]; let mc = S.cards[S.me]; let same = S.sameJ;
  let put = bitcast<f32>(tab[node + 13u + S.me]); let win = S.pot + bitcast<f32>(tab[node + 13u + op]); let amount = select(-put, win, tab[node + 48u] == S.me);
  for (var c = 0u; c < 52u; c++) { held[me][c] = 0.0; }
  var all = 0.0;
  for (var o = 0u; o < nO; o++) {
    let c = tab[oc + o]; let a = c & 255u; let b = c >> 8u;
    if (a == x || b == x || a == y || b == y) { continue; }
    let r = reach[theirs.at + o * theirs.by]; all += r; held[me][a] += r; held[me][b] += r;
  }
  let to = valueOf(node, board);
  for (var h = 0u; h < n; h++) {
    let c = tab[mc + h]; let a = c & 255u; let b = c >> 8u;
    if (a == x || b == x || a == y || b == y) { value[to.at + h * to.by] = 0.0; continue; }
    let s = tab[same + h]; var r = all - held[me][a] - held[me][b]; if (s != 0xffffffffu) { r += reach[theirs.at + s * theirs.by]; }
    value[to.at + h * to.by] = amount * r;
  }
}

// Showdown. The hands of both players are sorted by strength; each hand of "me" knows how many hands of the other player are weaker (lo)
// and how many are weaker or equal (hi). With E = everybody it can meet and half = pot / 2 + chips put in:
//   win * weaker + tie * equal - put * stronger  =  half * (weaker + weaker or equal) - put * E
// so one running sum is enough: it starts with -put / half * E, and every hand of the other player is added twice, at lo and at hi.
@compute @workgroup_size(${lanes}) fn show(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) me: u32) {
  if (id.x >= S.count) { return; }
  let node = nodeAt(id.x); let op = S.j; let r_ = reachOf(node, op, id.y); let n = S.n[S.me]; let same = S.sameJ;
  let list = S.order + S.orderWide * tab[boardAt(S.level, id.y) + 2u]; let nM = tab[list + S.me]; let nO = tab[list + op];
  let mine = list + 2u + select(0u, 2u * S.n.x, S.me == 1u); let theirs = list + 2u + select(0u, 2u * S.n.x, op == 1u);
  let put = bitcast<f32>(tab[node + 13u]); let half = 0.5 * S.pot + put; let start = -put / half; let to = valueOf(node, id.y);
  for (var c = 0u; c < 52u; c++) { held[me][c] = 0.0; }
  var sum = 0.0; var i = 0u; var j = 0u;
  for (var o = 0u; o < nO; o++) { let c = tab[theirs + 2u * o]; let r = start * reach[r_.at + (c & 2047u) * r_.by]; sum += r; held[me][(c >> 11u) & 63u] += r; held[me][c >> 17u] += r; }
  for (var k = 0u; k < nM; k++) {
    let m = tab[mine + 2u * k]; let e = tab[mine + 2u * k + 1u]; let lo = e & 0xffffu; let hi = e >> 16u; let h = m & 2047u;
    for (; i < lo; i++) { let c = tab[theirs + 2u * i]; let r = reach[r_.at + (c & 2047u) * r_.by]; sum += r; held[me][(c >> 11u) & 63u] += r; held[me][c >> 17u] += r; }
    for (; j < hi; j++) { let c = tab[theirs + 2u * j]; let r = reach[r_.at + (c & 2047u) * r_.by]; sum += r; held[me][(c >> 11u) & 63u] += r; held[me][c >> 17u] += r; }
    let s = tab[same + h]; var r = 0.0; if (s != 0xffffffffu) { r = (1.0 + start) * reach[r_.at + s * r_.by]; } // the same two cards were taken off twice
    value[to.at + h * to.by] = half * (sum - held[me][(m >> 11u) & 63u] - held[me][m >> 17u] + r);
  }
  for (var k = nM; k < n; k++) { value[to.at + tab[mine + 2u * k] * to.by] = 0.0; } // hands that hold a card of the board
}
`;

const THREE = lanes => /* wgsl */`// ---------- three players (see engine/threeway.js) ----------
var<workgroup> held: array<array<array<f32, 52>, 3>, ${lanes}>; // per card, the reach of the hands that hold it: hands of j, hands of k, and pairs with the same two cards
const NONE = 0xffffffffu;
fn clear(me: u32, from_: u32, to: u32) { for (var s = from_; s < to; s++) { for (var c = 0u; c < 52u; c++) { held[me][s][c] = 0.0; } } }
fn cards(node: u32) -> f32 { return bitcast<f32>(tab[node + 13u]) + bitcast<f32>(tab[node + 14u]) + bitcast<f32>(tab[node + 15u]); } // all chips put in
// The pairs of hands, one of j and one of k, that can both be there with my cards u and v. A, B: all hands of j and of k, st: the sum over all
// cards of (j with it) x (k with it), Q: pairs with the same two cards, x and y: the same two cards as mine at j and k.
fn pairs(me: u32, A: f32, B: f32, st: f32, Q: f32, u: u32, v: u32, x: f32, y: f32) -> f32 {
  let a1 = held[me][0][u]; let a2 = held[me][0][v]; let b1 = held[me][1][u]; let b2 = held[me][1][v]; let au = a1 + a2; let bu = b1 + b2;
  let dx = 2.0 * A - au; let dy = 2.0 * B - bu; if (!(dx > 0.0 && dy > 0.0)) { return 0.0; }
  let nx = A - au + x; let ny = B - bu + y;
  return max(0.0, nx * ny - (st - a1 * b1 - a2 * b2) * (2.0 * nx / dx) * (2.0 * ny / dy) + Q - held[me][2][u] - held[me][2][v] + x * y);
}
fn sameReach(map: u32, i: u32, r: Place) -> f32 { let s = tab[map + i]; if (s == NONE) { return 0.0; } return reach[r.at + s * r.by]; }

// Everybody else folded, or "me" did. The value does not depend on the cards any more.
@compute @workgroup_size(${lanes}) fn fold(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) me: u32) {
  let line = id.x + id.y * ${lanes * 1024}u; let board = line / S.count; if (board >= S.boards) { return; }
  let node = nodeAt(line % S.count); let dealt = tab[boardAt(S.level, board) + 1u]; let x = dealt & 255u; let y = dealt >> 8u;
  let rj = reachOf(node, S.j, board); let rk = reachOf(node, S.k, board); let put = bitcast<f32>(tab[node + 13u + S.me]);
  let amount = select(-put, S.pot + cards(node) - put, tab[node + 48u] == S.me);
  clear(me, 0u, 3u); var A = 0.0; var B = 0.0; var Q = 0.0; var st = 0.0;
  for (var i = 0u; i < S.n[S.j]; i++) {
    let c = tab[S.cards[S.j] + i]; let a = c & 255u; let b = c >> 8u; if (a == x || b == x || a == y || b == y) { continue; }
    let r = reach[rj.at + i * rj.by]; if (r == 0.0) { continue; }
    A += r; held[me][0][a] += r; held[me][0][b] += r; let q = r * sameReach(S.both, i, rk); Q += q; held[me][2][a] += q; held[me][2][b] += q;
  }
  for (var i = 0u; i < S.n[S.k]; i++) {
    let c = tab[S.cards[S.k] + i]; let a = c & 255u; let b = c >> 8u; if (a == x || b == x || a == y || b == y) { continue; }
    let r = reach[rk.at + i * rk.by]; B += r; held[me][1][a] += r; held[me][1][b] += r;
  }
  for (var c = 0u; c < 52u; c++) { st += held[me][0][c] * held[me][1][c]; }
  let to = valueOf(node, board);
  for (var h = 0u; h < S.n[S.me]; h++) {
    let c = tab[S.cards[S.me] + h]; let a = c & 255u; let b = c >> 8u;
    if (a == x || b == x || a == y || b == y) { value[to.at + h * to.by] = 0.0; continue; }
    value[to.at + h * to.by] = amount * pairs(me, A, B, st, Q, a, b, sameReach(S.sameJ, h, rj), sameReach(S.sameK, h, rk));
  }
}

// Showdowns. In the order of a board, every hand is [hand and its cards, how many hands of the first other player are weaker | weaker or equal
// << 16, the same for the second other player].
fn listOf(list: u32, p: u32) -> u32 { return list + 3u + 3u * (select(0u, S.n.x, p > 0u) + select(0u, S.n.y, p > 1u)); }
// First step: every value is set to the pairs that this hand can meet. Returns the size of k's set.
fn meet(me: u32, node: u32, board: u32, list: u32) -> f32 {
  let rj = reachOf(node, S.j, board); let rk = reachOf(node, S.k, board); let to = valueOf(node, board);
  let lj = listOf(list, S.j); let lk = listOf(list, S.k); let mine = listOf(list, S.me); var A = 0.0; var B = 0.0; var Q = 0.0; var st = 0.0;
  for (var i = 0u; i < tab[list + S.j]; i++) { let c = tab[lj + 3u * i]; let h = c & 2047u; let r = reach[rj.at + h * rj.by]; if (r == 0.0) { continue; } let u = (c >> 11u) & 63u; let v = c >> 17u; A += r; held[me][0][u] += r; held[me][0][v] += r; let x = r * sameReach(S.both, h, rk); Q += x; held[me][2][u] += x; held[me][2][v] += x; }
  for (var i = 0u; i < tab[list + S.k]; i++) { let c = tab[lk + 3u * i]; let r = reach[rk.at + (c & 2047u) * rk.by]; let u = (c >> 11u) & 63u; let v = c >> 17u; B += r; held[me][1][u] += r; held[me][1][v] += r; }
  for (var c = 0u; c < 52u; c++) { st += held[me][0][c] * held[me][1][c]; }
  let nM = tab[list + S.me];
  for (var z = 0u; z < nM; z++) { let m = tab[mine + 3u * z]; let h = m & 2047u; value[to.at + h * to.by] = pairs(me, A, B, st, Q, (m >> 11u) & 63u, m >> 17u, sameReach(S.sameJ, h, rj), sameReach(S.sameK, h, rk)); }
  for (var z = nM; z < S.n[S.me]; z++) { value[to.at + tab[mine + 3u * z] * to.by] = 0.0; } // hands that hold a card of the board
  return B;
}

// The hands of an opponent are added in two halves: one when they tie with mine, the other when they are weaker. duel: k has folded, but those
// hands still count, because nobody else can hold them.
fn showdown(me: u32, at: u32, board: u32, duel: bool) {
  let node = nodeAt(at); let list = S.order + S.orderWide * tab[boardAt(S.level, board) + 2u];
  clear(me, 0u, 3u); let K = meet(me, node, board, list); clear(me, 0u, 1u); clear(me, 2u, 3u); if (!duel) { clear(me, 1u, 2u); }
  let rj = reachOf(node, S.j, board); let rk = reachOf(node, S.k, board); let to = valueOf(node, board); let pot = S.pot + cards(node); let put = bitcast<f32>(tab[node + 13u + S.me]);
  let lj = listOf(list, S.j); let lk = listOf(list, S.k); let mine = listOf(list, S.me); let own = select(0.5, 1.0, duel);
  var A = 0.0; var B = select(0.0, K, duel); var st = 0.0; var Q = 0.0; var tieA = 0.0; var tieB = 0.0; var at_: array<u32, 4>;
  for (var z = 0u; z < tab[list + S.me]; z++) {
    let m = tab[mine + 3u * z]; let h = m & 2047u; let u = (m >> 11u) & 63u; let v = m >> 17u; let e = tab[mine + 3u * z + S.slot];
    for (var s = 0u; s < 2u; s++) {                                         // 0: the hands that tie, 1: the weaker ones
      let end = select(e >> 16u, e & 0xffffu, s == 1u); let sign = select(2.0, -2.0, s == 1u); let twice = select(select(0.5, 1.5, s == 1u), 1.0, duel); var i = at_[s];
      for (; i < end; i++) {
        let c = tab[lj + 3u * i]; let g = c & 2047u; let r = 0.5 * reach[rj.at + g * rj.by]; if (r == 0.0) { continue; } let p = (c >> 11u) & 63u; let q = c >> 17u;
        A += r; held[me][0][p] += r; held[me][0][q] += r; st += r * (held[me][1][p] + held[me][1][q]); tieA += sign * r;
        let x = r * twice * sameReach(S.both, g, rk); if (x > 0.0) { Q += x; held[me][2][p] += x; held[me][2][q] += x; }
      }
      at_[s] = i;
    }
    if (!duel) {
      let f = tab[mine + 3u * z + 2u];
      for (var s = 0u; s < 2u; s++) {
        let end = select(f >> 16u, f & 0xffffu, s == 1u); let sign = select(2.0, -2.0, s == 1u); var i = at_[2u + s];
        for (; i < end; i++) {
          let c = tab[lk + 3u * i]; let r = 0.5 * reach[rk.at + (c & 2047u) * rk.by]; if (r == 0.0) { continue; } let p = (c >> 11u) & 63u; let q = c >> 17u;
          B += r; held[me][1][p] += r; held[me][1][q] += r; st += r * (held[me][0][p] + held[me][0][q]); tieB += sign * r;
        }
        at_[2u + s] = i;
      }
    }
    let x = 0.5 * sameReach(S.sameJ, h, rj); let y = own * sameReach(S.sameK, h, rk); var won = pairs(me, A, B, st, Q, u, v, x, y);
    if (!duel && A > 0.0 && B > 0.0) { won += max(tieA, 0.0) * max(tieB, 0.0) / 12.0 * ((A - held[me][0][u] - held[me][0][v] + x) / A) * ((B - held[me][1][u] - held[me][1][v] + y) / B); } // both tie: a third of the pot, not a quarter
    let all = value[to.at + h * to.by]; value[to.at + h * to.by] = pot * min(won, all) - put * all;
  }
}
@compute @workgroup_size(${lanes}) fn show(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) me: u32) { if (id.x < S.count) { showdown(me, id.x, id.y, true); } }
@compute @workgroup_size(${lanes}) fn show3(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) me: u32) { if (id.x < S.count) { showdown(me, id.x, id.y, false); } }
`;
