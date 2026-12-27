// Solves every hand where the first player to come in limps (calls 1 bb), and writes data/limps-weak.bin and data/limps-all.bin.
//   node tools/build_limps.mjs [rounds]        (4000 rounds take about 5 minutes on 8 cores)
// One solve for each of the five seats that can limp and each kind of limper (see LIMPERS), by the same rules and with the same data as the preflop table, which has to be
// there already (tools/build_table.mjs): it says which hands the seats before the limper fold. The same input always gives the same file.
import { readFileSync, writeFileSync } from 'node:fs';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { gunzipSync, gzipSync } from 'node:zlib';
import { CLASS_SIZE } from '../src/engine/poker.js';
import { setEquityTable } from '../src/engine/pushfold.js';
import { LIMP, LIMPERS, SEATS, buildTable, decodeTable, encodeTable, limpTree, rangesAt, weakLimps } from '../src/engine/table.js';
import { TableSolver, decodeThree } from '../src/engine/table-solver.js';

const N = 169, at = p => new URL('../' + p, import.meta.url), read = p => readFileSync(at(p)), json = p => JSON.parse(readFileSync(at(p), 'utf8')), unzip = p => new Uint8Array(gunzipSync(read(p)));
if (!isMainThread) {
  const { kind, seat, rounds } = workerData; setEquityTable(json('data/equity169.json'));
  const { srp, '3bet': threeBet } = json('data/table-bonuses.json'), table = decodeTable(buildTable(), unzip('data/table6.bin')), spot = limpTree(table, seat).root.as;
  const s = new TableSolver({ measured: { srp, '3bet': threeBet }, three: decodeThree(unzip('data/three-way.bin')), typed: { at: spot, to: LIMP }, start: rangesAt(spot), fixed: kind === 'weak' ? weakLimps(table) : null, quick: true });
  const show = (n, a) => { const r = s.r[n.ver[n.player]]; let w = 0, x = 0; for (let h = 0; h < N; h++) { w += r[h] * CLASS_SIZE[h]; x += r[h] * CLASS_SIZE[h] * n.now[a * N + h]; } return (100 * x / w).toFixed(1); };
  for (let done = 0; done < rounds;) {
    const k = Math.min(rounds - done, Math.ceil(rounds / 4)); s.iterate(k); done += k; const c = s.check(), next = []; for (let n = s.t.root.children[1]; n.type === 'node'; n = n.children[0]) next.push(`${SEATS[n.player]} ${n.actions.map((_, a) => show(n, a)).join('/')}`);
    parentPort.postMessage({ log: `${kind} ${SEATS[seat]}, ${done} rounds: limps ${show(s.t.root, 1)}% | then ${next.join(' | ')} | could still gain ${Math.max(...c.gain).toFixed(4)} bb` });
  }
  const from = s.t.root.children[1].id, out = encodeTable({ nodes: [s.t.root, ...s.t.nodes.slice(from)] }, n => n.now); parentPort.postMessage({ out });
} else {
  const rounds = +(process.argv[2] ?? 4000), t0 = performance.now(), secs = () => ((performance.now() - t0) / 1000).toFixed(0) + ' s';
  const solve = kind => Promise.all([0, 1, 2, 3, 4].map(seat => new Promise((ok, no) => { const w = new Worker(new URL(import.meta.url), { workerData: { kind, seat, rounds } }); w.on('error', no); w.on('message', m => (m.log ? console.log(`${secs()}: ${m.log}`) : ok(m.out))); })));
  await Promise.all(LIMPERS.map(async kind => {
    const parts = await solve(kind), all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
    const out = gzipSync(all, { level: 9 }); writeFileSync(at(`data/limps-${kind}.bin`), out); console.log(`${secs()}: data/limps-${kind}.bin, ${(out.length / 1e6).toFixed(2)} MB`);
  }));
}
