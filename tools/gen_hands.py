"""Generate sample 6-max NL50 hand histories in PokerStars format for the hand review demo.
Usage: python3 tools/gen_hands.py 400 1 > data/sample-hands.txt   (400 hands, seed 1)

Players are simple bots; 'Hero' has a few deliberate leaks (opens too wide early,
limps, over-c-bets, folds to 3-bets too much) so the analyzer has something to find."""
import json, os, random, sys
from itertools import combinations

random.seed(int(sys.argv[2]) if len(sys.argv) > 2 else 7)
N_HANDS = int(sys.argv[1]) if len(sys.argv) > 1 else 400
R = '23456789TJQKA'; S = 'cdhs'
NAMES = ['Hero', 'RiverRat77', 'FoldEquity', 'nitpicker', 'calldown_carl', 'TiltedTom']
SB, BB, STACK = 0.25, 0.5, 50.0

# ---- hand evaluator (rank tuple, higher is better) ----
def ev5(cards):
    rs = sorted((c // 4 for c in cards), reverse=True)
    fl = len({c % 4 for c in cards}) == 1
    u = sorted(set(rs), reverse=True)
    st = None
    if len(u) == 5 and u[0] - u[4] == 4: st = u[0]
    if u == [12, 3, 2, 1, 0]: st = 3
    cnt = {r: rs.count(r) for r in u}
    grp = sorted(cnt.items(), key=lambda x: (-x[1], -x[0]))
    shape = [g[1] for g in grp]; order = [g[0] for g in grp]
    if st is not None and fl: return (8, st)
    if shape[0] == 4: return (7, *order)
    if shape[:2] == [3, 2]: return (6, *order)
    if fl: return (5, *rs)
    if st is not None: return (4, st)
    if shape[0] == 3: return (3, *order)
    if shape[:2] == [2, 2]: return (2, *order)
    if shape[0] == 2: return (1, *order)
    return (0, *rs)
def best(cards):
    return max(ev5(list(c)) for c in combinations(cards, 5))
CAT = ['high card', 'a pair', 'two pair', 'three of a kind', 'a straight', 'a flush', 'a full house', 'four of a kind', 'a straight flush']
def cs(c): return R[c // 4] + S[c % 4]
def money(x):
    x = round(x + 1e-9, 2)
    return '$' + (str(int(x)) if abs(x - round(x)) < 1e-9 else f'{x:.2f}')

# ---- preflop hand ranking from the equity table ----
eq = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'equity169.json')))
def cls(c1, c2):
    r1, r2 = c1 // 4, c2 // 4; hi, lo = max(r1, r2), min(r1, r2)
    if hi == lo: return (12 - hi) * 14
    return (12 - hi) * 13 + (12 - lo) if c1 % 4 == c2 % 4 else (12 - lo) * 13 + (12 - hi)
size = [6 if r == c else 4 if r < c else 12 for r in range(13) for c in range(13)]
strength = [sum(eq[a * 169 + b] * size[b] for b in range(169)) for a in range(169)]
order = sorted(range(169), key=lambda a: -strength[a])
pct = [0.0] * 169; acc = 0
for a in order:
    acc += size[a]; pct[a] = acc / 1326   # top-x fraction including this class

OPEN = {'UTG': .17, 'HJ': .21, 'CO': .28, 'BTN': .43, 'SB': .38}
HERO_OPEN = {'UTG': .27, 'HJ': .27, 'CO': .30, 'BTN': .40, 'SB': .30}

def positions(n_seats_order):
    # order starting from SB: SB, BB, UTG, HJ, CO, BTN for 6 players
    return ['SB', 'BB', 'UTG', 'HJ', 'CO', 'BTN']

