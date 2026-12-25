// Solves the six-handed preflop table and writes data/table6.bin and data/three-way.bin.
//   node tools/build_table.mjs [rounds]        (600 rounds take about 5 minutes on 8 cores, 0 only writes three-way.bin)
// 1. Deals random boards for every possible set of three hands, to get equities for pots with three players.
// 2. Solves the table. Flop values use the bonuses in data/table-bonuses.json, measured for the big blind against
//    the button by solving 24 flops of each pot in 3 rounds, and used here for every pair of seats.
// No published charts are used. The same input always gives the same file. Needs about 1 GB of memory.
import { readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { gzipSync } from 'node:zlib';
import { CLASS_COMBOS, CLASS_NAMES, CLASS_SIZE, COMBOS, classIdByName, evalHand } from '../src/engine/poker.js';

const N = 169, DEALS = 400, at = p => new URL('../' + p, import.meta.url);
if (!isMainThread) {
  const { shared, part, parts } = workerData, T = new Float32Array(shared);
  const hand = [new Array(7), new Array(7), new Array(7)], won = [0, 0, 0], used = new Int32Array(52); let stamp = 0;
  const put = (a, b, c, x) => { T[(b * N + c) * N + a] = T[(c * N + b) * N + a] = x; };
  for (let i = part; i < N; i += parts) for (let j = i; j < N; j++) for (let k = j; k < N; k++) {
    let seed = (i * N + j) * N + k + 1, done = 0; won.fill(0);
    const rnd = n => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return Math.floor(((t ^ (t >>> 14)) >>> 0) / 4294967296 * n); };
    const sets = [CLASS_COMBOS[i], CLASS_COMBOS[j], CLASS_COMBOS[k]];
    for (let tries = 0; done < DEALS && tries < DEALS * 40; tries++) {
      stamp++; let clash = false;
      for (let p = 0; p < 3 && !clash; p++) { const c = COMBOS[sets[p][rnd(sets[p].length)]]; if (used[c[0]] === stamp || used[c[1]] === stamp) clash = true; used[c[0]] = used[c[1]] = stamp; hand[p][0] = c[0]; hand[p][1] = c[1]; }
      if (clash) continue;
      for (let b = 2; b < 7;) { const x = rnd(52); if (used[x] !== stamp) { used[x] = stamp; hand[0][b] = hand[1][b] = hand[2][b] = x; b++; } }
      const x = evalHand(hand[0]), y = evalHand(hand[1]), z = evalHand(hand[2]), top = Math.max(x, y, z), share = 1 / ((x === top) + (y === top) + (z === top));
      if (x === top) won[0] += share; if (y === top) won[1] += share; if (z === top) won[2] += share; done++;
    }
    let [x, y, z] = done ? won.map(w => w / done) : [-1, -1, -1];       // -1: these three hands can't be dealt together
    if (done && i === j && j === k) x = y = z = 1 / 3; else if (done && i === j) x = y = (x + y) / 2; else if (done && j === k) y = z = (y + z) / 2;
    put(i, j, k, x); put(j, i, k, y); put(k, i, j, z);
  }
  parentPort.postMessage('done');
} else {
  const { setEquityTable } = await import('../src/engine/pushfold.js'), { SEATS, encodeTable } = await import('../src/engine/table.js'), { TableSolver, encodeThree } = await import('../src/engine/table-solver.js');
  setEquityTable(JSON.parse(readFileSync(at('data/equity169.json'), 'utf8')));
  const rounds = +(process.argv[2] ?? 600), t0 = performance.now(), secs = () => ((performance.now() - t0) / 1000).toFixed(0) + ' s', shared = new SharedArrayBuffer(4 * N ** 3), parts = Math.max(1, availableParallelism() - 2);
  await Promise.all(Array.from({ length: parts }, (_, part) => new Promise((ok, no) => { const w = new Worker(new URL(import.meta.url), { workerData: { shared, part, parts } }); w.on('error', no); w.on('exit', ok); })));
  const three = gzipSync(encodeThree(new Float32Array(shared)), { level: 9 }); writeFileSync(at('data/three-way.bin'), three);
  console.log(`three-player equities: ${secs()}, ${(three.length / 1e6).toFixed(2)} MB`); if (!rounds) process.exit();
  const { srp, '3bet': threeBet } = JSON.parse(readFileSync(at('data/table-bonuses.json'), 'utf8')), s = new TableSolver({ measured: { srp, '3bet': threeBet }, three: new Float32Array(shared) });
  const show = (n, a) => { const r = s.r[n.ver[n.player]]; let w = 0, x = 0; for (let h = 0; h < N; h++) { w += r[h] * CLASS_SIZE[h]; x += r[h] * CLASS_SIZE[h] * n.now[a * N + h]; } return (100 * x / w).toFixed(1); };
  for (let done = 0; done < rounds;) {
    const k = Math.min(rounds - done, Math.ceil(rounds / 4)); s.iterate(k); done += k; const c = s.check(), opens = []; for (let n = s.t.root; opens.length < 5; n = n.children[0]) opens.push(show(n, 1));
    console.log(`${done} rounds, ${secs()}: opens ${opens.join(' / ')} | could still gain ${c.gain.map(x => x.toFixed(4)).join(' ')} bb | EV ${c.ev.map(x => x.toFixed(2)).join(' ')}, sum ${c.ev.reduce((a, b) => a + b, 0).toFixed(3)}`);
  }
  const out = gzipSync(encodeTable(s.t, n => n.now), { level: 9 }); writeFileSync(at('data/table6.bin'), out); // compressed: the page unpacks it
  const ace = classIdByName('AA'); console.log(`${SEATS.join('/')}: ${s.t.nodes.length} decisions, ${(out.length / 1e6).toFixed(1)} MB. ${CLASS_NAMES[ace]} opens under the gun ${(100 * s.t.root.now[N + ace]).toFixed(0)}%`);
}
