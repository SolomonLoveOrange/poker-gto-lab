import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLASS_NAMES, CLASS_SIZE, classIdByName, classWeights, parseRange } from '../src/engine/poker.js';
import { tables } from '../src/engine/pushfold.js';
import { PreflopSolver } from '../src/engine/preflop.js';
import { FLOP_COUNTS, flopSample } from '../src/engine/flop-sample.js';
import {
  averageShares, biggestChange, calibrate, combosIn, fitBonuses, flopJob, flopNoise, flopRanges, flopSolver, realization,
  rootMix, setupKey, shareTargets, solveMeasured,
} from '../src/engine/calibrate.js';
import { DEFAULT_RFI } from '../src/open-charts.js';
import { SolverClient } from '../src/solver/client.js';
import { loadEquityTable, readData } from './helpers.js';
import { WebWorker } from './web-worker.js';

loadEquityTable();
const { EQ, PAIRS } = tables(), N = 169, id = classIdByName, all = [...Array(N).keys()];
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);
const range = text => classWeights(parseRange(text));
const spotFor = (opener, more = {}) => ({ opener, defender: 'BB', stack: 100, open: opener === 'SB' ? 3 : 2.5, threeBet: opener === 'SB' ? 9 : 11.5,
  fourBet: opener === 'SB' ? 20 : 25.5, antes: 0, edge: 0.4, openRange: range(DEFAULT_RFI[opener]), ...more });

// A stand-in for the flop solver: instant, repeatable, and shaped like real results. Strong hands win more than
// the pot, position helps, and every flop adds its own noise.
function fakeFlop(job, noise = 0.1) {
  let s = [...job.flop].reduce((a, c) => Math.imul(a, 31) + c.charCodeAt(0) | 0, 7);
  const rnd = () => { s = Math.imul(s, 1103515245) + 12345 | 0; return (s >>> 8) / 16777216 - 0.5; };
  const players = [0, 1].map(p => {
    const out = { m: [], ev: [], eq: [], gap: 0.002 };
    for (const i of all) {
      let m = 0, q = 0; for (const j of all) { const w = job.ranges[1 - p][j] * PAIRS[i * N + j]; m += w; q += w * EQ[i * N + j]; }
      const on = job.ranges[p][i] > 0 ? 1 : 0, e = q / m;
      out.m.push(on * m); out.eq.push(on * q); out.ev.push(on * m * Math.max(0, 2.4 * e * e - 0.35 * e + (p ? 0.05 : -0.05) + noise * rnd()));
    }
    return out;
  });
  return { expl: 0.9, t: 50, seconds: 1, converged: true, players };
}
const fakeIo = (more = {}) => ({ solveFlop: async j => fakeFlop(j), ...more });
// average bonus of the out-of-position player, counted by how often each hand meets the other range
const averageY = (y, [oop, ip]) => { let W = 0, s = 0; for (const j of all) for (const i of all) { const w = oop[j] * ip[i] * PAIRS[j * N + i]; W += w; s += w * y[j]; } return s / W; };
const quick = { flops: 12, rounds: 2, target: 1, iters: 300 };

// ---------------- the preflop model ----------------
test('a fixed edge gives exactly the same answer as before calibration existed', () => {
  for (const { spot, nodes } of JSON.parse(readData('tests/fixtures/preflop-fixed-edge.json'))) {
    const s = new PreflopSolver({ ...spot, defender: 'BB', openRange: range(DEFAULT_RFI[spot.opener]) });
    s.iterate(300);
    for (const n of nodes) {
      const r = s.report(n.path);
      assert.deepEqual(r.actions.map(a => a.label), n.actions);
      const W = r.classes.reduce((t, c, i) => t + c.weight * CLASS_SIZE[i], 0);
      n.mix.forEach((x, a) => close(r.classes.reduce((t, c, i) => t + c.strat[a] * c.weight * CLASS_SIZE[i], 0) / W, x, 1e-8, `${spot.opener} ${n.actions[a]}`));
      for (const [h, want] of Object.entries(n.hands)) {
        const c = r.classes[id(h)];
        want.strat.forEach((x, a) => close(c.strat[a], x, 1e-7, `${spot.opener} ${h} strategy`));
        want.actEV.forEach((x, a) => close(c.actEV[a], x, 1e-7, `${spot.opener} ${h} EV`));
      }
    }
  }
});

