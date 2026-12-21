// Independent Chip Model (Malmuth-Harville): each player's share of the prize pool from their stack.

// stacks: chips per player; payouts: prize for 1st, 2nd, ... (any units). Returns prize equity per player.
export function icmEquity(stacks, payouts) {
  const n = stacks.length;
  const alive = stacks.map((s, i) => (s > 0 ? i : -1)).filter(i => i >= 0);
  const out = new Array(n).fill(0);
  const P = payouts.slice(0, alive.length);
  // busted players share nothing extra here; a player who busts in the hand takes the next place down
  const busted = stacks.map((s, i) => (s > 0 ? -1 : i)).filter(i => i >= 0);
  busted.forEach((i, k) => { out[i] = payouts[alive.length + k] || 0; });
  if (!alive.length) return out;
  const m = alive.length, st = alive.map(i => stacks[i]);
  const memo = new Map();
  function rec(mask) {
    if (memo.has(mask)) return memo.get(mask);
    const res = new Float64Array(m);
    const depth = m - popcount(mask);
    if (depth < P.length && mask) {
      let total = 0;
      for (let i = 0; i < m; i++) if (mask & (1 << i)) total += st[i];
      for (let i = 0; i < m; i++) {
        if (!(mask & (1 << i))) continue;
        const p = st[i] / total;
        res[i] += p * P[depth];
        const sub = rec(mask & ~(1 << i));
        for (let j = 0; j < m; j++) res[j] += p * sub[j];
      }
    }
    memo.set(mask, res);
    return res;
  }
  const r = rec((1 << m) - 1);
  alive.forEach((i, k) => { out[i] = r[k]; });
  return out;
}
function popcount(x) { let n = 0; while (x) { x &= x - 1; n++; } return n; }

// Utilities (as a share of the prize pool) for the blind battle outcomes.
// sb, bb: stacks in bb before the hand (after antes); others: other players' stacks; dead: antes in pot.
export function icmOutcomes({ sb, bb, others, payouts, dead = 0 }) {
  const pool = payouts.reduce((a, b) => a + b, 0) || 1;
  const P = payouts.map(x => x / pool);
  const e = Math.min(sb, bb);
  const val = (s, b) => { const q = icmEquity([s, b, ...others], P); return { sb: q[0], bb: q[1] }; };
  return {
    sbFold: val(sb - 0.5, bb + 0.5 + dead),
    bbFold: val(sb + 1 + dead, bb - 1),
    sbWin: val(sb + e + dead, bb - e),
    bbWin: val(sb - e, bb + e + dead),
    before: val(sb, bb),
  };
}

export const ICM_PRESETS = [
  { name: 'Bubble · 4 left, 3 paid', sb: 10, bb: 10, others: '10, 10', pay: '50, 30, 20', dead: 0 },
  { name: 'Final table · 9 left', sb: 12, bb: 15, others: '30, 25, 20, 18, 10, 8, 6', pay: '30, 20, 14, 10, 8, 6.5, 5, 3.5, 3', dead: 1 },
  { name: 'Sit & Go · 3 left', sb: 12, bb: 18, others: '20', pay: '50, 30, 20', dead: 0 },
  { name: 'Heads-up for the title', sb: 15, bb: 25, others: '', pay: '60, 40', dead: 0 },
];
