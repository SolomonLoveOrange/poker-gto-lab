// Hand history parser + stats for No-Limit Hold'em (PokerStars and GGPoker text formats).
import { parseCard, classOf, CLASS_NAMES } from './poker.js';

const NUM = '[$€£]?[\\d,]*\\.?\\d+';
const num = s => parseFloat(String(s).replace(/[$€£,]/g, ''));
const POS_FROM_END = ['CO', 'HJ', 'LJ'];

export function splitHands(text) {
  return text.replace(/\r/g, '').split(/\n(?=[^\n]*(?:PokerStars|Poker|GGPoker)[^\n]*Hand #)/)
    .map(s => s.trim()).filter(s => /Hand #/.test(s));
}

export function parseHand(txt) {
  const lines = txt.split('\n').map(l => l.trim()).filter(Boolean);
  const head = lines[0];
  if (!/Hold'?em/i.test(head) || !/No ?Limit/i.test(head)) return { skip: 'not NLHE' };
  const bl = head.match(new RegExp(`\\((${NUM})\\/(${NUM})`));
  if (!bl) return { skip: 'no blinds' };
  const h = {
    id: (head.match(/Hand #\s*([A-Za-z0-9-]+)/) || [])[1] || '?',
    tourney: /Tournament|Level/i.test(head), sb: num(bl[1]), bb: num(bl[2]),
    date: (head.match(/(\d{4}\/\d{2}\/\d{2})/) || [])[1] || '',
    seats: [], players: {}, actions: [], board: [], hero: null, heroCards: null,
    collected: {}, returned: {}, showdown: false, shown: {}, text: txt, maxSeats: 0,
  };
  const tbl = lines.find(l => /^Table /.test(l)) || '';
  const btn = +(tbl.match(/Seat #(\d+) is the button/) || [])[1];
  h.maxSeats = +(tbl.match(/(\d+)-max/) || [])[1] || 0;
  let street = 'pre', seen = false;
  for (const l of lines.slice(1)) {
    let m;
    if (!seen && (m = l.match(new RegExp(`^Seat (\\d+): (.+?) \\((${NUM}) in chips`)))) {
      if (/sitting out/i.test(l)) continue;
      h.seats.push({ seat: +m[1], name: m[2], stack: num(m[3]) });
      h.players[m[2]] = { seat: +m[1], stack: num(m[3]), inv: 0, ante: 0 };
      continue;
    }
    if (/^\*\*\* HOLE CARDS/.test(l)) { seen = true; continue; }
    if ((m = l.match(/^\*\*\* (FLOP|TURN|RIVER) \*\*\*(.*)$/))) {
      street = m[1].toLowerCase();
      const cards = [...m[2].matchAll(/([2-9TJQKA][cdhs])/g)].map(x => x[1]);
      h.board = cards; continue;
    }
    if (/^\*\*\* SHOW ?DOWN/.test(l)) { h.showdown = true; street = 'show'; continue; }
    if (/^\*\*\* SUMMARY/.test(l)) { street = 'summary'; continue; }
    if (street === 'summary') {
      if ((m = l.match(new RegExp(`Rake (${NUM})`)))) h.rake = num(m[1]);
      continue;
    }
    if ((m = l.match(/^Dealt to (.+?) \[([2-9TJQKA][cdhs]) ([2-9TJQKA][cdhs])\]/))) { h.hero = m[1]; h.heroCards = [m[2], m[3]]; continue; }
    if ((m = l.match(new RegExp(`^(.+?): posts (small blind|big blind|the ante|ante|straddle|small & big blinds) (${NUM})`)))) {
      const p = h.players[m[1]]; if (!p) continue;
      const kind = m[2], amt = num(m[3]);
      if (/ante/.test(kind)) { p.ante += amt; p.inv += amt; }
      else h.actions.push({ street: 'pre', name: m[1], act: kind === 'small blind' ? 'sb' : kind === 'big blind' ? 'bb' : 'post', amt, post: true });
      continue;
    }
    if ((m = l.match(new RegExp(`^(.+?): (folds|checks|calls|bets|raises)(?: (${NUM}))?(?: to (${NUM}))?( and is all-in)?`)))) {
      if (!h.players[m[1]]) continue;
      h.actions.push({ street, name: m[1], act: m[2].replace(/s$/, ''), amt: m[3] ? num(m[3]) : 0, to: m[4] ? num(m[4]) : 0, allin: !!m[5] });
      continue;
    }
    if ((m = l.match(new RegExp(`^Uncalled bet \\((${NUM})\\) returned to (.+)$`)))) { h.returned[m[2]] = (h.returned[m[2]] || 0) + num(m[1]); continue; }
    if ((m = l.match(new RegExp(`^(.+?) collected (${NUM}) from`)))) { h.collected[m[1]] = (h.collected[m[1]] || 0) + num(m[2]); continue; }
    if ((m = l.match(/^(.+?): shows \[([^\]]+)\]/))) { h.shown[m[1]] = m[2].split(' '); continue; }
  }
  if (!h.hero || !h.players[h.hero]) return { skip: 'no hero cards' };
  // money put in per player, by street (a raise "to" X sets the street total)
  const streetTot = {};
  for (const a of h.actions) {
    const p = h.players[a.name]; if (!p) continue;
    const k = a.street + '|' + a.name;
    const cur = streetTot[k] || 0;
    let add = 0;
    if (a.post || a.act === 'call' || a.act === 'bet') add = a.amt;
    else if (a.act === 'raise') add = a.to - cur;
    streetTot[k] = cur + add; p.inv += add;
  }
  // a showdown happened when two or more players never folded (GG prints a SHOWDOWN header anyway)
  const folders = new Set(h.actions.filter(a => a.act === 'fold').map(a => a.name));
  h.showdown = h.seats.filter(s => !folders.has(s.name)).length >= 2;
  for (const [n, r] of Object.entries(h.returned)) if (h.players[n]) h.players[n].inv -= r;
  for (const p of Object.values(h.players)) p.net = -p.inv;
  for (const [n, c] of Object.entries(h.collected)) if (h.players[n]) h.players[n].net += c;
  assignPositions(h, btn);
  return h;
}

function assignPositions(h, btn) {
  const seats = h.seats.map(s => s.seat).sort((a, b) => a - b);
  const n = seats.length;
  const sbName = (h.actions.find(a => a.act === 'sb') || {}).name;
  const bbName = (h.actions.find(a => a.act === 'bb') || {}).name;
  const bySeat = Object.fromEntries(h.seats.map(s => [s.seat, s.name]));
  // clockwise from the seat after the button; the button is last
  let start = seats.findIndex(s => s > btn); if (start < 0) start = 0;
  const order = seats.slice(start).concat(seats.slice(0, start)).map(s => bySeat[s]);
  const pos = {};
  if (n === 2) {
    // heads-up: the button posts the small blind
    pos[sbName || order[1]] = 'SB'; pos[bbName || order[0]] = 'BB';
  } else {
    const btnName = order[n - 1];
    pos[btnName] = 'BTN';
    if (sbName) pos[sbName] = 'SB';
    if (bbName) pos[bbName] = 'BB';
    const rest = order.filter(x => !pos[x]);
    const k = rest.length;
    rest.forEach((name, i) => {
      const fromEnd = k - 1 - i;
      if (k >= 3 && i === 0) pos[name] = 'UTG';
      else if (fromEnd < POS_FROM_END.length && !(k === 3 && fromEnd === 2)) pos[name] = POS_FROM_END[fromEnd];
      else pos[name] = 'UTG+' + i;
    });
  }
  h.pos = pos;
  h.heroPos = pos[h.hero];
  h.nPlayers = n;
}

// ---------------- per-hand facts about the hero ----------------
export function heroFacts(h) {
  const H = h.hero, bb = h.bb, A = h.actions.filter(a => !a.post);
  const pre = A.filter(a => a.street === 'pre');
  const f = {
    id: h.id, pos: h.heroPos, cards: h.heroCards, cls: classOf(parseCard(h.heroCards[0]), parseCard(h.heroCards[1])),
    net: h.players[H].net / bb, tourney: h.tourney, nPlayers: h.nPlayers,
    vpip: false, pfr: false, threeBetOpp: false, threeBet: false, f3Opp: false, f3: false,
    stealOpp: false, steal: false, cbetOpp: false, cbet: false, fcbOpp: false, fcb: false,
    sawFlop: false, wtsd: false, wsd: false, firstIn: false, firstAction: null, limpersBefore: 0,
  };
  f.clsName = CLASS_NAMES[f.cls];
  // effective stack vs the biggest other stack, in bb
  const others = h.seats.filter(s => s.name !== H).map(s => s.stack - h.players[s.name].ante);
  f.eff = Math.min(h.players[H].stack - h.players[H].ante, Math.max(...others)) / bb;
  f.dead = Object.values(h.players).reduce((s, p) => s + p.ante, 0) / bb;
  // preflop walk
  let raises = 0, heroActed = false, lastRaiser = null, heroOpened = false;
  for (const a of pre) {
    const isHero = a.name === H;
    if (isHero && !heroActed) {
      heroActed = true;
      f.firstAction = a.act;
      f.firstIn = raises === 0 && f.limpersBefore === 0;
      f.raisesBefore = raises;
      if (a.act === 'raise' && a.to) f.openTo = a.to / bb;
      f.allinFirst = a.allin || (a.act === 'raise' && a.to / bb >= f.eff * 0.7);
      if (raises === 1) { f.threeBetOpp = true; f.threeBet = a.act === 'raise'; }
      if (f.firstIn && ['CO', 'BTN', 'SB'].includes(f.pos)) { f.stealOpp = true; f.steal = a.act === 'raise'; }
      if (f.firstIn && a.act === 'raise') heroOpened = true;
    } else if (isHero && heroOpened && raises === 2 && !f.f3Opp) {
      f.f3Opp = true; f.f3 = a.act === 'fold';
    }
    if (isHero && (a.act === 'call' || a.act === 'raise' || a.act === 'bet')) f.vpip = true;
    if (isHero && a.act === 'raise') f.pfr = true;
    if (!isHero && !heroActed && a.act === 'call' && raises === 0) f.limpersBefore++;
    if (a.act === 'raise' || a.act === 'bet') { raises++; lastRaiser = a.name; }
  }
  // facing an SB shove in the big blind (for push/fold checks)
  if (f.pos === 'BB') {
    const sbShove = pre.find(a => a.act === 'raise');
    const before = sbShove ? pre.slice(0, pre.indexOf(sbShove)) : [];
    if (sbShove && h.pos[sbShove.name] === 'SB' && before.every(a => a.act === 'fold') &&
        (sbShove.allin || sbShove.to / bb >= f.eff * 0.7)) {
      f.facingSBShove = true;
      const resp = pre.slice(pre.indexOf(sbShove) + 1).find(a => a.name === H);
      f.bbResponse = resp ? resp.act : null;
    }
  }
  const folded = A.some(a => a.name === H && a.act === 'fold');
  const flopActs = A.filter(a => a.street === 'flop');
  const heroFoldPre = pre.some(a => a.name === H && a.act === 'fold');
  f.sawFlop = h.board.length >= 3 && !heroFoldPre;
  if (f.sawFlop) {
    // c-bet: hero was the last preflop raiser and had the chance to bet first on the flop
    let betYet = false;
    for (const a of flopActs) {
      if (a.name === H && !betYet && lastRaiser === H && !f.cbetOpp) { f.cbetOpp = true; f.cbet = a.act === 'bet'; }
      if (a.name === H && betYet && lastRaiser !== H && !f.fcbOpp && f.cbetFacing) { f.fcbOpp = true; f.fcb = a.act === 'fold'; }
      if (a.act === 'bet' && !betYet) { betYet = true; f.cbetFacing = a.name === lastRaiser; }
    }
    f.wtsd = h.showdown && !folded;
    f.wsd = f.wtsd && (h.collected[H] || 0) > 0;
  }
  return f;
}

// ---------------- aggregate ----------------
export const STAT_DEFS = [
  { key: 'vpip', label: 'VPIP', opp: () => true, hit: f => f.vpip, lo: 20, hi: 28, tip: 'How often you put money in preflop by choice' },
  { key: 'pfr', label: 'PFR', opp: () => true, hit: f => f.pfr, lo: 16, hi: 23, tip: 'How often you raise preflop' },
  { key: 'tb', label: '3-bet', opp: f => f.threeBetOpp, hit: f => f.threeBet, lo: 6, hi: 11, tip: 'Re-raises when facing a single raise' },
  { key: 'f3', label: 'Fold to 3-bet', opp: f => f.f3Opp, hit: f => f.f3, lo: 40, hi: 58, tip: 'Folds after you open and get re-raised' },
  { key: 'ats', label: 'Steal', opp: f => f.stealOpp, hit: f => f.steal, lo: 35, hi: 50, tip: 'Opens from CO, BTN or SB when folded to you' },
  { key: 'cb', label: 'Flop c-bet', opp: f => f.cbetOpp, hit: f => f.cbet, lo: 45, hi: 65, tip: 'Bets the flop after raising preflop' },
  { key: 'fcb', label: 'Fold to c-bet', opp: f => f.fcbOpp, hit: f => f.fcb, lo: 35, hi: 55, tip: 'Folds to the preflop raiser\'s flop bet' },
  { key: 'wtsd', label: 'Went to showdown', opp: f => f.sawFlop, hit: f => f.wtsd, lo: 24, hi: 32, tip: 'Reaches showdown after seeing the flop' },
  { key: 'wsd', label: 'Won at showdown', opp: f => f.wtsd, hit: f => f.wsd, lo: 48, hi: 56, tip: 'Wins money when reaching showdown' },
];

export function aggregate(facts) {
  const res = {};
  for (const d of STAT_DEFS) {
    let o = 0, x = 0;
    for (const f of facts) if (d.opp(f)) { o++; if (d.hit(f)) x++; }
    res[d.key] = { opp: o, hit: x, pct: o ? (100 * x) / o : NaN };
  }
  return res;
}

export function anonymise(h) {
  const map = {}; let k = 0;
  for (const s of h.seats) map[s.name] = s.name === h.hero ? 'Hero' : 'Villain' + (++k);
  let t = h.text;
  for (const [real, alias] of Object.entries(map).sort((a, b) => b[0].length - a[0].length)) t = t.split(real).join(alias);
  return t.replace(/^.*Hand #.*$/m, l => l.replace(/#\s*[A-Za-z0-9-]+/, '#')).replace(/^Table '.*?'/m, "Table ''");
}