test('shares add up to 1 in every matchup, whoever is in position, and only measured pots change', () => {
  for (const opener of ['BTN', 'SB']) for (const stack of [100, 40]) {
    const wild = k => all.map(i => 2.5 * Math.sin(i * k)); // far outside 0..1 on purpose
    const spot = spotFor(opener, { stack }), measured = { srp: { x: wild(1), y: wild(2) }, '3bet': { x: wild(3), y: wild(4) } };
    const fixed = new PreflopSolver(spot), s = new PreflopSolver({ ...spot, measured }), kinds = s.flops().map(n => n.pot);
    for (const kind of ['srp', '3bet']) {
      const [a, b] = s.M.measured[kind];
      for (const i of all) for (const j of all) close(a[i * N + j] + b[j * N + i], PAIRS[i * N + j], 1e-9, `${opener} ${kind}`);
    }
    for (const i of all) for (const j of all) close(s.M.flop[0][i * N + j] + s.M.flop[1][j * N + i], PAIRS[i * N + j], 1e-9, `${opener} fixed edge`);
    assert.equal(kinds.includes('4bet'), spot.fourBet < stack * 0.6); assert.equal(s.M.measured['4bet'], undefined, '4-bet pots keep the fixed edge');
    assert.deepEqual(s.M.flop, fixed.M.flop); assert.deepEqual(s.M.allin, fixed.M.allin);
  }
});

test('what both players win adds up to the whole pot, before and after calibration', () => {
  const spot = spotFor('BTN'), measured = { srp: { x: all.map(i => EQ[i * N] - 0.1), y: all.map(i => 0.2 * Math.cos(i)) } };
  for (const s of [new PreflopSolver(spot), new PreflopSolver({ ...spot, measured })]) {
    s.iterate(100);
    // from the start of the hand: the two results add up to the money that was dead in the pot
    const ev = [0, 1].map(T => s.walk(s.g.root, T, s.reach0[1 - T], null, 'ev').reduce((t, v, i) => t + v * s.reach0[T][i], 0));
    const deals = all.reduce((t, i) => t + all.reduce((q, j) => q + s.reach0[0][i] * s.reach0[1][j] * PAIRS[i * N + j], 0), 0);
    close((ev[0] + ev[1]) / deals, s.g.dead, 1e-9, 'total EV');
  }
});

// ---------------- bonuses ----------------
const ranges = [range('22+, A2s+, K5s+, Q8s+, J8s+, T8s+, 97s+, 86s+, 76s, 65s, A7o+, KTo+, QTo+, JTo'), range(DEFAULT_RFI.BTN)];

test('bonuses reproduce every measured share, and one rule fixes their common shift', () => {
  const x = all.map(i => 0.12 + 0.3 * Math.sin(i)), y = all.map(i => 0.2 * Math.cos(3 * i));
  const target = averageShares({ x, y }, ranges, 50), fit = fitBonuses(target, ranges);
  close(fit.scale, 1, 1e-9, 'targets already add up to the pot');
  averageShares(fit, ranges, 50).forEach((a, p) => a.forEach((s, i) => { if (ranges[p][i] > 0) close(s, target[p][i], 1e-8, CLASS_NAMES[i]); }));
  // the rule: y averages 0 over the out-of-position range, counted by how often each hand meets the other range
  close(averageY(fit.y, ranges), 0, 1e-9, 'average y');
  // the same shares written with another shift give the same bonuses
  const again = fitBonuses(averageShares({ x: x.map(v => v + 0.7), y: y.map(v => v + 0.7) }, ranges, 50), ranges);
  all.forEach(i => { if (ranges[1][i] > 0) close(again.x[i], fit.x[i], 1e-8, 'x'); if (ranges[0][i] > 0) close(again.y[i], fit.y[i], 1e-8, 'y'); });
});

