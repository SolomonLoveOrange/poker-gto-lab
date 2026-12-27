# Changelog

All notable changes to GTO Lab. Versions follow [Semantic Versioning](https://semver.org/).

## [3.18.0] - 2026-12-27

### Added
- **Limping before the flop.** On the Solver page, type **1** in the size box when nobody has come in yet, and that player only calls 1 bb. The others can then fold, call or raise, the big blind can check, and the hand goes on to the flop, turn and river as usual, with two or three players.
  - No waiting: the answers are solved in advance, for a limp from each of the five seats. They are in two new files, loaded only when somebody limps (1.3 and 1.6 MB).
  - **Two kinds of limper.** Pick whether this player limps with weaker hands and raises the best, or limps with every good hand, even aces. It matters a lot: after a limp from the first seat, the button raises 41% of hands against the first kind and 5.5% against the second.
- Raises over a limp can have any size too, like all other raises.

The [write-up](docs/how-it-works.md#a-limp) has the rules, the numbers and how exact they are.

Three new tests (98 in total).

## [3.17.0] - 2026-12-25

### Changed
- **Practice shows the question at once.** Your cards and all your options are there as soon as you press "Deal a spot", and the answer is worked out while you think. If you choose before it is ready, your choice is kept, and the result appears by itself. Time until you can choose:

  | Start on | Before, without a graphics card | Before, on an RTX 5060 Ti | Now |
  |---|---|---|---|
  | Flop | 49 to 80 s | 2.4 s | 0.01 s |
  | Turn | 5 s | 0.7 s | 0.01 s |
  | River | 0.3 to 0.7 s | 0.2 to 0.8 s | 0.01 s |

- "Deal a spot" also works while a spot is still being solved. The old solve is given up, and you get new cards.
- **The Trainer prepares the next question while you read the last answer**, so a new push/fold or ICM question takes 1 ms instead of about 100.

If the other player acts before your first question, that action is now drawn from averages over random boards, because the solver's own answer isn't there yet. The [write-up](docs/how-it-works.md#practice) has the numbers.

Three new tests (95 in total).

## [3.16.0] - 2026-12-25

### Added
- **Hands with three players go on after the flop.** Until now they stopped there. Deal the flop, turn and river as usual: every player's strategy, EV and equity is there at each step, with the bet size box, your own two cards and the Random button. The panel on the right shows what both opponents can have.
  - When somebody folds, the hand goes on with the two who are left.
  - On an RTX 5060 Ti, a flop takes 11 to 45 seconds with one bet size and 16 to 63 seconds with two, and up to 3.8 GB of memory. Without a graphics card it takes about 75 seconds, with one size and no raises.
- **"Also plan bets on the river"**, a button for flops with three players. It starts off unless your computer can do it within a minute, because in most pots it is four to five times slower and needs 7 GB or more. On two flops it moved a player's EV by up to 0.29 bb.

Pots with three players are less certain than pots with two. The [write-up](docs/how-it-works.md#three-players-after-the-flop) says why, and how large the errors are.

### Fixed
- An EV of zero was sometimes shown as −0.00.

Ten new tests (92 in total). Pots with two players give the same answers as before.

## [3.15.0] - 2026-12-25

### Added
- **A box for any bet size.** If somebody bets or raises an unusual amount, type it in bb on the Solver page. The page works out the best answers to that size, before the flop and on every street. The usual sizes stay as buttons, and the answers use them.
  - **Before the flop**, this takes 1 to 9 seconds, longest for a raise from the first seat. The size matters: the big blind folds 48% against a button raise to 2.5 bb, and 81% against 5 bb.
  - **After the flop**, it takes 1 to 3 seconds on an RTX 5060 Ti for a bet after a check, or for a raise. A flop bet by the first player takes as long as a normal flop.
- `data/three-way.bin`: how often every three hands win against each other. It is 0.8 MB, and the page loads it only when you type a size before the flop.

### Changed
- The program that solves the preflop table moved from `tools/` to `src/engine/`, because the page now uses it too. The table itself is the same.

Eight new tests (82 in total).

## [3.14.0] - 2026-12-25

### Added
- **Pick your own two cards on the Solver page, and see what to do with them.** Or click a hand in the grid, then its suits on the right. The page keeps your cards for the whole hand. After the flop, the answer is for exactly those cards and suits.
- **No roll when the choice is clear.** If the solver takes one action at least 90% of the time, the page marks it.
- **A Random button for close choices.** It rolls a number from 1 to 100 and marks an action, as often as the solver plays each one. Actions under 5% are left out.
- **An answer for hands the solver would not have.** They are solved with a very small weight, so the other player's strategy hardly changes. After an unusual action on the same street, the page shows what each action is worth.

### Changed
- Cards in a player's hand can no longer be dealt on the board.

Three new tests (74 in total).

## [3.13.0] - 2026-12-25

### Added
- **Solving on the graphics card.** With WebGPU, a flop takes seconds instead of minutes. On an RTX 5060 Ti, a single-raised pot on K♥7♦2♣ takes 5 seconds instead of 84, and 15 seconds instead of about 4 minutes with all six bet sizes. The turn and river take less than a second.
- The page tests your card when you open the Solver. If there is no card, or it is too slow, the processor solves as before. If the card stops in the middle of a solve, the processor takes over.
- **"Solve on"** in Solver settings, to choose between the graphics card and the processor.

### Changed
- On the card, turn and river cards that play the same are solved once. A flop with two cards of the same suit takes about half the time.
- With a fast card, all six bet sizes are on from the start in every pot, and the memory limit starts at 4 GB.
- Practice on the flop is ready after a few seconds.

Six new tests (71 in total).

## [3.12.0] - 2026-12-23

### Added
- **Pick a hand by clicking two cards** on the Equity page. Each player has either one hand or a range.
- With ICM, a line above the push/fold charts says what a white box means: different from chip EV.

### Changed
- **The Equity page works out every change at once.** There is no Calculate button any more, and no old numbers next to new cards.
- The grid says whose hands it shows and what they play against. It only shows ranges: for one hand, the big number is the answer.
- If both players would need the same card, the page says so.

### Fixed
- **An exact hand typed in the range editor lost its suits.** A♥Q♥ became any AQ suited, on the Equity page and in your own spot on the Solver page. On K♥7♥2♣ against a pair of twos, that showed 8.2% instead of 25.6%.
- **The two totals on the Equity page were off when both players had a range**, and did not add up to 100%. The error was under one point with wide ranges, but up to 20 points with very small ones. Hands played part of the time also counted too much before the flop.
- A win rate that rounds to 0% was shown as an empty box.
- About one in twenty "ICM shove" questions in the Trainer stopped with an error.

Four new tests (65 in total).

## [3.11.0] - 2026-12-23

### Added
- **Push/fold from every seat.** Choose who goes all-in (UTG, HJ, CO, BTN or SB) and see that player's hands, and the calling hands of everyone behind. Before, there was only the small blind against the big blind.
- **ICM from every seat**: fill in the stack of each seat, and leave a seat empty if nobody sits there. Side pots are counted.

### Changed
- The seats before the small blind take up to 2 seconds to work out, and up to 5 seconds with ICM. A chart you have already seen comes back at once.

### Fixed
- **With ICM, the outlined hands had no visible outline.** They show which hands play differently than in chip EV.

Six new tests (61 in total).

## [3.10.0] - 2026-12-23

### Added
- **A bet of 150% of the pot**, everywhere:
  - on the Solver page, as a sixth size on the flop, and always on the turn and river;
  - as a button in your own spot;
  - in Practice: 33, 75 and 150% on the flop, and 50, 100 and 150% when you start on the turn or river.

### Changed
- Hands opened from Hand review have all six sizes on the turn and river. They had one to three before.
- A new spot in Practice takes longer to solve because of the extra size: about 15 to 20 seconds more on a flop, and a few seconds more on a turn.
- When there is more than one other bet size, the reasons in Practice say which one they mean.

One new test (55 in total).

## [3.9.0] - 2026-12-23

### Added
- **Flop practice.** Play a hand from the flop to the river against the solver. Your computer solves the flop once, which takes about 40 seconds on a fast desktop. After that you can play any number of hands on it without waiting.
- **Every decision is explained**: what your hand is and how often it wins, the price of a call, how often the other player folds, how you do against the hands that stay, and what is wrong with the other choices. All of it is worked out from the solved spot. The reasons stay in the list, so you can read them again after the hand.
- Practice waits for you to press Next, shows what both players did, and can deal a new hand on the same cards.

### Changed
- Practice uses the same preflop ranges as the Solver page: the button raises and the big blind calls.
- Turn practice has raises and a second bet size for the big blind.
- A choice that the solver often makes itself is no longer called a mistake when it looks slightly worse only because the solve is not exact.

### Fixed
- **Practice made mistakes look more expensive than they are.** The price of an action the solver never takes counted on bad play later in the hand. In a test on one turn this added 0.2 to 0.6 bb on average. Now it counts on good play from then on.

Five new tests (54 in total).

## [3.8.0] - 2026-12-23

### Removed
- **The examples menu** in your own spot. The form starts with a normal flop, button against big blind, that you can change. To start from any other hand, play it at the top of the page and press "Edit or save this spot".

### Changed
- The ranges in your own spot say what they are: the hands a player can still have on the street the spot starts on, such as "Hands BB can still have on the river". An opening chart is only right for a player who opened and is now on the flop.

## [3.7.0] - 2026-12-23

### Changed
- **Your own spot has buttons for the bet sizes** instead of boxes to type in. Each player gets 33, 50, 75, 100 and 125% of the pot, and raises and all-in can be turned on or off.
- When you deal the turn or river in your own spot, that street is solved again with all five sizes, as in hands from the table. A player who may not bet or raise at the start can't do it later either.
- If your own spot needs more memory than your limit, a button raises the limit.
- Saved spots still open, with the sizes they had for the street they start on. Raises in them are now 60% of the pot, once per street.

### Removed
- Typing other bet and raise sizes, a list of sizes for each street, and more than one raise in a row.

### Fixed
- In your own spot, choosing another opening chart now also changes the player's name. It kept the name of the example or hand the spot started from, such as BB and BTN.

Two new tests (49 in total).

## [3.6.0] - 2026-12-23

### Added
- **Memory limits of 12 and 16 GB** in Solver settings, for big spots you set up yourself. 16 GB is the most Chrome gives one tab. Tested up to a 9.3 GB solve.

### Changed
- Solver settings explain what the memory limit does and how much RAM it needs.
- Memory is reserved in slightly smaller blocks, so that more of Chrome's 16 GB can be used.

## [3.5.0] - 2026-12-23

### Removed
- **The big blind tool and Calibrate**, from the bottom of the Solver page. The page itself covers the big blind at 100 bb, and doesn't need them: the results measured with Calibrate are part of its preflop ranges. For other stacks, antes or your own opening ranges before the flop, use version 3.4.0.
- The tests for those two tools. One new test checks that the page's code only uses elements that exist (47 tests in total).

### Changed
- No strategy has changed: the ranges and the solver are the same as in 3.4.0.

## [3.4.0] - 2026-12-23

### Added
- **Five bet sizes after the flop**: 33, 50, 75, 100 and 125% of the pot. The turn and river always have all five, and are solved again when you deal the card, which takes a few seconds at most on a fast computer.
- **Choose the sizes on the flop.** The page shows the time and memory of your choice, and can raise the memory limit for you with one click.
- Raises are now possible on the turn and river of every hand that starts before the flop.
- Buttons show each bet in bb and in % of the pot.
- Two more tests (67 in total).

### Changed
- The menu for raises is gone: one raise per street is always allowed in these hands.
- Bigger bets have darker reds, with a different shade for each size.
- The time limit is 5 minutes by default (it was 2).

## [3.3.0] - 2026-12-23

### Added
- **One page for the whole hand.** The Preflop page and the Postflop solver are now one **Solver** page. A hand runs from the first preflop decision to the river: pick each player's action, deal the flop, turn and river, and see every hand's strategy at each step.
- The flop is solved as soon as you deal it. After that every step opens at once, and going back to an earlier step, also before the flop, keeps the solved flop.
- The hand ends with a fold, an all-in or a showdown. The page then shows both ranges and how much of the pot each player wins.
- Raises can be set for each street. The page shows the time and memory of each choice.
- Six more tests (65 in total).

### Changed
- Flops now allow raises on the flop. Without them, both players bet the flop far too often. The flop example and the flops from Hand review use this too.
- Setting up your own spot, saved spots, the solver settings, the big blind tool and Calibrate are at the bottom of the Solver page.
- Old links to the Preflop page open the Solver page.

## [3.2.0] - 2026-12-23

### Added
- **Preflop table**: go round a six-handed table, pick an action for each player and see every hand's strategy at each decision. Click a seat to fold round to it, or an earlier action to go back. The ranges are solved in advance, so the page answers at once.
- At the end of the betting, the page shows the hands each player gets there with. Flops with two players open in the postflop solver.
- `tools/build_table.mjs`, which solves the table and rebuilds its data file.
- Five more tests (59 in total).

### Changed
- The big blind tool and Calibrate are now under *Advanced* on the Preflop page.

## [3.1.0] - 2026-12-23

### Added
- **Calibrate** on the Preflop page: solves a fixed sample of flops for the single-raised and 3-bet pots, measures how much of the pot each hand really wins, and solves preflop again with those results. Choose Quick (12 flops, 2 rounds), Accurate (24 flops, 3 rounds) or your own flops, rounds and accuracy. It shows the estimated time, progress, the strategy before and after, how uncertain the result is and how much the last round changed it.
- **Measured** in the Position edge menu. Results are saved for the exact setup (opener, range, sizes, stack and antes).
- Stop a calibration and go on later: finished flops are kept.
- **Preflop → solver**: open the single-raised, 3-bet or 4-bet pot in the postflop solver, with both ranges, the pot and the stacks filled in.
- The solver can return EV and equity at the start of a spot for both players, and take different bet sizes on each street.
- Tests for calibration, the real solver threads, short stacks and the new preflop links (54 tests in total).

### Changed
- The Inter font is now part of the project, so the app no longer loads anything from other servers.
- The README lists known limits instead of a roadmap. This is the finished version.

### Fixed
- On the Preflop page, the default sizes gave an error with stacks of 25 bb or less.
- Pressing Stop while a solve was still waiting to start had no effect.
- After the solver thread crashed, the page waited forever. The next solve now starts a new thread, and a failed solve gives its memory back.
- With many threads, the solver reserved noticeably more memory than it needed.
- The equity calculator did not work on a board when the browser has no Web Workers.

## [3.0.0] - 2026-12-21

### Added
- **Whole-game postflop solver**: flop, turn and river spots in one tree, with chance nodes that deal every turn and river card. Pick a card or deal a random one while browsing the tree.
- **Multi-threaded solving** with Web Workers, plus settings for accuracy, time limit, memory limit and CPU threads. The memory a spot needs is shown before solving.
- **Preflop model** for big-blind defence: fold, call, 3-bet, 4-bet and all-in, with a position-edge setting.
- **Practice** mode: play turn and river spots against the solver and see the EV cost of each decision.
- **Equity calculator**: hand or range against hand or range, exact on any board.
- **Hand → solver**: send any heads-up street from the hand replayer to the postflop solver.
- **ICM drills** in the trainer: bubble, final-table and Sit & Go shove and call spots.
- Test suite (26 tests) and automatic test runs on GitHub Actions.
- Scripts that rebuild the equity table and sample hands exactly.

### Changed
- Code reorganised into `src/engine`, `src/solver` and `src/ui`.
- The solver page draws only the newest node, so fast clicking can't mix up two nodes.

## [2.0.0]

### Added
- New dark interface with a sidebar, made for big screens.
- Push/fold with **ICM** (Malmuth–Harville), with bubble, final-table and Sit & Go presets.
- **Saved spots** and editable **My charts**.
- **Hand replayer** in hand review.

## [1.0.0]

### Added
- River solver, push/fold calculator, opening charts, trainer and hand-history analyser.
