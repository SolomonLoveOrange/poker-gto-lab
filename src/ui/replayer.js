// Street-by-street replay of one parsed hand (from engine/hand-history.js parseHand).
import { $, esc, cardHTML } from './common.js';

const VERB = { fold: 'folds', check: 'checks', call: 'calls', bet: 'bets', raise: 'raises to' };
const fmt = x => (Math.round(x * 10) / 10).toString();

export function buildSteps(h) {
  const bbv = h.bb || 1, toBB = x => x / bbv;
  const st = { stack: {}, bet: {}, pot: 0, folded: [], boardN: 0, label: '', actor: null, shown: false, won: {} };
  for (const s of h.seats) { const p = h.players[s.name]; st.stack[s.name] = toBB(s.stack - p.ante); st.bet[s.name] = 0; st.pot += toBB(p.ante); }
  const snap = () => steps.push(JSON.parse(JSON.stringify(st)));
  const steps = [], streets = [];
  const sweep = () => { for (const n in st.bet) { st.pot += st.bet[n]; st.bet[n] = 0; } };
  for (const a of h.actions.filter(a => a.post)) { const v = toBB(a.amt); st.bet[a.name] += v; st.stack[a.name] -= v; }
  st.label = 'Blinds posted'; snap();
  let street = 'pre';
  const boardFor = { flop: 3, turn: 4, river: 5 };
  for (const a of h.actions.filter(a => !a.post && a.street !== 'show')) {
    if (a.street !== street) {
      street = a.street; sweep(); st.boardN = Math.min(h.board.length, boardFor[street] || st.boardN); st.actor = null;
      streets.push({ street, board: h.board.slice(0, st.boardN), pot: st.pot, stack: { ...st.stack }, active: h.seats.map(x => x.name).filter(n => !st.folded.includes(n)) });
      st.label = street[0].toUpperCase() + street.slice(1); snap();
    }
    const n = a.name; if (!(n in st.stack)) continue;
    let add = 0;
    if (a.act === 'call' || a.act === 'bet') add = toBB(a.amt);
    else if (a.act === 'raise') add = toBB(a.to) - st.bet[n];
    else if (a.act === 'fold') st.folded.push(n);
    st.bet[n] += add; st.stack[n] -= add; st.actor = n;
    const amount = a.act === 'raise' ? ` ${fmt(toBB(a.to))} bb` : add ? ` ${fmt(add)} bb` : '';
    st.label = `${h.pos[n] || ''} ${n === h.hero ? '(you)' : ''} ${VERB[a.act] || a.act}${amount}${a.allin ? ' · all-in' : ''}`.replace(/\s+/g, ' ').trim();
    snap();
  }
  // end of the hand: unmatched bets go back, the board is run out, the pot is paid
  for (const [n, r] of Object.entries(h.returned)) if (n in st.bet) { const v = Math.min(toBB(r), st.bet[n]); st.bet[n] -= v; st.stack[n] += v; }
  sweep(); st.boardN = h.board.length; st.actor = null; st.shown = true;
  const winners = Object.entries(h.collected);
  for (const [n, c] of winners) if (n in st.stack) { st.stack[n] += toBB(c); st.won[n] = toBB(c); }
  st.pot = 0;
  steps.streets = streets;
  st.label = winners.length ? winners.map(([n, c]) => `${h.pos[n] || n}${n === h.hero ? ' (you)' : ''} wins ${fmt(toBB(c))} bb`).join(' · ') : 'Hand over';
  snap();
  return steps;
}

