// The programs that run on the graphics card (WGSL). See gpu.js for the order they run in.
// A node has one number per hand for every board it is played on. Nodes that are worked out together form a group, and their numbers
// lie side by side: number = start + (board * hands + hand) * (nodes in the group). So the card reads them together, which is much faster.
export const MAX_ACTIONS = 8, NODE = 48;                                    // numbers per node in the table: see makeTable in gpu.js
// lanes: how many nodes a fold or showdown program does side by side
// half: keep what is learned as 16-bit numbers. That is precise enough, takes half the memory, and there is less to move.
export const shaders = (lanes, half) => /* wgsl */`${half ? 'enable f16;\nalias Kept = f16;' : 'alias Kept = f32;'}
fn keep(x: f32) -> Kept { return Kept(clamp(x, -65000.0, 65000.0)); }
struct Step {
  list: u32, count: u32, me: u32, mode: u32,        // nodes (from "list" on), whose values are worked out, 0 = learn, 1 = value, 2 = best answer
  level: u32, base1: u32, base2: u32, deals: u32,   // first board of this batch on the 2nd and 3rd street; cards dealt per board
  n0: u32, n1: u32, wide: u32, first: u32,
  player: u32, nPlayer: u32, inv: f32, pot: f32,
  cards0: u32, cards1: u32, same0: u32, same1: u32,
  swap0: u32, swap1: u32, boards0: u32, boards1: u32,
  boards2: u32, deal: u32, order: u32, orderWide: u32,
  nodes: u32, actions: u32, below: u32, boards: u32, // boards of the next street and of this street in this batch
}
struct Round { pos: f32, neg: f32, avg: f32, scale: f32 } // scale brings regrets into the range of 16-bit numbers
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
  if (level == 0u) { return S.boards0; }
  if (level == 1u) { return S.boards1 + 3u * (S.base1 + i); }
  return S.boards2 + 3u * (S.base2 + i);
}
fn boardNo(i: u32) -> u32 { return select(select(S.base2 + i, S.base1 + i, S.level == 1u), 0u, S.level == 0u); }
// The reach of player p for board i of this street. It may have been set on an earlier street.
fn reachOf(node: u32, p: u32, i: u32) -> Place {
  let at = tab[node + 4u + 3u * p]; let by = tab[node + 5u + 3u * p]; let level = tab[node + 6u + 3u * p]; let n = select(S.n0, S.n1, p == 1u);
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
  let h = id.x / S.count; let n = select(S.n0, S.n1, S.me == 1u); if (h >= n) { return; }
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
    regret[i] = keep(old[a] * select(R.neg, R.pos, old[a] > 0.0) + (v[a] - out) * R.scale);
    total[i] = keep(f32(total[i]) * R.avg + 64.0 * r * w[a]);
  }
}

var<workgroup> held: array<array<f32, 52>, ${lanes}>; // reach of the other player's hands that hold each card

// Somebody folded. One program per node and board, all in one long line.
@compute @workgroup_size(${lanes}) fn fold(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) me: u32) {
  let line = id.x + id.y * ${lanes * 1024}u; let board = line / S.count; if (board >= S.boards) { return; }
  let node = nodeAt(line % S.count); let op = 1u - S.me; let dealt = tab[boardAt(S.level, board) + 1u]; let x = dealt & 255u; let y = dealt >> 8u;
  let nO = select(S.n0, S.n1, op == 1u); let n = select(S.n0, S.n1, S.me == 1u); let theirs = reachOf(node, op, board);
  let oc = select(S.cards0, S.cards1, op == 1u); let mc = select(S.cards0, S.cards1, S.me == 1u); let same = select(S.same0, S.same1, S.me == 1u);
  let put = bitcast<f32>(tab[node + 10u + S.me]); let win = S.pot + bitcast<f32>(tab[node + 10u + op]); let amount = select(win, -put, tab[node + 12u] == S.me);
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
  let node = nodeAt(id.x); let op = 1u - S.me; let r_ = reachOf(node, op, id.y); let n = select(S.n0, S.n1, S.me == 1u); let same = select(S.same0, S.same1, S.me == 1u);
  let list = S.order + S.orderWide * tab[boardAt(S.level, id.y) + 2u]; let nM = tab[list + S.me]; let nO = tab[list + op];
  let mine = list + 2u + select(0u, 2u * S.n0, S.me == 1u); let theirs = list + 2u + select(0u, 2u * S.n0, op == 1u);
  let put = bitcast<f32>(tab[node + 10u]); let half = 0.5 * S.pot + put; let start = -put / half; let to = valueOf(node, id.y);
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

// Between two streets: the average over the cards that can come. Cards that were not solved use the hand with its suits swapped.
@compute @workgroup_size(64) fn deal(@builtin(global_invocation_id) id: vec3u) {
  let h = id.x / S.count; let n = select(S.n0, S.n1, S.me == 1u); if (h >= n) { return; }
  let node = nodeAt(id.x % S.count); let at = tab[node + 16u]; let by = tab[node + 17u]; let swap = select(S.swap0, S.swap1, S.me == 1u); let base = select(S.base2, S.base1, S.level == 0u);
  let list = S.deal + boardNo(id.y) * S.deals; var sum = 0.0;
  for (var k = 0u; k < S.deals; k++) {
    let e = tab[list + k]; let b = (e & 0xffffu) - base;                     // boards of other batches: a huge number, skipped
    if (b < S.below) { sum += value[at + (b * S.wide + tab[swap + (e >> 16u) * n + h]) * by]; }
  }
  let to = valueOf(node, id.y); let z = to.at + h * to.by;
  value[z] = select(value[z], 0.0, S.first == 1u) + sum * S.inv;
}
`;