test('noisy hands are pulled to the trend, steady ones are kept, and no share is below 0', () => {
  const eq = all.map(i => 0.2 + 0.6 * i / 168), base = e => 0.3 + 1.2 * e; // realization grows with equity
  const R = eq.map((e, i) => base(e) + 0.15 * Math.sin(5 * i)), noise = eq.map(() => 0.01);
  const lucky = 80, steady = 81, broke = 3;
  R[lucky] = R[steady] = 3; noise[lucky] = 0.8; noise[steady] = 0.005; R[broke] = -0.4;
  const { share, trust } = shareTargets(R, noise, eq, eq, 12, 15);
  const usual = base(eq[80]) * eq[80];
  assert.ok(share[lucky] - usual < 0.35 * (3 * eq[lucky] - usual), `lucky hand is limited: ${share[lucky]}`);
  assert.ok(share[steady] - usual > 0.75 * (3 * eq[steady] - usual), `steady hand is kept: ${share[steady]}`);
  assert.ok(trust[lucky] < trust[steady]);
  assert.ok(share.every(s => s >= 0), 'never below 0');
  // a hand that ran well on the chosen flops is trusted less than one that ran normally
  const seen = [...eq]; seen[steady] += 0.25;
  assert.ok(shareTargets(R, noise, eq, seen, 12, 15).trust[steady] < trust[steady] - 0.05);
  // one flop says nothing about how steady a hand is, so only the trend is used
  assert.ok(shareTargets(R, eq.map(() => Infinity), eq, eq, 1, 15).trust.every(t => t === 0));
});

test('after solving with bonuses, no hand has an average share below 0 on the flop', () => {
  for (const opener of ['BTN', 'SB']) {
    const spot = spotFor(opener), bad = i => (i % 3 ? 0.1 : -0.9); // a third of all hands would lose more than they win
    const { solver, measured, floorMiss } = solveMeasured(spot, { srp: { x: all.map(bad), y: all.map(i => bad(i + 1)) }, '3bet': { x: all.map(i => bad(i + 2)), y: all.map(bad) } }, 400);
    assert.ok(floorMiss <= 5e-4, `${opener} settled (${floorMiss})`);
    // the bonuses that come back are the ones it was solved with, only shifted
    for (const k of ['srp', '3bet']) { const u = solver.spot.measured[k], d = measured[k].x[0] - u.x[0]; all.forEach(i => { close(measured[k].x[i] - u.x[i], d, 1e-12, 'x'); close(measured[k].y[i] - u.y[i], d, 1e-12, 'y'); }); }
    for (const f of solver.flopSpots().filter(q => measured[q.kind])) {
      const at = [f.ranges[1 - f.ip], f.ranges[f.ip]]; if (Math.min(...at.map(combosIn)) < 0.01) continue;
      averageShares(measured[f.kind], at, f.behind / f.pot).forEach((a, p) => a.forEach((s, i) => {
        const bigBlind = (p === 1 ? f.ip : 1 - f.ip) === 1; // hands the opener never opens don't matter
        if (bigBlind || spot.openRange[i] > 0) assert.ok(s >= -5e-4, `${opener} ${f.kind} ${CLASS_NAMES[i]}: ${s}`);
      }));
    }
  }
});

test('flops are averaged by total EV over total equity', () => {
  const flop = (m, ev, eq) => ({ players: [{ m: [m], ev: [ev], eq: [eq] }] });
  // ratios 2 and 0.5: a plain average would say 1.25
  close(realization([flop(10, 2, 1), flop(10, 4, 8)], [0.5, 0.5], 0)[0], 6 / 9, 1e-12, 'equal weights');
  close(realization([flop(10, 2, 1), flop(10, 4, 8)], [0.75, 0.25], 0)[0], 2.5 / 2.75, 1e-12, 'flop weights');
});

test('a hand is noisy when its result can\'t be explained by its equity on each flop', () => {
  const s = [0.1, 0.35, 0.6, 0.85], share = e => 2 * e * e, results = s.map((e, f) => ({ players: [{ m: all.map(() => 10), eq: all.map(() => 10 * e), ev: all.map(i => 10 * (share(e) + (i === 7 ? (f % 2 ? 0.3 : -0.3) : 0))) }] }));
  const noise = flopNoise(results, s.map(() => 0.25), 0);
  assert.ok(noise[7] > 0.1, `erratic hand: ${noise[7]}`); assert.ok(noise[8] < 0.01, `steady hand: ${noise[8]}`);
  assert.ok(flopNoise(results.slice(0, 1), [1], 0).every(x => x === Infinity));
});