out = []
hand_no = 251000000000
button = 0
t = 0
for hn in range(N_HANDS):
    hand_no += random.randint(1, 900)
    t += random.randint(40, 110)
    deck = list(range(52)); random.shuffle(deck)
    seats = list(range(6))                       # seat i holds NAMES[i]
    order = [(button + 1 + k) % 6 for k in range(6)]   # SB first
    pos = dict(zip(order, ['SB', 'BB', 'UTG', 'HJ', 'CO', 'BTN']))
    hole = {s: (deck[2 * k], deck[2 * k + 1]) for k, s in enumerate(order)}
    board = deck[12:17]
    hh, minute = divmod(t // 60, 60)
    lines = [f"PokerStars Hand #{hand_no}:  Hold'em No Limit ($0.25/$0.50 USD) - 2026/12/14 {(19 + t // 3600) % 24:02d}:{(t // 60) % 60:02d}:{t % 60:02d} ET",
             f"Table 'Sample I' 6-max Seat #{button + 1} is the button"]
    for s in seats: lines.append(f"Seat {s + 1}: {NAMES[s]} ({money(STACK)} in chips)")
    inv = {s: 0.0 for s in seats}       # total invested this hand
    street_bet = {s: 0.0 for s in seats}
    active = set(seats)
    allin = set()
    sb, bb = order[0], order[1]
    lines.append(f"{NAMES[sb]}: posts small blind {money(SB)}"); inv[sb] = street_bet[sb] = SB
    lines.append(f"{NAMES[bb]}: posts big blind {money(BB)}"); inv[bb] = street_bet[bb] = BB
    lines.append("*** HOLE CARDS ***")
    lines.append(f"Dealt to Hero [{cs(hole[0][0])} {cs(hole[0][1])}]")

    def act(s, kind, amt=0.0):
        """kind: fold/check/call/bet/raise ; amt = total street amount for bet/raise"""
        n = NAMES[s]
        if kind == 'fold': active.discard(s); lines.append(f"{n}: folds")
        elif kind == 'check': lines.append(f"{n}: checks")
        elif kind == 'call':
            cur = max(street_bet.values()); add = min(cur - street_bet[s], STACK - inv[s])
            street_bet[s] += add; inv[s] += add
            ai = ' and is all-in' if inv[s] >= STACK - 1e-9 else ''
            if ai: allin.add(s)
            lines.append(f"{n}: calls {money(add)}{ai}")
        elif kind in ('bet', 'raise'):
            amt = min(amt, street_bet[s] + STACK - inv[s])
            cur = max(street_bet.values())
            add = amt - street_bet[s]; inv[s] += add; street_bet[s] = amt
            ai = ' and is all-in' if inv[s] >= STACK - 1e-9 else ''
            if ai: allin.add(s)
            if kind == 'bet': lines.append(f"{n}: bets {money(add)}{ai}")
            else: lines.append(f"{n}: raises {money(amt - cur)} to {money(amt)}{ai}")

    # ---------- preflop ----------
    p = {s: pct[cls(*hole[s])] for s in seats}
    raises = 0; aggressor = None; last_raise_to = BB
    to_act = order[2:] + order[:2]
    acted_since = {}
    queue = list(to_act)
    vpip_limp = False
    while queue:
        s = queue.pop(0)
        if s not in active or s in allin: continue
        if len(active) == 1: break
        cur = max(street_bet.values())
        hero = s == 0
        x = p[s]
        if raises == 0:
            if cur == BB and s == bb:
                if any(street_bet[o] == BB for o in active if o != bb):
                    act(s, 'check'); continue
                act(s, 'check'); continue
            limpers = [o for o in active if street_bet[o] == BB and o != bb]
            thr = (HERO_OPEN if hero else OPEN).get(pos[s], .2) * (0.6 if limpers else 1)
            if x <= thr:
                to = 1.5 if not limpers else 1.5 + 0.5 * len(limpers)
                act(s, 'raise', to); raises = 1; aggressor = s; last_raise_to = to
                queue = [o for o in order[2:] + order[:2] if o != s and o in active]
                k = (order[2:] + order[:2]).index(s); seq = order[2:] + order[:2]
                queue = [seq[(k + i) % 6] for i in range(1, 6) if seq[(k + i) % 6] in active]
            elif hero and pos[s] in ('SB', 'BTN', 'CO') and x <= 0.55 and random.random() < 0.35:
                act(s, 'call')      # leak: open-limp
            elif not hero and x <= 0.30 and random.random() < 0.06:
                act(s, 'call')
            elif s == sb and cur == BB and x <= 0.5 and random.random() < 0.3:
                act(s, 'call')
            else:
                act(s, 'fold')
        else:
            facing = raises
            if facing == 1:
                three = .035 if hero else .05
                callw = .16 if hero else .11
                if pos[s] in ('BB',): callw += .08
                if x <= three:
                    to = round(last_raise_to * (3.0 if pos[s] in ('CO', 'BTN', 'HJ', 'UTG') else 3.8), 2)
                    act(s, 'raise', to); raises = 2; aggressor = s; last_raise_to = to
                    seq = order[2:] + order[:2]; k = seq.index(s)
                    queue = [seq[(k + i) % 6] for i in range(1, 6) if seq[(k + i) % 6] in active and seq[(k + i) % 6] not in allin]
                elif x <= three + callw: act(s, 'call')
                else: act(s, 'fold')
            elif facing == 2:
                four, callw = (.02, .02) if hero else (.022, .05)      # hero leak: folds to 3-bets a lot
                if x <= four:
                    to = round(last_raise_to * 2.3, 2)
                    act(s, 'raise', to); raises = 3; aggressor = s; last_raise_to = to
                    seq = order[2:] + order[:2]; k = seq.index(s)
                    queue = [seq[(k + i) % 6] for i in range(1, 6) if seq[(k + i) % 6] in active and seq[(k + i) % 6] not in allin]
                elif x <= four + callw: act(s, 'call')
                else: act(s, 'fold')
            else:
                if x <= .015:
                    if street_bet[s] + STACK - inv[s] > max(street_bet.values()) and raises < 4:
                        act(s, 'raise', STACK); raises = 4; aggressor = s; last_raise_to = STACK
                        seq = order[2:] + order[:2]; k = seq.index(s)
                        queue = [seq[(k + i) % 6] for i in range(1, 6) if seq[(k + i) % 6] in active and seq[(k + i) % 6] not in allin]
                    else: act(s, 'call')
                elif x <= .03: act(s, 'call')
                else: act(s, 'fold')

    def settle_uncalled():
        live = [s for s in seats if s in active]
        bets = sorted(((street_bet[s], s) for s in seats), reverse=True)
        top, ts = bets[0]; second = bets[1][0]
        if top > second + 1e-9:
            ret = top - second
            inv[ts] -= ret; street_bet[ts] = second
            lines.append(f"Uncalled bet ({money(ret)}) returned to {NAMES[ts]}")

    streets = [('FLOP', board[:3]), ('TURN', board[:4]), ('RIVER', board[:5])]
    shown = False
    if len(active) > 1:
        settle_uncalled()
        post_order = [s for s in order if True]          # SB first postflop
        for si, (name, b) in enumerate(streets):
            if len(active) < 2: break
            if name == 'FLOP': lines.append(f"*** FLOP *** [{' '.join(cs(c) for c in b)}]")
            else: lines.append(f"*** {name} *** [{' '.join(cs(c) for c in b[:-1])}] [{cs(b[-1])}]")
            for s in seats: street_bet[s] = 0.0
            if len(active - allin) < 2: continue
            potnow = sum(inv.values())
            bet_made = False; nraise = 0
            seq = [s for s in post_order if s in active]
            queue = list(seq)
            first = True
            while queue:
                s = queue.pop(0)
                if s not in active or s in allin: continue
                if len(active) < 2: break
                cat = best(list(hole[s]) + b)[0]
                hero = s == 0
                cur = max(street_bet.values())
                pot = sum(inv.values())
                strong = cat >= 2 or (cat == 1 and max(c // 4 for c in hole[s]) >= max(c // 4 for c in b))
                if cur == 0:
                    pbet = 0.65 if strong else 0.22
                    if s == aggressor and name == 'FLOP': pbet = 0.92 if hero else (0.75 if strong else 0.45)
                    if random.random() < pbet:
                        amt = round(pot * random.choice([0.33, 0.5, 0.75]), 2)
                        act(s, 'bet', amt); bet_made = True
                        k = seq.index(s)
                        queue = [seq[(k + i) % len(seq)] for i in range(1, len(seq)) if seq[(k + i) % len(seq)] in active]
                    else: act(s, 'check')
                else:
                    if cat >= 2 and nraise == 0 and random.random() < (0.12 if hero else 0.3):
                        amt = round(cur * 3, 2)
                        act(s, 'raise', amt); nraise += 1
                        k = seq.index(s)
                        queue = [seq[(k + i) % len(seq)] for i in range(1, len(seq)) if seq[(k + i) % len(seq)] in active]
                    elif strong or (cat >= 1 and random.random() < 0.5) or random.random() < 0.12:
                        if hero and nraise and cat < 2 and random.random() < 0.7: act(s, 'fold')
                        else: act(s, 'call')
                    else: act(s, 'fold')
            if len(active) > 1: pass
            if len(active) == 1:
                settle_uncalled()
                break
            settle_uncalled()

    pot = round(sum(inv.values()), 2)
    saw_flop = any(l.startswith('*** FLOP') for l in lines)
    rake = round(min(1.5, pot * 0.05), 2) if saw_flop else 0.0
    rake = float(int(rake * 100)) / 100
    net = round(pot - rake, 2)
    winners = []
    if len(active) == 1:
        if not any(l.startswith('Uncalled bet') for l in lines[-3:]) and not any(l.startswith('*** FLOP') for l in lines):
            settle_uncalled()
            pot = round(sum(inv.values()), 2); net = pot
        w = next(iter(active)); winners = [w]
        lines.append(f"{NAMES[w]} collected {money(net)} from pot")
        if w == 0 or random.random() < 0.0: pass
        lines.append(f"{NAMES[w]}: doesn't show hand")
        collected = {w: net}
    else:
        # deal remaining board if all-in early
        streets_seen = sum(1 for l in lines if l.startswith('*** FLOP') or l.startswith('*** TURN') or l.startswith('*** RIVER'))
        for name, b in streets[streets_seen:]:
            if name == 'FLOP': lines.append(f"*** FLOP *** [{' '.join(cs(c) for c in b)}]")
            else: lines.append(f"*** {name} *** [{' '.join(cs(c) for c in b[:-1])}] [{cs(b[-1])}]")
        if not saw_flop:
            rake = round(min(1.5, pot * 0.05), 2); rake = float(int(rake * 100)) / 100; net = round(pot - rake, 2)
        lines.append("*** SHOW DOWN ***")
        vals = {s: best(list(hole[s]) + board) for s in active}
        for s in [x for x in order if x in active]:
            lines.append(f"{NAMES[s]}: shows [{cs(hole[s][0])} {cs(hole[s][1])}] ({CAT[vals[s][0]]})")
        top = max(vals.values())
        winners = [s for s in active if vals[s] == top]
        share = round(net / len(winners), 2)
        collected = {}
        for w in winners:
            lines.append(f"{NAMES[w]} collected {money(share)} from pot"); collected[w] = share
    lines.append("*** SUMMARY ***")
    lines.append(f"Total pot {money(pot)} | Rake {money(rake)}")
    if any(l.startswith('*** FLOP') for l in lines):
        nb = 3 + sum(1 for l in lines if l.startswith('*** TURN') or l.startswith('*** RIVER'))
        lines.append(f"Board [{' '.join(cs(c) for c in board[:nb])}]")
    for s in seats:
        lab = {'BTN': ' (button)', 'SB': ' (small blind)', 'BB': ' (big blind)'}.get(pos[s], '')
        if s in collected: lines.append(f"Seat {s + 1}: {NAMES[s]}{lab} collected ({money(collected[s])})")
        elif s in active: lines.append(f"Seat {s + 1}: {NAMES[s]}{lab} showed and lost")
        else: lines.append(f"Seat {s + 1}: {NAMES[s]}{lab} folded")
    out.append('\n'.join(lines))
    button = (button + 1) % 6

print('\n\n\n'.join(out))
