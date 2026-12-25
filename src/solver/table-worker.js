// Works out the answers to a preflop raise of an unusual size, in a thread of its own (see raiseTree in engine/table-solver.js).
import { setEquityTable } from '../engine/pushfold.js';
import { decodeThree, solveRaise } from '../engine/table-solver.js';
import { load, unpack } from '../ui/table-file.js';

let data = null;                                         // loaded once, and only when somebody types a size
async function loadData() {
  const [flat, { srp, '3bet': threeBet }, three] = await Promise.all([load('equity169.json').then(r => r.json()), load('table-bonuses.json').then(r => r.json()), load('three-way.bin').then(unpack)]);
  setEquityTable(flat); return { measured: { srp, '3bet': threeBet }, three: decodeThree(three) };
}
onmessage = async e => {
  try {
    data ??= await loadData(); let last = 0;
    const out = solveRaise(e.data, data, part => { const now = performance.now(); if (now - last > 100) { last = now; postMessage({ part }); } });
    postMessage({ out }, [out.buffer]);
  } catch (err) { postMessage({ error: err?.message || String(err) }); }
};
