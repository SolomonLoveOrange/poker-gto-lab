# How GTO Lab works

This page explains the maths and the engineering behind each tool. Everything runs in the browser in plain JavaScript (ES modules, Web Workers and WebGPU), with no server and no build step.

- [Poker basics](#poker-basics)
- [One hand, from the first decision to the river](#one-hand-from-the-first-decision-to-the-river)
- [The postflop solver](#the-postflop-solver)
- [Three players after the flop](#three-players-after-the-flop)
- [Solving on the graphics card](#solving-on-the-graphics-card)
- [Solving on several threads](#solving-on-several-threads)
- [Practice](#practice)
- [Push/fold and ICM](#pushfold-and-icm)
- [The preflop table](#the-preflop-table)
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
2. **When two or three players see the flop**, the page takes their ranges as they are at that point, the pot with dead money, and the stacks behind. Hands that get there less than 1% of the time are left out. With three players, less than 5%: see [three players](#three-players-after-the-flop).
3. **When you deal the flop**, the [postflop solver](#the-postflop-solver) solves it to the river, for every turn and river card at once. Every decision on the flop is then looked up in the solved tree.
4. **When you deal the turn or the river**, that street is solved again with more bet sizes, using the hands everyone still has at that point. Somebody who has folded is left out. This takes a few seconds at most, or longer while three players are in. Going back keeps the solved flop, turn and river, so nothing is solved twice.

**Playing a hand both ways.** Many hands are played in two or more ways. Pick your two cards on the Solver page, or click a hand in the grid and then its suits. The page tells you which case you are in:

- **Clear:** the solver takes one action at least 90% of the time. The page marks it, and there is nothing to roll.
- **Close:** the **Random** button rolls a number from 1 to 100 and shares the numbers out over the actions. If a hand calls 64% of the time and raises 36%, then 1 to 64 is a call and 65 to 100 a raise. An action under 5% is left out, because that can be just a small error of the solver.

After the flop, the numbers are for exactly your two cards, so A♥K♥ and A♣K♣ can have different answers on the same board. The 90% and 5% are choices made for this page, not poker theory.

**Hands the solver would not have.** You may hold a hand that a good player folded or played differently earlier. There are two cases:

- **The hand is not in the range when a street starts.** The solver adds it with a very small weight, a thousandth of a normal hand. This gives an answer for it, and the other player hardly notices. In one check on Q♥7♥2♣, adding 7♠2♦ to the button's hands left the big blind's EV at 1.94 bb. The button's check moved by about 1 point and its bet sizes by up to 3.5 points, because those sizes are worth nearly the same. If you pick the cards after the street is solved, press **Solve with this hand**.
- **The hand left the solver's plan on this street.** If the solver plays your hand this way less than 1% of the time, its percentages mean little. The page then shows what each action wins from here on average, if you play well afterwards, and marks the best one.

Before the flop, every hand has an answer in the table. For a hand that almost never gets there, the page calls it a rough guess.

The two parts are solved separately, so they are not one equilibrium: before the flop, the value of seeing a flop is an estimate.

**Bet sizes.** Both players can bet 33, 50, 75, 100, 125 or 150% of the pot. The problem is memory: every size makes a new branch, and each branch goes on over 49 turn cards and 48 river cards. All six sizes on all three streets would need far more than a browser has. So the page splits the work:

- **On the flop** you choose the sizes. The page starts with as many as fit your memory limit and solve in about two minutes. A player who only called a raise before the flop gets one size for betting first, because that player rarely does. If nobody raised, both players get all sizes. In this solve, the turn and river have one size, 75%. More flop sizes cost time but often change little: button against big blind on K♥7♦2♣, the big blind's EV is 2.25 bb with two sizes and 2.25 bb with all six.
- **On the turn** all six sizes are there. Only one turn card has to be solved, so this needs little memory. The river inside this solve has one size, 75%.
- **On the river** all six sizes are there too.

A spot you set up yourself works the same way. You choose the sizes of both players for the street it starts on, and whether they can raise or go all-in at any time. Later streets are solved again with all six sizes when you deal them. Hands opened from Hand review work this way too.

A bet of more than two thirds of the stack becomes all-in, so with short stacks some sizes fall together.

**Any other size.** Real opponents don't always bet these sizes. Every decision has a box where you can type what the player really bets or raises to, in bb. The page then solves the hand again from that decision on:

- Both players start with the hands they have at that point, and the pot is what it is.
- The player who bets can check (or fold or call) or use your size, and nothing else. This shows which hands suit that size.
- All later decisions have the usual sizes.

The size changes the answer a lot. Button against big blind on K♥7♦2♣, with 5.5 bb in the pot, after the big blind checks:

| Button bets | Big blind folds | Calls | Raises |
|---|---|---|---|
| 2.2 bb | 40% | 49% | 12% |
| 4.5 bb | 55% | 40% | 6% |
| 20 bb | 83% | 15% | 2% |
| 60 bb | 94% | 1% | 5% |

On an RTX 5060 Ti these take 1 to 3 seconds, because the button's bet is one branch of the flop. If the first player bets, everything after a check has to be solved too, so that takes as long as the flop itself. The normal solve is kept, so going back needs no new one. Before the flop, the same idea works [on the preflop table](#a-raise-of-another-size).

There are two things to know:

- **The page takes the size as good play.** The bettor picks the best hands for it, including bluffs. If you know that somebody only bets this much with strong hands, fold more than the page says.
- **A size that good players almost never use** (less than 0.5% of the time) is marked as a rough guess, because the few hands that take it say little about a real opponent.

**Is it right to solve a street again?** The new solve starts from the hands both players would have if they played the last solve exactly, with the same pot and stacks. With the same sizes it must therefore give about the same value, and it does. In a 4-bet pot on K♥7♦2♣ 5♠, after two checks, the big blind's EV is 8.0 bb in the flop solve and 8.9 bb when the turn is solved again with the same size, a difference of 1.7% of the pot. The flop solve is less exact on any one turn card, because its accuracy is measured over all of them. With all the sizes the EV is 8.4 bb. What it can't do is change the past: the flop strategy was worked out for one size on the turn, so a player might play the flop slightly differently when knowing about the other sizes.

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

Newer recipes were tried on real flops, and the usual settings stayed:

| Recipe | Result |
|---|---|
| DCFR with γ = 5 | About 10% fewer rounds. But on one of two flops, rarely played lines were two to four times less exact, so it was left out |
| PDCFR+ (2024) and [APDCFR+](https://arxiv.org/abs/2503.12770) (2025) | More rounds than DCFR: 104 to 172 instead of 80 to 104 |
| γ that changes during the solve | No better, and slower to reach 0.3% |

## Three players after the flop

[`src/engine/threeway.js`](../src/engine/threeway.js)

About 5% of all hands reach a flop with three players. The most common ones are the cutoff, button and big blind, and the button and both blinds. They are solved with the same method, on the card or on the processor. Four things are different.

**1. Counting pairs of hands.** Against two opponents, my hand meets a *pair* of hands, one from each, and no two of the six cards can be the same. Going through all pairs would take about a hundred times as long. So they are counted with sums:

> pairs = (hands of the first) × (hands of the second) − (pairs that need the same card)

The first two leave out my own cards exactly. The last is exact in total. How many of those pairs my own cards already rule out is an estimate. Compared with a full count of every pair on real rivers, a hand's equity was off by 0.02 to 0.6 points on average. That is up to 0.1 bb in a pot of 17 to 19 bb.

A tie between two players is worth half the pot, and a tie between three a third. The running sum over the sorted hands handles both.

**2. What "accurate" means.** With two players, the strategies get closer and closer to a perfect equilibrium, and an equilibrium strategy can't lose, whatever the other player does. With three or more players there is no such promise, for this solver or any other: there can be several equilibria, and two opponents can hurt you together. The page therefore measures what it can: how much each player could still win by changing only their own strategy, averaged over the three. It stops at the same limit, 0.5% of the pot. So nobody can gain much by playing differently, but it is a weaker promise than with two players.

**3. A lighter flop.** A third player makes the tree much bigger. Bets on the river take most of it, so the page leaves them out of the flop solve at first. They are there when the river is dealt and solved again. The button **Also plan bets on the river** puts them back. The cutoff, button and big blind with one bet size (33%), on an RTX 5060 Ti:

| Flop | River bets | BB / CO / BTN win on average | CO bets | BTN bets | Time and memory |
|---|---|---|---|---|---|
| K♥7♥2♣ | left out | 1.71 / 3.40 / 2.90 bb | 38% | 38% | 27 s, 2.8 GB |
| K♥7♥2♣ | planned | 1.64 / 3.39 / 2.97 bb | 39% | 38% | 123 s, 6.7 GB |
| 9♠8♠5♦ | left out | 2.19 / 3.06 / 2.75 bb | 37% | 41% | 24 s, 2.8 GB |
| 9♠8♠5♦ | planned | 1.90 / 3.06 / 3.04 bb | 32% | 52% | 103 s, 7.2 GB |

How often a player bets is after checks. On the first flop the two agree well. On the second, where many hands still improve, the button wins 0.29 bb less and bets 11 points less often.

If the river bets were just removed, strong hands could not win much later, so they would raise too early and be missing on the turn. That is why the turn gets one more bet in this lighter solve: 260% of the pot, which is as much as 75% on the turn and 75% again on the river. This matters a lot for the rest of the hand. The table shows what each player wins on the turn, after the cutoff bets 33%, both others call, and the turn is solved again:

| Flop solve | K♥7♥2♣ 5♠: BB / CO / BTN | 9♠8♠5♦ K♥: BB / CO / BTN |
|---|---|---|
| River bets planned | 4.45 / 6.19 / 5.34 bb | 3.08 / 8.26 / 4.58 bb |
| Left out, with the big turn bet | 4.33 / 6.27 / 5.40 bb | 2.80 / 8.79 / 4.36 bb |
| Left out, without it | 4.36 / 7.66 / 3.99 bb | 2.57 / 11.63 / 1.73 bb |

Raises stay on. Without them the cutoff bets 70% of the time on K♥7♦2♣ instead of about 35%. Only a computer with little memory or no graphics card leaves them out. Then the page says so, and its answers for that flop are rough. Only the last raiser gets every bet size that you choose. The two callers get the smallest one.

**4. When somebody folds.** On the same street, the solve goes on with the two who are left. From the next card on, or once you type a bet size, it is an ordinary solve for two players, with the folded chips in the pot. The cards of the player who folded are then forgotten, as with everyone who folded before the flop.

Everything else works as with two players: the turn and river with six sizes, a box for any size, and an answer for your own two cards. While three players are in, the turn takes about 5 to 17 seconds on that card. Without a good graphics card it has three sizes (33, 75 and 150%) to save time. Everyone has the same stack in these hands, so there are no side pots.

## Solving on the graphics card

[`src/solver/gpu.js`](../src/solver/gpu.js) · [`src/solver/shaders.js`](../src/solver/shaders.js) · [`src/engine/suits.js`](../src/engine/suits.js)

A graphics card does thousands of small sums at the same time, if they are all alike. This solver is arranged for that. It is the same method on the same tree, so it gives the same answers.

**One plan for every board.** The betting on a street looks the same for every card that is dealt. So the tree is kept once per street, and each decision has one number per hand *and per board*. On a flop there are 49 turn boards and 2,352 orders of turn and river.

**One layer at a time.** Decisions of the same depth, player and number of actions form a group, and one program works out the whole group for all boards and hands together. A round has these steps for each player:

| Step | What it does |
|---|---|
| `down` | From the first decision on: how often each hand gets to each decision |
| `fold`, `show` | What each hand wins at the end of the hand |
| `up` | Back to the start: the value of each hand, and what the solver learns from it |
| `deal` | Between streets: the average over all cards that can come |

**A showdown with one running sum.** The hands of both players are sorted by strength once per river. Winning, a tie and losing can then be written as *half × (weaker hands + weaker or equal hands) − put in × all hands*, so one walk over the sorted hands is enough.

**Suits that play the same.** On K♥7♥2♣, nothing changes if spades and diamonds swap places. The turn cards 5♠ and 5♦ then have the same solution, with the suits of the hands swapped. This only counts if the ranges stay the same too: one exact hand in a range is enough to rule a swap out. The page only solves one card of each such group:

| Flop | Turn and river orders solved |
|---|---|
| Three suits (K♥7♦2♣) | 2,352 |
| Two hearts (K♥7♥2♣) | 1,429 |
| Three hearts (K♥7♥2♥) | 675 |

**Memory.** What the solver has to remember is kept as 16-bit numbers, if the card can do that. This halves the memory. The accuracy is then limited to about 0.01% of the pot, far below the 0.1% that the page offers. The rest is working space: if it doesn't fit your memory limit, the turn cards are done in batches, which is a little slower.

**Which one solves.** When you open the Solver, a small flop is solved on the card for a moment. The card is used if it has at least a twentieth of the speed of the one the page was measured on, and otherwise the processor is. Slower cards get their work in smaller pieces, so the screen stays smooth. If the card runs out of memory or stops, the processor starts the solve again.

### Checked against the processor

Tests on GitHub have no graphics card, so this was checked by hand in Chrome on an RTX 5060 Ti:

- The strategy found by the card was copied into the processor's tree, with every suit filled in, and the processor measured how far it is from perfect. On seven boards, with and without suits that play the same, both gave the same accuracy to within 0.0001% of the pot after 40 rounds.
- 16-bit and 32-bit numbers were equally exact in lines that are often played and in lines that almost never are.
- In the pot above, the big blind's EV is 2.25 bb on the card and on the processor.
- With three players, the same copy was made on five river, turn and flop spots. Both gave the same accuracy and the same value for every hand, to four decimals.
- Chrome's graphics process was crashed on purpose in the middle of a solve. The processor finished it.

## Solving on several threads

[`src/solver/`](../src/solver)

Without a fast graphics card, the processor solves. A flop tree can need hundreds of megabytes and many seconds per iteration, so solving happens away from the page:

```mermaid
flowchart LR
  UI["Page<br/>(solver, practice, equity)"] -- "solve / report / values" --> W["Solver thread<br/>(worker.js)"]
  W -- "fast graphics card" --> G["Graphics card<br/>(gpu.js)"]
  W -- "otherwise" --> C["Coordinator<br/>first street"]
  C -- "cards 0, K, 2K…" --> H1["Helper thread 1"]
  C -- "cards 1, K+1, 2K+1…" --> H2["Helper thread 2"]
  C -- "…" --> HK["Helper thread K"]
```

- The page never blocks: it talks to one **solver thread** (a module Web Worker) through [`client.js`](../src/solver/client.js), and solves inline only if workers are unavailable.
- The solver thread keeps the **first street** in a `Coordinator`. Each chance node at the end of that street is a "stub".
- Everything after a stub is split between **helper threads** by card: with K helpers, helper *k* owns the subtrees for cards *k*, *k + K*, *k + 2K*… Each helper builds and stores only its own part of the tree.
- On every iteration the coordinator walks the first street and, at each stub, asks every helper for its share of the values. Then it adds the shares together.
- Before solving, `estimate()` builds the tree shape without allocating it, so the page can show the memory needed and refuse spots that don't fit your memory limit. This counts the strategy tables. The threads and the tree itself take 2 to 3 GB more on big flops: a 9.3 GB solve used 11.8 GB in Chrome.
- Chrome keeps the arrays of a whole tab, with all its threads, in one space of 16 GB. That is why the memory limit goes up to 16 GB.

Splitting the work this way gives exactly the same numbers as solving on one thread. The tests check this.

`report` describes one step of the hand: both ranges, and for a decision the strategy, EV and equity of every hand of the player who acts. When no more betting is possible, it gives the part of the pot each player wins. `values` returns the EV and equity of every hand at the start of the spot for **both** players. The two EVs add up to the pot at any point of a solve, which is how the tests check the solver.

## Practice

[`src/ui/practice.js`](../src/ui/practice.js) · [`src/engine/practice.js`](../src/engine/practice.js) · [`src/engine/explain.js`](../src/engine/explain.js)

Practice solves one spot and then plays hands on it. The button raised and the big blind called, with the ranges of the preflop table. Your hand and the solver's hand are drawn from those ranges, and the solver plays its hand by its own strategy, with the right chance for every action. A flop is solved to 1% of the pot with bets of 33, 75 and 150% for the button, 75% on the turn and river, and a raise on the flop. The big blind always checks first on the flop, which is nearly always right after only calling. This keeps the solve to about 2 GB. With a lower memory limit, the button gets one or two sizes less. Turn and river spots start after both players checked, have bets of 50, 100 and 150% for both players, and take a moment.

**The question comes before the answer.** The cards and your options are on the table at once, and the spot is solved while you think. The options don't depend on the solve: they follow from the bet sizes. If you choose before the solve is done, your choice is kept and judged as soon as the answer is there.

If the other player acts before you, their action would normally come from the solve. For the first question it is drawn by how often the solver takes each action on random boards:

| Who acts before you | Check | Small bet | Medium bet | Big bet | Measured on |
|---|---|---|---|---|---|
| Flop: the button, after a check | 54.5% | 19% (a third of the pot) | 11% (75%) | 15.5% (150%) | 24 flops |
| Turn: the big blind | 91.7% | 5.3% (half the pot) | 1.8% (the pot) | 1.2% (150%) | 40 turns |
| River: the big blind | 75.9% | 19.9% (half the pot) | 3.1% (the pot) | 1.1% (150%) | 100 rivers |

After the solve, the other player gets a hand that fits: every hand they can have counts as often as the solver plays it this way on this board. All later actions in the hand, and all later hands on the same cards, come from the solve itself. The price of this is that you may face a bet that is rare on this very board. As the button on the turn or river, that is 1 or 2 of 100 questions, if rare means less than 1% of the time. The verdicts stay usable there. Compared with a much more exact solve, on 14 turns and 50 rivers, a mistake was missed for 1 to 4% of the choices after such a bet, and for about 1% after a common one.

**What a decision costs** is the value of the best choice minus the value of yours. Both are worked out against the solver's strategy, and count on you playing as well as possible afterwards (`report(path, 'br')`). The average strategy can't be used for this. It has hardly learned how to go on after an action it never takes, so it would make that action look too bad: on K♥7♦2♣5♠, by 0.2 to 0.6 bb on average.

A solve is not exact, so small differences mean nothing. An action is good if it is within 1.5% of the pot of the best one, or if the solver takes it at least a quarter of the time. A good action costs nothing. The "best choice" is the good action that the solver takes most, so now and then another one shows a slightly higher value.

**The reasons** use only numbers from the solved spot:

| What is said | Where it comes from |
|---|---|
| How often your hand wins | Equity against every hand the other player can have at this point |
| The price of a call | The call divided by the pot after calling |
| How often the other player folds | Their strategy after your bet, without the hands that your cards make impossible |
| A bet is for value or a bluff | Your equity against the hands that don't fold: at least half is value |
| Why not another size, a raise or a check | The same numbers for that action, and the difference in value |
| "There is more betting to come" | Your equity is enough for the price, but the value of calling is not |

Equity counts as if nobody bets again. The value of an action includes all later betting, so when the two disagree, the value decides.

## Push/fold and ICM

[`src/engine/pushfold.js`](../src/engine/pushfold.js) · [`src/engine/shove.js`](../src/engine/shove.js) · [`src/engine/icm.js`](../src/engine/icm.js)

With a short stack, a normal raise already costs a big part of it, so the choice becomes all-in or fold.

**Small blind against big blind** is the simplest case: one player shoves or folds, the other calls or folds.

- It is solved with **CFR+** over the 169 hand classes, using the precomputed class-vs-class all-in equity table and exact card-removal counts for every pair of classes.
- The solver is generic: it takes the four possible outcomes (SB folds, BB folds, SB wins, BB wins) as payoffs for each player. Plug in chips and you get chip EV. Plug in prize-pool shares and you get ICM.
- A **white box** in an ICM chart marks a hand that chip EV would play differently.
- **ICM** uses the Malmuth–Harville model. The chance of each finishing order comes from stack sizes, with results memoised over subsets of players so even a 9-handed final table is instant.

At 10 bb with no antes, the solver gives the well-known equilibrium: the small blind shoves 58.3% of hands and the big blind calls 37.5%.

**The other seats** have more players behind them, and each one can call. The same method is used, with these additions:

- **At most two players can call.** Every player behind has one strategy for when nobody has called yet, and one for each player who may have called before. The page shows the first kind.
- **Two players all-in** use the exact equity table. **Three players** are compared on 600 dealt boards (300 with ICM), and the result is corrected with the exact equity against each single opponent. Cards held by the player's own hand are left out, but not cards that the two opponents would share.
- **With different stacks**, a call means all-in, side pots are paid out one by one, and the solver counts who finishes first, second and third. When two players go out together, the one with more chips finishes higher.
- **With ICM, folding is worth more than it seems**, because the players behind may knock each other out. So the page first solves what happens when everybody up to the small blind folds, then the button, and so on back to the seat you chose.

| 10 bb, no antes | Shoves | Calls: HJ | CO | BTN | SB | BB |
|---|---|---|---|---|---|---|
| UTG | 16.2% | 7.7% | 7.6% | 8.0% | 8.5% | 10.3% |
| HJ | 19.9% | | 9.4% | 9.8% | 10.8% | 13.3% |
| CO | 25.5% | | | 12.1% | 14.3% | 17.5% |
| BTN | 32.7% | | | | 18.2% | 24.3% |
| SB | 58.3% | | | | | 37.5% |

**How exact is it?** In the spots tested, no player could gain more than about 0.001 bb a hand by playing differently. Other sets of dealt boards usually move the ranges by 1 or 2 points, and by up to 4 at 5 bb with antes, in hands where going in and folding are worth nearly the same. The limit of two callers was checked against a much slower program without it: from 5 bb up, playing this page's shoves in the full game costs at most 0.002 bb a hand. At 3 bb it costs 0.04 bb, because many players call, so the other seats start at 5 bb.

## The preflop table

[`src/engine/table.js`](../src/engine/table.js) · [`src/engine/table-solver.js`](../src/engine/table-solver.js) · [`tools/build_table.mjs`](../tools/build_table.mjs)

Before the flop, the Solver page covers all six seats. It has 16,137 decisions, so it is solved in advance and the page only looks up the answer. The same goes for [a limp](#a-limp). Only [a raise of another size](#a-raise-of-another-size) is solved on your computer.

**The rules.** 100 bb each, no antes. Nobody limps, unless [you say so](#a-limp). The first raise is to 2.5 bb (3 bb from the small blind). A 3-bet is 3 times the raise in position and 4.5 times out of position, a 4-bet is 2.2 or 2.6 times, plus one more bet for every caller. After a 4-bet the only raise left is all-in. At most three players see a flop, but an all-in can always be called.

**Solving.** Discounted CFR over the 169 hand classes, for all six players at once. With more than two players, CFR has no guarantee of reaching a perfect equilibrium, so the build script measures the result instead: how much each seat could still gain by playing perfectly against the others.

After 600 rounds, no seat could gain more than 0.003 bb per hand. All seats' results add up to 0.02 bb instead of exactly 0, because of the approximations below. The first raise comes from:

| UTG | HJ | CO | BTN | SB |
|---|---|---|---|---|
| 17.4% | 20.5% | 25.8% | 49.0% | 30.9% |

Facing the button's raise, the big blind folds 48.0%, calls 36.2% and 3-bets 15.8%. The [two-player model](#where-the-bonuses-come-from) the bonuses were measured with, which uses a slightly different button range, gives 47.5%, 36.9% and 15.5%.

**What a flop is worth.** Play after the flop is not solved. Instead:

- **Two players, single-raised or 3-bet pot:** equity plus a [bonus per hand](#where-the-bonuses-come-from). The bonuses were measured for the big blind against the button and are used for every pair of seats, so the other seats are less certain.
- **Two players, 4-bet pot:** equity plus the fixed Medium edge for the player in position.
- **Three players:** each hand's equity against both opponents at once, from 400 dealt boards for every set of three hands, plus the Medium edge for the last player to act.
- **All-ins:** exact equity with two players, dealt boards with three, and an estimate from the equities against each opponent with four or more. Pots with three players that come up less than once in 100 million hands use that estimate too.

Two weak spots follow from this. 4-bet pots only have the fixed edge, so players facing a 3-bet probably go all-in too often instead of making a 4-bet. And nothing was measured for three players, so those pots are the least certain.

Folded players' cards are ignored, which slightly changes what the players behind them are likely to hold.

**Lines nobody should take.** You can pick any action, also ones a good player never takes. So that the answers after them still make sense, every player takes a "wrong" action 0.2% of the time while solving, mostly with hands that lose little by it. The page marks such lines as a rough guess.

No published charts are used, and nothing was adjusted to match one.

### A raise of another size

[`src/solver/table-worker.js`](../src/solver/table-worker.js)

The table knows one size for every raise. When you type another one, the page builds the part of the table that follows it and solves that part in a thread of its own. Everyone starts with the hands they have at that point, the raiser picks the hands for your size, and all answers have the usual sizes: 3 times the raise, 4.5 times, and so on.

| Button raises to | Button raises | Big blind folds | Calls | 3-bets |
|---|---|---|---|---|
| 2 bb | 46.7% | 26.8% | 57.2% | 16.0% |
| 2.5 bb (table) | 49.0% | 48.0% | 36.2% | 15.8% |
| 3 bb | 45.3% | 60.2% | 24.8% | 15.0% |
| 4 bb | 39.1% | 74.5% | 12.9% | 12.6% |
| 5 bb | 35.1% | 80.7% | 8.4% | 10.9% |

The big blind's numbers are within 0.2 points of a solve with eight times as many rounds. Four things make it fast enough for a page:

- **It begins with the table's answers** to the usual size, instead of from nothing.
- **Lines that come up less than once in 10,000 hands** are worked on every 16th round only.
- **Fewer rounds where the part is bigger:** 1,500 after a button raise, 200 after a raise from the first seat.
- **Counting the cards a range leaves for the others** is done with one sum for each rank, not hand by hand. A test checks that both ways give the same number.

| First raise, to 4 bb | UTG | HJ | CO | BTN | SB |
|---|---|---|---|---|---|
| Decisions after it | 11,935 | 2,939 | 524 | 68 | 6 |
| Time (Ryzen 7 9700X) | 8 s | 5 s | 2 s | 1 s | 0.2 s |

With 200 rounds, the first seat is the least exact. Against a much longer solve of a raise to 4 bb from there, the next player's numbers are off by up to 2 points: 93.8% folds, 3.1% calls and 3.0% 3-bets, instead of 93.1%, 2.2% and 4.7%.

The [bonuses](#where-the-bonuses-come-from) were measured with raises to 2.5 bb and 3-bets to 11.5 bb. After a much bigger raise there is less money behind, so they fit less well.

### A limp

[`tools/build_limps.mjs`](../tools/build_limps.mjs)

To limp is to call 1 bb as the first player in. The table itself has no limps, to keep it small. But many real players do it, so you can type 1 in the size box. A limp always costs the same, so its answers are solved in advance: 21,173 decisions, for a limp from each of the five seats after everyone before it folded.

**The rules.** The players behind can fold, call 1 bb or raise. The big blind can check. A raise is to 4 bb over one limper and 5 bb over two, plus 1 bb if a limper acts later after the flop. From there on, everything goes by the rules of the table. With the big blind, at most three players see a flop, so there is room for one more call.

**Which hands does a limper have?** This matters more than anything else here, and no solver can know it. So there are two kinds to choose from:

- **Weaker hands, and raises the best.** This player limps with the hands the button would open, but not with those that are good enough to raise from the first seat. That is 31.5% of hands, from any seat. It is what many casual players do. Both ranges come from the table itself.
- **Every good hand, even aces.** This player never raises first and picks the best hands to limp with. The solver finds them, like it does for a raise of another size.

How often the players behind raise, if everyone between them and the limper folds:

| Who limps | Hands they limp | HJ | CO | BTN | SB | BB |
|---|---|---|---|---|---|---|
| UTG, weaker hands | 31.5% | 17.5% | 23.7% | 41.0% | 24.0% | 27.5% |
| UTG, every good hand | 13.8% | 3.1% | 4.2% | 5.5% | 6.5% | 3.0% |
| BTN, weaker hands | 31.5% | | | | 24.2% | 27.5% |
| BTN, every good hand | 45.1% | | | | 14.7% | 11.8% |
| SB, weaker hands | 31.5% | | | | | 89.7% |
| SB, every good hand | 69.2% | | | | | 27.9% |

Good players do limp from the small blind, with strong hands too. Against them, the second kind is the better choice.

After the limp, both kinds play as well as they can. A real limper may call raises more often than that.

**How exact is it?** After 4,000 rounds, no player could gain more than 0.0054 bb a hand by playing differently, with the limper's hands as given.

**What a flop is worth.** With two players, a limped flop uses the measured bonuses of a single-raised pot. To check this, limped flops were solved with real ranges and compared with both estimates that the table has. The table shows the typical miss per hand:

| Pot | Flops | Player | Fixed edge | Bonus of a raised pot |
|---|---|---|---|---|
| Button limps, big blind checks (2.5 bb) | 24 | Big blind | 0.155 bb | **0.051 bb** |
| | | Button | 0.244 bb | **0.093 bb** |
| Small blind limps, big blind checks (2 bb) | 24 | Small blind | 0.302 bb | **0.155 bb** |
| | | Big blind | 0.234 bb | **0.222 bb** |
| UTG limps with weaker hands, big blind checks (2.5 bb) | 12 | Big blind | 0.161 bb | **0.108 bb** |
| | | UTG | 0.178 bb | **0.147 bb** |
| UTG limps with weaker hands and calls the button's raise (9.5 bb) | 12 | UTG | 0.715 bb | **0.353 bb** |
| | | Button | 1.005 bb | **0.510 bb** |

The small blind's limp is the weakest spot: there the estimate gives the small blind 49% of the pot, and the solved flops 55%.

After the flop, a limped pot has much money behind for its size. With three players, planning raises on the flop often needs 5 to 7 GB, more than the usual limit. The page then leaves them out and says so.

### Where the bonuses come from

A hand's equity alone doesn't say what a flop is worth: the player in position wins more than that, and some hands play better than others. The table uses two kinds of bonus:

- **The fixed edge**, for 4-bet pots and three players: in-position share = *e* + 0.4 × *e* × (1 − *e*), where *e* is equity. It is largest for close matchups and vanishes for hands that are far ahead or behind. This is the "Medium edge" above.
- **The measured bonuses**, for single-raised and 3-bet pots, one number per hand:

  > in-position share = e(i, j) + x(i) − y(j)  and  out-of-position share = 1 − in-position share

The measured ones come from one long run with the big blind against a 2.5 bb button open, 100 bb deep, 3-bet to 11.5 bb, 4-bet to 25.5 bb:

1. Solve a small two-player model of that spot, with the fixed edge.
2. Take both ranges, the pot and the stacks for the single-raised and the 3-bet pot, and solve 24 flops of each with the postflop solver. The flops and their weights were chosen to look like all 1,755 different flops together. No solver results or published charts were used for that.
3. Measure each hand's **realization**, its total EV divided by its total equity over all the flops: R = Σ EV ÷ (pot × Σ equity). The noisier a hand's result, the more it is pulled towards hands with similar equity.
4. Fit *x* and *y* to that, solve the small model again, and repeat with the new ranges, 3 rounds in all. Later rounds count more.

| Big blind | Before | Round 1 | Round 2 | Round 3 (final) | Uncertainty |
|---|---|---|---|---|---|
| Fold | 30.8% | 46.4% | 46.4% | **47.5%** | ± 6.4 |
| Call | 61.5% | 39.7% | 38.4% | **36.9%** | ± 7.1 |
| 3-bet | 4.5% | 13.9% | 15.1% | **15.5%** | ± 0.9 |
| All-in | 3.2% | 0.0% | 0.0% | **0.0%** | ± 0.0 |

- **Folding against calling is the uncertain part.** For 28% of the big blind's hands, the two are within 0.2 bb of each other, so a small change in what they win moves them between the two. Uncertainty is how much the answer moves when a sixth of the flops is left out.
- **The bet sizes matter.** The flops were solved with 33% of the pot on the flop, 75% on the turn and 75% on the river, and no raises. Raises change how often players bet much more than how much they win: on K♥7♦2♣ the big blind wins 2.25 bb with raises on the flop, and 2.18 bb without.

The page doesn't need to measure anything: the result is in [`data/table-bonuses.json`](../data/table-bonuses.json). The tool that measured it, Calibrate, was part of the app until version 3.4.0. [Its code](https://github.com/SolomonLoveOrange/poker-gto-lab/blob/448dec1/src/engine/calibrate.js) and [a full description](https://github.com/SolomonLoveOrange/poker-gto-lab/blob/448dec1/docs/how-it-works.md#calibrating-the-big-blind-model) are still in that version.

## Equity calculator

[`src/engine/equity.js`](../src/engine/equity.js) · [`src/ui/equity.js`](../src/ui/equity.js)

Equity is how often a hand wins if nobody bets again. A tie counts as half a win.

- **Preflop** equity is looked up in the class-vs-class table, so all suits of a hand get the same number.
- **On a board**, equity is exact: the solver's showdown code enumerates every remaining turn and river card, with card removal.
- **The number of a hand depends on what it plays against.** Each hand in one range is compared with the whole range of the other player, so the same hand can have a different number for each player.
- **The total of a player** is the average over all hands. Each hand counts by its weight times the number of hands the other player can hold at the same time. For example, with AA and QQ against a range full of aces on an ace-high board, AA is dealt much less often than QQ. The tests compare the totals with a full count of every pair of hands and every card to come.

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
| `data/table-bonuses.json` | What each hand wins after the flop beyond its equity, used to solve the preflop table | Measured once, with version 3.4.0 ([how](#where-the-bonuses-come-from)) |
| `data/table6.bin` | Every hand's strategy at every decision of the preflop table, in steps of half a percent, compressed | `node tools/build_table.mjs` |
| `data/limps-weak.bin`, `data/limps-all.bin` | The same for every decision after a [limp](#a-limp), for the two kinds of limper. Loaded when somebody limps | `node tools/build_limps.mjs` |
| `data/three-way.bin` | How much of the pot each of three hands wins, for every three of the 169 hand classes, from 400 dealt boards, in steps of 2%, compressed. Loaded only for a preflop raise of another size | `node tools/build_table.mjs 0` |
| `data/sample-hands.txt` | 400 sample hands played by simple bots, for the hand review demo | `python3 tools/gen_hands.py 400 1 > data/sample-hands.txt` |