// ---------------- flops and ranges ----------------
test('the flop sample is fixed, nested and looks like all flops', () => {
  for (const n of FLOP_COUNTS) {
    const s = flopSample(n), share = f => s.filter(x => f(x.flop)).reduce((t, x) => t + x.weight, 0);
    assert.equal(new Set(s.map(x => x.flop)).size, n);
    close(share(() => true), 1, 1e-9, 'weights');
    const suits = f => new Set([f[1], f[3], f[5]]).size, ranks = f => new Set([f[0], f[2], f[4]]).size;
    close(share(f => suits(f) === 3), 0.398, 0.02, 'rainbow'); close(share(f => suits(f) === 1), 0.052, 0.02, 'one suit');
    close(share(f => ranks(f) < 3), 0.172, 0.02, 'paired'); close(share(f => f.includes('A')), 0.217, 0.04, 'with an ace');
    assert.deepEqual(flopSample(FLOP_COUNTS.at(-1)).slice(0, n).map(x => x.flop), s.map(x => x.flop), 'smaller samples come first');
  }
});

test('flop ranges put the right player out of position and give unused hands a tiny weight', () => {
  for (const [opener, oop] of [['BTN', 'BB'], ['SB', 'SB']]) {
    const spot = spotFor(opener), s = new PreflopSolver(spot); s.iterate(300);
    const p = s.flopSpots().find(q => q.kind === '3bet'), { ranges: r, combos } = flopRanges(spot, p), bb = oop === 'BB' ? 0 : 1;
    assert.equal(1 - p.ip, oop === 'BB' ? 1 : 0);
    assert.ok(r[bb].every(w => w > 0), 'every big-blind hand is measured');
    r[1 - bb].forEach((w, i) => assert.equal(w > 0, spot.openRange[i] > 0, 'only hands the opener opens'));
    r.forEach((w, k) => assert.ok(combosIn(w) >= combos[k] - 1e-3 && combosIn(w) <= combos[k] * 1.021, 'at most 2% extra'));
    close(p.pot, spot.threeBet * 2 + s.g.dead, 1e-9, 'pot with dead money'); close(p.behind, 100 - spot.threeBet, 1e-9, 'stack behind');
  }
});

test('results belong to one exact setup', () => {
  const a = spotFor('BTN'), key = setupKey(a);
  const sameHands = DEFAULT_RFI.BTN.split(', ').reverse().join(' ');
  assert.equal(setupKey({ ...a, edge: 0.55, openRange: range(sameHands) }), key, 'same hands, other text');
  const wider = Float64Array.from(a.openRange); wider[id('72o')] = 0.5;
  for (const change of [{ antes: 1 }, { stack: 99 }, { open: 2.4 }, { threeBet: 12 }, { fourBet: 26 }, { opener: 'CO' }, { openRange: wider }]) assert.notEqual(setupKey({ ...a, ...change }), key);
});

// ---------------- the whole loop ----------------
test('calibration runs its rounds and reports before, after, error and the last change', async () => {
  const seen = [], rec = await calibrate(spotFor('BTN'), quick, fakeIo({ onProgress: s => seen.push(s) }));
  assert.equal(rec.flopsSolved, 12 * 2 * 2); assert.equal(rec.history.length, 2);
  assert.deepEqual(rec.pots.map(p => [p.kind, p.measured]), [['srp', true], ['3bet', true]]);
  close(rec.change, biggestChange(...rec.history), 1e-12, 'change between the last two rounds');
  for (const m of [rec.before, rec.after]) close(Object.values(m).reduce((a, b) => a + b, 0), 1, 1e-9, 'action shares');
  assert.ok(Object.values(rec.error).every(e => e >= 0 && e < 0.5));
  assert.equal(seen.at(-1).done, seen.at(-1).total);
  // a saved result gives the reported strategy again
  const saved = JSON.parse(JSON.stringify(rec)), s = new PreflopSolver({ ...saved.spot, measured: saved.measured }); s.iterate(quick.iters);
  assert.ok(biggestChange(rootMix(s), rec.after) < 1e-6);
  // after averaging the rounds, the rule for the common shift holds for the model's own ranges
  for (const f of s.flopSpots().filter(q => saved.measured[q.kind])) close(averageY(saved.measured[f.kind].y, [f.ranges[1 - f.ip], f.ranges[f.ip]]), 0, 1e-6, `average y in the ${f.kind}`);
  // the share shown for each hand is the one the final model uses, and it is never below 0
  for (const p of rec.pots) { const f = s.flopSpots().find(q => q.kind === p.kind), want = averageShares(saved.measured[p.kind], [f.ranges[1 - f.ip], f.ranges[f.ip]], f.behind / f.pot);
    p.share.forEach((list, k) => list.forEach((x, i) => { if (k === p.ip || spotFor('BTN').openRange[i] > 0) { close(x, want[k][i], 1e-4, `${p.kind} ${CLASS_NAMES[i]}`); assert.ok(x >= -5e-4, CLASS_NAMES[i]); } })); }
});

