# How GTO Lab works

This page explains the maths and the engineering behind each tool. Everything runs in the browser in plain JavaScript (ES modules and Web Workers), with no server and no build step.

- [Poker basics](#poker-basics)
- [One hand, from the first decision to the river](#one-hand-from-the-first-decision-to-the-river)
- [The postflop solver](#the-postflop-solver)
- [Solving on several threads](#solving-on-several-threads)
- [Push/fold and ICM](#pushfold-and-icm)
- [The preflop table](#the-preflop-table)
- [The big blind model](#the-big-blind-model)
- [Calibrating the big blind model](#calibrating-the-big-blind-model)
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

## One hand, from the first decision to the river

[`src/ui/solver.js`](../src/ui/solver.js) · [`src/ui/setup.js`](../src/ui/setup.js)

The Solver page is one hand. The page keeps a list of everything that happened (an action, a flop, a card), and going back means dropping the end of that list. Where the answers come from changes on the way:

1. **Before the flop** every decision is looked up in the [preflop table](#the-preflop-table).
2. **When two players see the flop**, the page takes both ranges as they are at that point, the pot with dead money, and the stacks behind. Hands that get there less than 1% of the time are left out.
3. **When you deal the flop**, the [postflop solver](#the-postflop-solver) solves it to the river, for every turn and river card at once. Every decision on the flop is then looked up in the solved tree.
4. **When you deal the turn or the river**, that street is solved again with more bet sizes, using the hands both players still have at that point. This takes seconds. Going back keeps the solved flop, turn and river, so nothing is solved twice.

The two parts are solved separately, so they are not one equilibrium: before the flop, the value of seeing a flop is an estimate.

**Bet sizes.** Both players can bet 33, 50, 75, 100 or 125% of the pot. The problem is memory: every size makes a new branch, and each branch goes on over 49 turn cards and 48 river cards. All five sizes on all three streets would need far more than a browser has. So the page splits the work:

- **On the flop** you choose the sizes. The page starts with as many as fit your memory limit and solve in about two minutes. A player who only called before the flop gets one size for betting first, because that player rarely does. In this solve, the turn and river have one size, 75%. More flop sizes cost time but often change little: button against big blind on K♥7♦2♣, the big blind's EV is 2.25 bb with two sizes (84 seconds) and 2.25 bb with all five (about 4 minutes).
- **On the turn** all five sizes are there. Only one turn card has to be solved, so this needs at most about 0.3 GB. The river inside this solve has one size, 75%.
- **On the river** all five sizes are there too.

A bet of more than two thirds of the stack becomes all-in, so with short stacks some sizes fall together.

**Is it right to solve a street again?** The new solve starts from the hands both players would have if they played the last solve exactly, with the same pot and stacks. With the same sizes it must therefore give about the same value, and it does. In a 4-bet pot on K♥7♦2♣ 5♠, after two checks, the big blind's EV is 8.0 bb in the flop solve and 8.9 bb when the turn is solved again with the same size, a difference of 1.7% of the pot. The flop solve is less exact on any one turn card, because its accuracy is measured over all of them. With all five sizes the EV is 8.4 bb. What it can't do is change the past: the flop strategy was worked out for one size on the turn, so a player might play the flop slightly differently when knowing about the other sizes.

**Raises** (60% of the pot, once per street) are always allowed on the flop in these hands. This matters a lot. Button against big blind on K♥7♦2♣, solved with the same ranges and one bet size per street (33%, 75%, 75%) to about 0.5% of the pot:

| Raises allowed | Big blind bets first | Button bets after a check | Memory |
|---|---|---|---|
| None | 41% | 98% | 0.8 GB |
| On the flop | 7% | 62% | 1.3 GB |
| On every street | 13% | 68% | 3.5 GB |

Without raises nobody can punish a bet, so both players bet far too often. How often a player bets is the least certain number, because many hands win almost the same either way: solved further, to 0.25%, the big blind bets first 4% of the time with raises on the flop. The turn and river get their raises when they are solved again.

## The postflop solver

[`src/engine/postflop.js`](../src/engine/postflop.js)

### The game tree

A spot is a board (3, 4 or 5 cards), two ranges, a pot, a stack, and bet and raise sizes (one list for every street, or a list per street). The builder turns this into a tree:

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
  UI["Page<br/>(solver, practice, Calibrate)"] -- "solve / report / values" --> W["Solver thread<br/>(worker.js)"]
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

`report` describes one step of the hand: both ranges, and for a decision the strategy, EV and equity of every hand of the player who acts. When no more betting is possible, it gives the part of the pot each player wins. `values` returns the EV and equity of every hand at the start of the spot for **both** players, which is what calibration needs. Both players' EVs add up to the pot at any point of a solve.

## Push/fold and ICM

[`src/engine/pushfold.js`](../src/engine/pushfold.js) · [`src/engine/icm.js`](../src/engine/icm.js)

Push/fold is the heads-up game where the small blind shoves or folds and the big blind calls or folds.

- It is solved with **CFR+** over the 169 hand classes, using the precomputed class-vs-class all-in equity table and exact card-removal counts for every pair of classes.
- The solver is generic: it takes the four possible outcomes (SB folds, BB folds, SB wins, BB wins) as payoffs for each player. Plug in chips and you get chip EV. Plug in prize-pool shares and you get ICM.
- **ICM** uses the Malmuth–Harville model. The chance of each finishing order comes from stack sizes, with results memoised over subsets of players so even a 9-handed final table is instant.

At 10 bb with no antes, the solver gives the well-known equilibrium: the small blind shoves 58.3% of hands and the big blind calls 37.5%.

## The preflop table

[`src/engine/table.js`](../src/engine/table.js) · [`tools/table-solver.mjs`](../tools/table-solver.mjs) · [`tools/build_table.mjs`](../tools/build_table.mjs)

Before the flop, the Solver page covers all six seats. It has 16,137 decisions, so it is solved in advance and the page only looks up the answer.

**The rules.** 100 bb each, no antes, no limping. The first raise is to 2.5 bb (3 bb from the small blind). A 3-bet is 3 times the raise in position and 4.5 times out of position, a 4-bet is 2.2 or 2.6 times, plus one more bet for every caller. After a 4-bet the only raise left is all-in. At most three players see a flop, but an all-in can always be called.

**Solving.** Discounted CFR over the 169 hand classes, for all six players at once. With more than two players, CFR has no guarantee of reaching a perfect equilibrium, so the build script measures the result instead: how much each seat could still gain by playing perfectly against the others.

After 600 rounds, no seat could gain more than 0.003 bb per hand. All seats' results add up to 0.02 bb instead of exactly 0, because of the approximations below. The first raise comes from:

| UTG | HJ | CO | BTN | SB |
|---|---|---|---|---|
| 17.4% | 20.5% | 25.8% | 49.0% | 30.9% |

Facing the button's raise, the big blind folds 48.0%, calls 36.2% and 3-bets 15.8%. The [calibrated big blind model](#an-example), which uses a slightly different button range, gives 47.5%, 36.9% and 15.5%.

**What a flop is worth.** Play after the flop is not solved. Instead:

- **Two players, single-raised or 3-bet pot:** equity plus the bonuses per hand from [calibration](#calibrating-the-big-blind-model). They were measured for the big blind against the button and are used for every pair of seats, so the other seats are less certain.
- **Two players, 4-bet pot:** equity plus the fixed Medium edge for the player in position.
- **Three players:** each hand's equity against both opponents at once, from 400 dealt boards for every set of three hands, plus the Medium edge for the last player to act.
- **All-ins:** exact equity with two players, dealt boards with three, and an estimate from the equities against each opponent with four or more. Pots with three players that come up less than once in 100 million hands use that estimate too.

Two weak spots follow from this. 4-bet pots only have the fixed edge, so players facing a 3-bet probably go all-in too often instead of making a 4-bet. And nothing was measured for three players, so those pots are the least certain.

Folded players' cards are ignored, which slightly changes what the players behind them are likely to hold.

**Lines nobody should take.** You can pick any action, also ones a good player never takes. So that the answers after them still make sense, every player takes a "wrong" action 0.2% of the time while solving, mostly with hands that lose little by it. The page marks such lines as a rough guess.

No published charts are used, and nothing was adjusted to match one.

## The big blind model

[`src/engine/preflop.js`](../src/engine/preflop.js)

A full preflop-to-river solve needs every flop in memory at once: 1,755 strategically different flops, each a big tree. That's far too much for a browser, so the big blind tool at the bottom of the Solver page uses a model instead. Unlike the table, it works for any stack, sizes and opening range:

- The tree starts with an open. The big blind can fold, call, 3-bet or shove. Facing a 3-bet, the opener can fold, call, 4-bet or shove. Facing a 4-bet, the big blind can fold, call or shove. A raise to 60% of the stack or more is played as an all-in.
- **All-ins** are scored with exact equity.
- **When both players see a flop**, postflop play is not solved along with it. With a fixed **Position edge**, each player's share of the pot is estimated from equity *e* plus a bonus for the player in position:

  > in-position share = *e* + edge × *e* × (1 − *e*)

  The bonus is largest for close matchups and vanishes for hands that are far ahead or behind. *edge* is Small 0.25, Medium 0.4 or Large 0.55. The fourth setting, **Measured**, replaces this guess with results from real flop solves (next section).
- Only big-blind defence is modelled. When other players are still to act behind, a two-player model overstates calling.

The model is solved with DCFR over the 169 classes, and the page reports how close it got for the model (in bb). That number says how well the *model* is solved, not how close the model is to real poker.

**Play the flop** takes a pot that reaches the flop to the top of the page, where the hand goes on like any other.

## Calibrating the big blind model

[`src/engine/calibrate.js`](../src/engine/calibrate.js) · [`src/engine/flop-sample.js`](../src/engine/flop-sample.js)

A fixed edge treats a 5.5 bb pot with 97.5 bb behind like a 23.5 bb pot with 88.5 bb behind, and never lets a hand win more than the pot. **Calibrate** measures what really happens after the flop for one exact setup:

1. Solve the preflop model with the chosen edge.
2. Take both ranges, the pot (with dead money) and the stacks behind for the **single-raised pot** and the **3-bet pot**.
3. Solve a fixed sample of flops for each with the postflop solver.
4. Measure how much of the pot every hand wins, for both players.
5. Put that back into the preflop model, solve it again, and repeat with the new ranges.

**Quick** uses 12 flops and 2 rounds, **Accurate** 24 flops and 3 rounds.

### Measuring

A hand's **realization** is its total EV divided by its total equity over all the flops:

> R = Σ EV ÷ (pot × Σ equity)

Dividing totals, instead of averaging the ratio of each flop, stops flops where a hand has almost no equity from dominating. *R* times the hand's equity against the range (from the all-in table) is its measured share of the pot.

- **Hands that never reach the flop** still need a result, because the next round may want to play them. They get a tiny weight, at most 2% of the range in total, so the solver works out their EV without changing the opponent's play much. Only hands in the opening range count for the opener.
- **Noisy results are limited.** The difference between flops that a hand's equity can't explain is its noise. The noisier a hand, the more its share is pulled towards the trend of hands with similar equity, so a few lucky flops can't create an extreme value.
- **No share is below 0.** A player can always check and fold. This is applied to the measured shares, and checked again against the new ranges after every preflop solve.

### From measurements to matchups

The model needs a share for every *matchup*, not just for every hand. For in-position hand *i* against out-of-position hand *j*:

> in-position share = e(i, j) + x(i) − y(j)  and  out-of-position share = 1 − in-position share

- The two shares **always add up to 1**.
- In every round, *x* and *y* are fitted so that each hand's average share is the measured one, after the two limits above. The model uses the average of all rounds.
- A single matchup can be below 0 or above 1, because later bets are part of it: kings lose more than the pot against aces. It can never be more than the stacks allow.
- Adding the same number to every *x* and *y* changes nothing, so one rule fixes it: **the out-of-position bonuses *y* average 0 over that player's range**. Then the average *x* is the total advantage of being in position.

A formula that keeps shares between 0 and 1, such as a ÷ (a + b), can't describe big pairs in deep pots, where they win more than the pot on average.

4-bet pots keep the fixed edge, and all-ins keep exact equity. A pot that either player reaches with fewer than 20 combos also keeps the fixed edge, and the page says so.

### The flops

The sample is fixed, so the same setup always gives the same result. [`tools/build_flop_sample.mjs`](../tools/build_flop_sample.mjs) chooses 12, 24 and 48 flops, with a weight for each, to look like all 1,755 together: suits, pairs, high cards, ranks, straights, and the equity of every hand. No solver results or published charts are used. The bigger samples contain the smaller ones, so finished flops can be reused.

### Rounds, and how sure the answer is

Later rounds start from better ranges, so round *k* counts *k* times when results and ranges are averaged. This also stops the ranges from swinging back and forth. The page shows:

- **Moved in last round**: how much each action changed between the last two rounds.
- **Uncertainty**: how much the answer moves when a sixth of the flops is left out in turn. This is a cautious estimate, because leaving flops out also unbalances the sample.

### An example

Big blind against a 2.5 bb button open, 100 bb deep, 3-bet to 11.5 bb, 4-bet to 25.5 bb, starting from the Medium edge. This is an **Accurate** run (24 flops, 3 rounds) with the default button opening range:

| Big blind | Before | Round 1 | Round 2 | Round 3 (final) | Uncertainty |
|---|---|---|---|---|---|
| Fold | 30.8% | 46.4% | 46.4% | **47.5%** | ± 6.4 |
| Call | 61.5% | 39.7% | 38.4% | **36.9%** | ± 7.1 |
| 3-bet | 4.5% | 13.9% | 15.1% | **15.5%** | ± 0.9 |
| All-in | 3.2% | 0.0% | 0.0% | **0.0%** | ± 0.0 |

- **It has nearly settled.** The last round moved every action by 1.5 points or less.
- **Folding against calling is the uncertain part.** Leaving out different sixths of the flops puts folding anywhere from 41% to 50%, but 3-betting always between 14% and 16%. For 28% of the big blind's hands, calling and folding are within 0.2 bb of each other, so a small change in what they win moves them between the two.
- These numbers belong to this setup, these bet sizes and this model. They are not a chart to copy.

### Limits

- **The bet sizes matter.** Flops are solved with 33% of the pot on the flop, 75% on the turn and 75% on the river, and no raises, so each fits in about 1.2 GB. Other sizes give other results. The sizes were chosen before any final result was seen. Hands on the Solver page do allow raises on the flop, which changes how often players bet much more than how much they win: on K♥7♦2♣ the big blind wins 2.25 bb instead of 2.18 bb.
- **4-bet pots are not measured**, so big pairs may call a 3-bet more, and 4-bet less, than they should.
- A solve stops when the players' *ranges* are accurate enough. Hands with a tiny weight can be less accurate than that.

## Equity calculator

[`src/ui/equity.js`](../src/ui/equity.js)

- **Preflop** equity is looked up in the class-vs-class table, weighted by the combos in each range.
- **On a board**, equity is exact: the solver's showdown code enumerates every remaining turn and river card, with card removal.

## Hand review

[`src/engine/hand-history.js`](../src/engine/hand-history.js) · [`src/ui/analyzer.js`](../src/ui/analyzer.js) · [`src/ui/replayer.js`](../src/ui/replayer.js)

- Reads **PokerStars** and **GGPoker** text hand histories, cash and tournament. Everything happens in the browser and nothing is uploaded.
- For each hand it works out positions, every action, the pot, rake and each player's result. The tests check that winnings minus losses equal the rake in every hand.
- Stats (VPIP, PFR, 3-bet, fold to 3-bet, steal, c-bet, went to and won at showdown) are compared with your opening charts and the push/fold equilibrium to find leaks.
- The replayer steps through a hand. For any heads-up flop, turn or river, the **Solve the flop / turn / river** buttons open the Solver page with that pot, stack and board. It starts from ranges guessed from the preflop action, with your actual hand included.

## Data files

| File | What it is | How to rebuild it |
|---|---|---|
| `data/equity169.json` | All-in equity for every pair of the 169 hand classes, ×10,000 (50,000 random runouts per matchup) | `python3 tools/build_equity_table.py` (needs a C compiler) |
| `src/engine/flop-sample.js` | The fixed flops and weights used for calibration | `node tools/build_flop_sample.mjs` |
| `data/table6.bin` | Every hand's strategy at every decision of the preflop table, in steps of half a percent, compressed | `node tools/build_table.mjs` |
| `data/sample-hands.txt` | 400 sample hands played by simple bots, for the hand review demo | `python3 tools/gen_hands.py 400 1 > data/sample-hands.txt` |
