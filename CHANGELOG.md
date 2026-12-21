# Changelog

All notable changes to GTO Lab. Versions follow [Semantic Versioning](https://semver.org/).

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