test('a stopped run resumes and ends with the same result', async () => {
  const spot = spotFor('SB'), whole = await calibrate(spot, quick, fakeIo());
  const kept = new Map(), stop = new AbortController(); let n = 0;
  const io = { load: k => kept.get(k), save: (k, r) => { kept.set(k, JSON.parse(JSON.stringify(r))); } };
  await assert.rejects(calibrate(spot, quick, fakeIo({ ...io, signal: stop.signal, solveFlop: async j => { if (++n === 30) stop.abort(); return fakeFlop(j); } })));
  assert.equal(kept.size, 29, 'the flop that was running is not kept');
  const rest = await calibrate(spot, quick, fakeIo(io));
  assert.equal(rest.flopsReused, 29);
  assert.deepEqual({ ...rest, flopsReused: 0, flopsSolved: 0 }, { ...whole, flopsReused: 0, flopsSolved: 0 });
  // a different flop count reuses the first round, but never flops solved for other ranges
  const more = await calibrate(spot, { ...quick, flops: 24 }, fakeIo(io));
  assert.equal(more.flopsReused, 24);
});

test('pots that are missing or almost never reached keep the fixed edge', async () => {
  const at40 = await calibrate(spotFor('BTN', { stack: 40 }), { ...quick, rounds: 1 }, fakeIo()); // the big blind never 3-bets small here
  assert.deepEqual(at40.pots.map(p => [p.kind, p.measured]), [['srp', true], ['3bet', false]]);
  assert.equal(at40.measured['3bet'], undefined);
  const short = await calibrate(spotFor('BTN', { stack: 18, threeBet: 11.5, fourBet: 17 }), { ...quick, rounds: 1 }, fakeIo()); // no small 3-bet at all
  assert.deepEqual(short.pots.map(p => p.kind), ['srp']);
});

test('a flop that misses its accuracy target is never used', async () => {
  const kept = [];
  await assert.rejects(calibrate(spotFor('BTN'), quick, fakeIo({ save: k => kept.push(k), solveFlop: async j => ({ ...fakeFlop(j), converged: false }) })), /accuracy/);
  assert.equal(kept.length, 0);
});

test('real solver threads give calibration what it needs', async () => {
  globalThis.Worker = WebWorker;
  const client = new SolverClient();
  try {
    assert.ok(client.threaded);
    const pick = text => Array.from(range(text), x => +x.toFixed(6)), inputs = [pick('AKs, 99, 76s, A5s'), pick('AA, KQs, 88, T9s')];
    // a river-sized job: the same path as a flop, but fast
    const job = { ...flopJob({ kind: 'srp', pot: 5.5, behind: 12, inputs }, 'Kh7d2c', 1) };
    job.cfg = { ...job.cfg, board: [...job.cfg.board, 14, 33] };
    const res = await flopSolver(client, { memLimit: 500, threads: 2 })(job);
    assert.ok(res.converged && res.expl <= 1);
    const [a, b] = res.players, tot = (p, k, r) => p[k].reduce((s, x, i) => s + x * r[i], 0);
    close(tot(a, 'ev', inputs[0]) + tot(b, 'ev', inputs[1]), tot(a, 'm', inputs[0]), 1e-2, 'both EVs add up to the pot');
    close(tot(a, 'eq', inputs[0]) + tot(b, 'eq', inputs[1]), tot(a, 'm', inputs[0]), 1e-2, 'both equities add up to 1');
  } finally { client.dispose(); delete globalThis.Worker; }
});
