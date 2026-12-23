// Preflop page, main view: go round the table, pick an action for each player and see how every hand should play.
// The ranges come from data/table6.bin (see engine/table.js), so nothing is solved here.
import { CLASS_NAMES, CLASS_SIZE } from '../engine/poker.js';
import { postflopSpot } from '../engine/preflop.js';
import { POST, SEATS, STACK, buildTable, chance, decodeTable, rangesAt } from '../engine/table.js';
import { $, $$, actionColors, combosOf, drawGrid, esc, num, pct } from './common.js';
import { openFlop } from './solver.js';
import { local } from '../storage.js';

const RARE = 0.005;                    // an action taken less often than this is called rare
let table = null, loading = null, path = [], pinned = null, hover = null;

export function initTable() {
  const adv = $('#pfAdvanced'); adv.open = local.get('preflopAdvanced', false);
  adv.ontoggle = () => local.set('preflopAdvanced', adv.open);
  $('#tbNew').onclick = () => go([]);
  $('#tbBack').onclick = () => go(path.slice(0, -1));
  const show = () => { if (location.hash === '#preflop') load(); };
  addEventListener('hashchange', show); show();
}
async function load() {
  if (table) return;
  try { await (loading ??= fetchTable()); go([]); }
  catch (e) { loading = null; $('#tbWho').textContent = `The preflop ranges could not be loaded. ${e.message}`; }
}
async function fetchTable() {
  const r = await fetch('data/table6.bin'); if (!r.ok) throw new Error('Check your connection and reload the page.');
  let bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  table = decodeTable(buildTable(), bytes);
}

const here = () => (path.length ? path.at(-1).n.children[path.at(-1).a] : table.root);
function go(next) { path = next; pinned = hover = null; draw(); }
const act = a => go([...path, { n: here(), a }]);
// How often each action is taken, by a player with this range
const mix = (n, range) => { const w = combosOf(range); return n.actions.map((_, a) => (w ? range.reduce((s, x, h) => s + x * CLASS_SIZE[h] * chance(n, a, h), 0) / w : 0)); };
// Seats that act next if everyone folds until then: seat -> path
function ahead(x) {
  const out = {}; let p = path;
  for (let n = x; n.type === 'node'; n = n.children[0]) { if (n !== x) out[n.player] ??= p; p = [...p, { n, a: 0 }]; }
  return out;
}

function draw() {
  const x = here(), end = x.type !== 'node', next = ahead(x);
  $('#tbBack').disabled = $('#tbNew').disabled = !path.length;
  $('#tbSeats').innerHTML = SEATS.map((s, p) => {
    const last = path.findLast(q => q.n.player === p), turn = !end && x.player === p, out = last?.n.actions[last.a].kind === 'fold';
    const say = turn ? 'Your choice' : last ? last.n.actions[last.a].label : p === 4 ? 'Small blind' : p === 5 ? 'Big blind' : 'Waiting', col = last && !turn ? actionColors(last.n.actions)[last.a] : 'transparent';
    const does = turn ? `${s} to act` : next[p] ? `Fold round to ${s}` : last ? `Go back to ${s}'s decision` : s;
    return `<button type="button" class="seat${turn ? ' turn' : ''}${out ? ' out' : ''}" data-p="${p}" title="${does}" aria-label="${does}" ${turn ? 'aria-current="step"' : ''} ${turn || next[p] || last ? '' : 'disabled'}><b>${s}</b><span><i style="background:${col}"></i>${esc(say)}</span><small>${x.c[p] ? num(x.c[p], 1) + ' bb in' : '&nbsp;'}</small></button>`;
  }).join('');
  $$('.seat', $('#tbSeats')).forEach(b => b.onclick = () => {
    const p = +b.dataset.p; if (next[p]) return go(next[p]);
    const k = path.findLastIndex(q => q.n.player === p); if (k >= 0 && (end || x.player !== p)) go(path.slice(0, k));
  });
  $('#tbCrumb').innerHTML = path.length ? path.map((q, i) => `${i ? '<span class="mute">›</span>' : ''}<button type="button" data-i="${i}" title="Go back to this decision">${SEATS[q.n.player]} ${esc(q.n.actions[q.a].label)}</button>`).join('') : '<span class="mute">Nobody has acted yet. Pick an action for UTG, or click a seat to fold round to it.</span>';
  $$('#tbCrumb button').forEach(b => b.onclick = () => go(path.slice(0, +b.dataset.i)));
  $('#tbPlay').hidden = end; $('#tbEnd').hidden = !end;
  // A line is rare if someone almost never takes that action with the range they have
  const ranges = rangesAt(x); let rare = false;
  for (const q of path) if (mix(q.n, rangesAt(q.n)[q.n.player])[q.a] < RARE) rare = true;
  $('#tbRare').hidden = !rare;
  if (end) drawEnd(x, ranges); else drawNode(x, ranges[x.player]);
}

