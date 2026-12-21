# How GTO Lab works

This page explains the maths and the engineering behind each tool. Everything runs in the browser in plain JavaScript (ES modules and Web Workers), with no server and no build step.

- [Poker basics](#poker-basics)
- [The postflop solver](#the-postflop-solver)
- [Solving on several threads](#solving-on-several-threads)
- [Push/fold and ICM](#pushfold-and-icm)
- [The preflop model](#the-preflop-model)
- [Equity calculator](#equity-calculator)
- [Hand review](#hand-review)
- [Data files](#data-files)

---

## Poker basics

[`src/engine/poker.js`](../src/engine/poker.js)

- A card is one integer, `rank * 4 + suit`, so a hand is a small array of numbers.
- `evalHand` scores any 5–7 cards as a single number. Bigger is better, and the category (pair, flush…) is `score >> 20`. Suits are kept as 13-bit rank masks, so flushes and straights take a few bit operations.
- There are 1,326 two-card **combos**, grouped into the 169 **hand classes** of the usual 13×13 grid (AA, AKs, AKo…).
- Ranges are written the usual way (`TT+, AQs+, KQo:0.5`) and become a weight from 0 to 1 for each of the 1,326 combos.

## The postflop solver

[`src/engine/postflop.js`](../src/engine/postflop.js)

### The game tree

A spot is a board (3, 4 or 5 cards), two ranges, a pot, a stack and bet sizes for each street. The builder turns this into a tree:

- **Player nodes**: check, bet (each size as a % of the pot), call, raise, fold and all-in.
- **Chance nodes** between streets, with one child for every card that can still come.
- **Terminal nodes**: a fold or a showdown.

When a player is all-in before the river, the remaining cards are still dealt through chance nodes, so every runout is counted exactly.

### Discounted CFR

The tree is solved with **Discounted Counterfactual Regret Minimisation** (DCFR, Brown & Sandholm 2019) using the usual settings α = 1.5, β = 0 and γ = 2:

- each iteration, positive regrets are scaled by t^1.5 / (t^1.5 + 1);
- negative regrets are halved;
- the average strategy is weighted by (t / (t + 1))².

Each pass walks the tree once for each player. Everything is **vectorised over combos**: a node works on whole arrays (one number per combo), not one hand at a time. Regrets and strategy sums are stored as `Float32Array`s carved out of large memory blocks, so a big flop tree is a handful of allocations instead of millions.

### Card removal and showdowns

Two combos that share a card can't both be dealt. Instead of comparing every pair of combos (1,326²), the solver uses inclusion–exclusion:

> value for my combo = (total opponent weight) − (weight holding my first card) − (weight holding my second card) + (weight holding exactly my combo)

At a showdown the combos are sorted by hand strength once per board, then one sweep from weakest to strongest gives every combo its win, tie and loss weight in linear time, with the same card-removal correction.

### Accuracy

Accuracy is measured as **exploitability**: how much a perfect counter-strategy would win against the current strategy, averaged over both players, as a % of the pot. The solver runs a best-response pass every few iterations and stops when it reaches your accuracy target, your time limit, or when you press Stop.

## Solving on several threads

[`src/solver/`](../src/solver)

A flop tree can need hundreds of megabytes and many seconds per iteration, so solving happens away from the page:

```mermaid
flowchart LR
  UI["Page<br/>(src/ui/solver.js)"] -- "solve / report" --> W["Solver thread<br/>(worker.js)"]
  W --> C["Coordinator<br/>first street"]
  C -- "cards 0, K, 2K…" --> H1["Helper thread 1"]
  C -- "cards 1, K+1, 2K+1…" --> H2["Helper thread 2"]
  C -- "…" --> HK["Helper thread K"]
```

- The page never blocks: it talks to one **solver thread** (a module Web Worker) through [`client.js`](../src/solver/client.js), and solves inline only if workers are unavailable.
- The solver thread keeps the **first street** in a `Coordinator`. Each chance node at the end of that street is a "stub".
- Everything after a stub is split between **helper threads** by card: with K helpers, helper *k* owns the subtrees for cards *k*, *k + K*, *k + 2K*… Each helper builds and stores only its own part of the tree.
- On every iteration the coordinator walks the first street and, at each stub, asks every helper for its share of the values. Then it adds the shares together.
- Before solving, `estimate()` builds the tree shape without allocating it, so the page can show the memory needed and refuse spots that don't fit your memory limit.

Splitting the work this way gives exactly the same numbers as solving on one thread. The tests check this.

## Push/fold and ICM

[`src/engine/pushfold.js`](../src/engine/pushfold.js) · [`src/engine/icm.js`](../src/engine/icm.js)

Push/fold is the heads-up game where the small blind shoves or folds and the big blind calls or folds.

- It is solved with **CFR+** over the 169 hand classes, using the precomputed class-vs-class all-in equity table and exact card-removal counts for every pair of classes.
- The solver is generic: it takes the four possible outcomes (SB folds, BB folds, SB wins, BB wins) as payoffs for each player. Plug in chips and you get chip EV. Plug in prize-pool shares and you get ICM.
- **ICM** uses the Malmuth–Harville model. The chance of each finishing order comes from stack sizes, with results memoised over subsets of players so even a 9-handed final table is instant.

At 10 bb with no antes, the solver gives the well-known equilibrium: the small blind shoves 58.3% of hands and the big blind calls 37.5%.

## The preflop model

[`src/engine/preflop.js`](../src/engine/preflop.js)

A full preflop-to-river solve needs every flop in memory at once: 1,755 strategically different flops, each a big tree. That's far too much for a browser, so the preflop page uses a model instead:

- The tree starts with an open. The big blind can fold, call, 3-bet or shove. Facing a 3-bet, the opener can fold, call, 4-bet or shove. Facing a 4-bet, the big blind can fold, call or shove.
- **All-ins** are scored with exact equity.
- **When both players see a flop**, postflop play is not solved. Each player's share of the pot is estimated from equity *e* plus a bonus for the player in position:

  > in-position share = *e* + edge × *e* × (1 − *e*)

  The bonus is largest for close matchups and vanishes for hands that are far ahead or behind. *edge* is the **Position edge** setting: Small 0.25, Medium 0.4, Large 0.55.
- Only big-blind defence is modelled. When other players are still to act behind, a two-player model overstates calling.

The model is solved with DCFR over the 169 classes, and the page reports how close it got for the model (in bb).

## Equity calculator

[`src/ui/equity.js`](../src/ui/equity.js)

- **Preflop** equity is looked up in the class-vs-class table, weighted by the combos in each range.
- **On a board**, equity is exact: the solver's showdown code enumerates every remaining turn and river card, with card removal.

## Hand review

[`src/engine/hand-history.js`](../src/engine/hand-history.js) · [`src/ui/analyzer.js`](../src/ui/analyzer.js) · [`src/ui/replayer.js`](../src/ui/replayer.js)

- Reads **PokerStars** and **GGPoker** text hand histories, cash and tournament. Everything happens in the browser and nothing is uploaded.
- For each hand it works out positions, every action, the pot, rake and each player's result. The tests check that winnings minus losses equal the rake in every hand.
- Stats (VPIP, PFR, 3-bet, fold to 3-bet, steal, c-bet, went to and won at showdown) are compared with your opening charts and the push/fold equilibrium to find leaks.
- The replayer steps through a hand. For any heads-up flop, turn or river, the **Solve the flop / turn / river** buttons open the postflop solver with that pot, stack and board. It starts from ranges guessed from the preflop action, with your actual hand included.

## Data files

| File | What it is | How to rebuild it |
|---|---|---|
| `data/equity169.json` | All-in equity for every pair of the 169 hand classes, ×10,000 (50,000 random runouts per matchup) | `python3 tools/build_equity_table.py` (needs a C compiler) |
| `data/sample-hands.txt` | 400 sample hands played by simple bots, for the hand review demo | `python3 tools/gen_hands.py 400 1 > data/sample-hands.txt` |
