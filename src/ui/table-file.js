// Loads the solved six-player preflop table (data/table6.bin) once, for every page that needs it, and has the answers to a raise of an
// unusual size worked out.
import { buildTable, decodeTable } from '../engine/table.js';

export async function load(name) { const r = await fetch(new URL('../../data/' + name, import.meta.url)); if (!r.ok) throw new Error('Check your connection and reload the page.'); return r; }
export async function unpack(r) {                        // some servers unpack the file themselves
  const bytes = new Uint8Array(await r.arrayBuffer());
  return bytes[0] === 0x1f && bytes[1] === 0x8b ? new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()) : bytes;
}
let loading = null;
export const loadTable = () => (loading ??= load('table6.bin').then(unpack).then(bytes => decodeTable(buildTable(), bytes)).catch(e => { loading = null; throw e; })); // after an error the next call tries again

// Fills in the answers of a part of the table (see raiseTree). Only one at a time: a new one, or stopRaise, ends the last.
let thread = null, end = null;
export const stopRaise = () => end?.();
export function answerRaise({ t, job }, onPart) {
  stopRaise();
  return new Promise((ok, no) => {
    const w = thread ??= new Worker(new URL('../solver/table-worker.js', import.meta.url), { type: 'module' }), drop = () => { w.terminate(); thread = end = null; };
    end = drop;
    w.onerror = e => { e.preventDefault?.(); drop(); no(new Error('The thread that works this out stopped or could not load.')); };
    w.onmessage = ({ data: m }) => { if (m.part != null) { onPart(m.part); return; } end = null; if (m.error) no(new Error(m.error)); else ok(decodeTable(t, m.out)); };
    w.postMessage(job);
  });
}