function drawNode(n, range) {
  const who = SEATS[n.player], cols = actionColors(n.actions), total = combosOf(range), lost = total < 0.5; // lost: nobody gets here, so show what every hand would do
  const w = lost ? new Float64Array(169).fill(1) : range, freq = mix(n, w);
  $('#tbActs').innerHTML = n.actions.map((a, i) => `<button type="button" class="act" data-a="${i}" style="background:${cols[i]}">${esc(a.label)}<small>${pct(freq[i])} ›</small></button>`).join('');
  $$('#tbActs .act').forEach(b => b.onclick = () => act(+b.dataset.a));
  $('#tbBar').innerHTML = freq.map((f, i) => `<span style="width:${f * 100}%;background:${cols[i]}"></span>`).join('');
  $('#tbWho').innerHTML = `<b style="color:var(--ink)">${who} to act</b> · pot ${num(n.pot, 1)} bb${lost ? ' · showing every hand' : total < 1325 ? ` · ${who} has ${pct(total / 1326, total < 66 ? 1 : 0)} of hands here` : ''}${n.full ? ' · three players are already in, so calling is not possible' : ''}`;
  const grid = () => drawGrid($('#tbGrid'), h => (w[h] < 0.005 ? { segs: [], fill: 0, dim: true, ring: h === pinned } : { segs: n.actions.map((_, a) => [cols[a], chance(n, a, h)]), fill: Math.min(1, w[h]) * 0.85 + 0.15, ring: h === pinned }), {
    onHover: h => { hover = h; if (pinned == null) detail(); }, onClick: h => { pinned = pinned === h ? null : h; grid(); detail(); } });
  const detail = () => {
    const h = pinned ?? hover;
    if (h == null) { $('#tbDetail').innerHTML = `<h2>How to read this</h2><p class="mute small">Each square is one starting hand. The colours show what ${who} should do with it: a square with two colours is played both ways.</p><p class="mute small"><b>s</b> means both cards have the same suit, <b>o</b> means different suits. Dark squares are hands ${who} no longer has.</p><p class="mute small">Point at a hand to see its numbers. Click it to keep it there.</p>`; return; }
    const p = n.actions.map((_, a) => chance(n, a, h)), top = p.indexOf(Math.max(...p));
    $('#tbDetail').innerHTML = `<div class="row between"><h2>${CLASS_NAMES[h]}</h2><span class="mute small">${pinned != null ? 'kept' : ''}</span></div>` + (w[h] < 0.005 ? `<p class="mute small">${who} doesn't have this hand here.</p>`
      : `<p style="margin:10px 0">${p[top] > 0.95 ? `${esc(n.actions[top].label)}.` : `Mostly ${esc(n.actions[top].label.toLowerCase())}, sometimes something else.`}</p><table><thead><tr><th>Action</th><th>How often</th></tr></thead><tbody>${n.actions.map((a, i) => `<tr><td><i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${cols[i]};margin-right:6px"></i>${esc(a.label)}</td><td>${pct(p[i], 0)}</td></tr>`).join('')}</tbody></table>`);
  };
  $('#tbLegend').innerHTML = n.actions.map((a, i) => `<span><i style="background:${cols[i]}"></i>${esc(a.label)}</span>`).join('');
  grid(); detail();
}

function drawEnd(e, ranges) {
  const names = e.alive.map(p => SEATS[p]), list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0], el = $('#tbEnd');
  const [title, text] = e.type === 'win' ? [`${list} wins the pot`, `Everyone else folded. The pot was ${num(e.pot, 1)} bb.`]
    : e.type === 'flop' ? [`${list} see the flop`, `The pot is ${num(e.pot, 1)} bb, and each player has ${num(STACK - e.c[e.alive[0]], 1)} bb behind. These are the hands they get here with:`]
    : [`${list} are all-in`, `The pot is ${num(e.pot, 1)} bb, and the cards decide. These are the hands they get here with:`];
  const spot = e.type === 'flop' && e.alive.length === 2 ? postflopSpot({ pot: e.pot, behind: STACK - e.c[e.alive[0]], ranges: e.alive.map(p => ranges[p]), ip: POST[e.alive[1]] > POST[e.alive[0]] ? 1 : 0 }) : null, ok = spot?.oop && spot.ip;
  el.innerHTML = `<h2>${title}</h2><p class="mute">${text}</p>${e.type === 'win' ? '' : `<div class="tb-ranges">${e.alive.map(p => `<div><b>${SEATS[p]}</b> <span class="mute small">${pct(combosOf(ranges[p]) / 1326)} of hands</span><div class="mg" data-p="${p}"></div></div>`).join('')}</div>`}
    <div class="row" style="margin-top:16px">${ok ? '<button type="button" class="primary" id="tbSolve">Open in the Postflop solver</button>' : ''}<button type="button" class="${ok ? 'ghost' : 'primary'}" id="tbAgain">New hand</button><span class="err" role="alert"></span></div>
    ${e.type !== 'flop' || ok ? '' : `<p class="mute small">${e.alive.length > 2 ? 'The postflop solver works with two players, so this pot can\'t be opened there.' : 'Too few hands get here to study this pot.'}</p>`}`;
  $$('.mg', el).forEach(m => { const w = ranges[+m.dataset.p]; drawGrid(m, h => ({ segs: [['var(--call)', 1]], fill: w[h], dim: w[h] < 0.005 })); });
  $('#tbAgain').onclick = () => go([]);
  if (ok) $('#tbSolve').onclick = () => { $('.err', el).textContent = openFlop(spot, e.level, `Ranges from the Preflop page: ${names.join(' vs ')}. Pick a flop, then press Solve.`); };
}