export function mountReplayer(el, h, { onAsk, onSolve } = {}) {
  const steps = buildSteps(h);
  let i = 0;
  const seats = h.seats.map(s => s.seat);
  const nSeats = Math.max(h.maxSeats || 0, ...seats, seats.length);
  const heroSeat = h.players[h.hero].seat;
  const btnName = Object.keys(h.pos).find(n => h.pos[n] === 'BTN') || Object.keys(h.pos).find(n => h.pos[n] === 'SB');
  const place = seat => {
    const k = ((seat - heroSeat) % nSeats + nSeats) % nSeats;
    const th = Math.PI / 2 + (k * 2 * Math.PI) / nSeats;
    return { x: 50 + 41 * Math.cos(th), y: 50 + 38 * Math.sin(th) };
  };
  el.innerHTML = `<div class="rp"><div class="rp-table"></div>
    <div class="rp-bar"><button type="button" class="ghost sm" data-go="first" aria-label="First step">⏮</button><button type="button" class="ghost sm" data-go="prev" aria-label="Previous step">◀</button>
    <span class="rp-label"></span><button type="button" class="ghost sm" data-go="next" aria-label="Next step">▶</button><button type="button" class="ghost sm" data-go="last" aria-label="Last step">⏭</button></div>
    <div class="row between" style="margin-top:10px"><span class="mute small rp-count"></span>${onAsk ? '<button type="button" class="ghost sm" data-ask>Ask the AI coach about this hand</button>' : ''}</div>
    ${onSolve ? `<div class="row" style="margin-top:8px">${steps.streets.filter(x => x.active.length === 2 && x.active.includes(h.hero)).map((x, i) => `<button type="button" class="ghost sm" data-solve="${steps.streets.indexOf(x)}">Solve the ${x.street}</button>`).join('') || '<span class="mute small">The solver needs a heads-up flop, turn or river; this hand had none.</span>'}</div>` : ''}</div>`;
  const tbl = $('.rp-table', el), label = $('.rp-label', el), count = $('.rp-count', el);
  const draw = () => {
    const s = steps[i];
    const seatsHTML = h.seats.map(({ seat, name }) => {
      const p = place(seat), out = s.folded.includes(name), me = name === h.hero;
      const cards = me ? h.heroCards : (s.shown && h.shown[name]) || null;
      const cardsHTML = out && !me ? '' : cards ? cards.map(c => cardHTML(c, 'sm')).join('') : cardHTML(null, 'sm') + cardHTML(null, 'sm');
      const bx = 50 + (p.x - 50) * 0.58, by = 50 + (p.y - 50) * 0.55;
      return `<div class="rp-seat${out ? ' out' : ''}${s.actor === name ? ' act' : ''}${me ? ' me' : ''}" style="left:${p.x}%;top:${p.y}%">
          <div class="rp-cards">${cardsHTML}</div>
          <div class="rp-info"><b>${esc(h.pos[name] || '')}</b> <span>${esc(me ? 'You' : name)}</span><em>${fmt(Math.max(0, s.stack[name]))} bb</em>${s.won[name] ? `<em class="pos">+${fmt(s.won[name])}</em>` : ''}</div>
          ${name === btnName ? '<span class="rp-btn">D</span>' : ''}
        </div>${s.bet[name] > 0.001 ? `<div class="rp-bet" style="left:${bx}%;top:${by}%">${fmt(s.bet[name])}</div>` : ''}`;
    }).join('');
    tbl.innerHTML = `<div class="rp-felt"><div class="rp-mid"><div>${h.board.slice(0, s.boardN).map(c => cardHTML(c)).join('')}</div><span>${s.pot > 0.001 ? `Pot ${fmt(s.pot)} bb` : ''}</span></div></div>${seatsHTML}`;
    label.textContent = s.label;
    count.textContent = `Step ${i + 1} of ${steps.length} · use ← → keys`;
  };
  el.onclick = e => {
    const b = e.target.closest('[data-go]');
    if (b) { const g = b.dataset.go; i = g === 'first' ? 0 : g === 'last' ? steps.length - 1 : Math.max(0, Math.min(steps.length - 1, i + (g === 'next' ? 1 : -1))); draw(); }
    if (e.target.closest('[data-ask]')) onAsk(h);
    const sv = e.target.closest('[data-solve]');
    if (sv) onSolve(h, steps.streets[+sv.dataset.solve]);
  };
  el.tabIndex = -1;
  el._key = e => {
    if (e.target.closest('input,textarea,select')) return;
    if (e.key === 'ArrowRight') { i = Math.min(steps.length - 1, i + 1); draw(); e.preventDefault(); }
    if (e.key === 'ArrowLeft') { i = Math.max(0, i - 1); draw(); e.preventDefault(); }
  };
  draw();
}
