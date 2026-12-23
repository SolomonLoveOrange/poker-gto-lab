// Loads the solved six-player preflop table (data/table6.bin) once, for every page that needs it.
import { buildTable, decodeTable } from '../engine/table.js';

let loading = null;
export const loadTable = () => (loading ??= read().catch(e => { loading = null; throw e; }));   // after an error the next call tries again
async function read() {
  const r = await fetch('data/table6.bin'); if (!r.ok) throw new Error('Check your connection and reload the page.');
  let bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  return decodeTable(buildTable(), bytes);
}
