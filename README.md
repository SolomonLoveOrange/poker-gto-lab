<div align="center">

<img src="assets/favicon.svg" width="72" alt="GTO Lab logo">

# GTO Lab

**A poker GTO solver and study lab that runs entirely in your browser.**

Play a hand from the first preflop decision to the river and see how every hand should play.<br>
Study push/fold with ICM, practise against the solver and review your own hands. Free, private, nothing to install.

[![Live demo](https://img.shields.io/badge/demo-live-e5484d?style=flat-square)](https://solomonloveorange.github.io/poker-gto-lab/)
[![Tests](https://img.shields.io/github/actions/workflow/status/SolomonLoveOrange/poker-gto-lab/tests.yml?branch=main&label=tests&style=flat-square)](https://github.com/SolomonLoveOrange/poker-gto-lab/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-3f7ad6?style=flat-square)](LICENSE)
![Vanilla JavaScript](https://img.shields.io/badge/vanilla-JavaScript-f7df1e?style=flat-square&logo=javascript&logoColor=black)
![Dependencies: 0](https://img.shields.io/badge/dependencies-0-2ea56b?style=flat-square)

### [**▶ Try it live**](https://solomonloveorange.github.io/poker-gto-lab/) &nbsp;·&nbsp; [How it works](docs/how-it-works.md) &nbsp;·&nbsp; [Report a bug](https://github.com/SolomonLoveOrange/poker-gto-lab/issues)

<img src="docs/images/solver.png" alt="The solver on a K725 turn: the seats, the cards and the actions so far on top, and the button's strategy with five bet sizes for every hand on a 13 by 13 grid" width="100%">

</div>

## Features

| Tool | What it does |
|---|---|
| 🎯 **Solver** | One hand on one page, from the first preflop decision to the river. Pick what each of the six players does, deal the flop, turn and river, and see how every hand should play at each step, with its EV and equity after the flop. Bets of 33, 50, 75, 100 and 125% of the pot. |
| 🧩 **Your own spots** | Set up any flop, turn or river spot: board, ranges, pot, stacks and bet sizes for each street. Load examples and save spots. |
| 🧵 **Multi-threaded** | Splits big trees across your CPU cores with Web Workers. You choose the accuracy, time limit, memory limit and number of threads. |
| 🛡️ **Big blind tool and Calibrate** | At the bottom of the Solver page: big-blind defence for any stack, sizes and opening range. **Calibrate** measures the value of position from real flop solves. |
| ♠️ **Push/fold + ICM** | Short-stack shove and call ranges in chip EV, or with ICM for bubbles, final tables and Sit & Gos. |
| 📊 **Equity calculator** | Hand or range against hand or range, preflop or on any board. Results on a board are exact. |
| 🎮 **Practice** | Play turn and river spots against the solver and see how much EV each decision cost. |
| 🧠 **Trainer** | Quick drills for opens, shoves, calls and ICM spots, with a streak counter and a list of your mistakes. |
| 📝 **Hand review** | Import PokerStars or GGPoker hand histories, find leaks, replay hands and send any street to the solver. |
| 💾 **Saved spots** | Save solved spots and your own opening charts. They stay in your browser. |

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/images/preflop.png" alt="The start of a hand: the big blind facing a button raise"><br><sub><b>Solver</b>: a hand starts before the flop, one decision at a time</sub></td>
    <td width="50%"><img src="docs/images/pushfold.png" alt="Push/fold ranges at 10 big blinds"><br><sub><b>Push/fold</b>: shove and call ranges at 10 bb, with EV per hand</sub></td>
  </tr>
  <tr>
    <td><img src="docs/images/practice.png" alt="Practice mode: playing a river spot against the solver"><br><sub><b>Practice</b>: play a spot against the solver</sub></td>
    <td><img src="docs/images/replayer.png" alt="Hand review with the hand replayer"><br><sub><b>Hand review</b>: replay a hand, then solve any street</sub></td>
  </tr>
  <tr>
    <td><img src="docs/images/equity.png" alt="Equity calculator: AhKh against a button range on K72"><br><sub><b>Equity</b>: a hand against a range, exact on any board</sub></td>
    <td><img src="docs/images/trainer.png" alt="Trainer: an ICM shove drill on the bubble"><br><sub><b>Trainer</b>: ICM shove drills on the bubble</sub></td>
  </tr>
</table>

## Quick start

**Use it online:** open the [live demo](https://solomonloveorange.github.io/poker-gto-lab/). Nothing to install.

**Run it on your computer:** GTO Lab is plain HTML and JavaScript with no build step, but it must be opened through a local web server (browsers block ES modules and Web Workers on `file://` pages). Any of these work:

```bash
git clone https://github.com/SolomonLoveOrange/poker-gto-lab.git
cd poker-gto-lab

npm start                      # Node.js: serves on http://localhost:8080
# or
python -m http.server 8080     # Python: then open http://localhost:8080
```

In **VS Code**, install the *Live Server* extension, then right-click `index.html` → **Open with Live Server**.

## How it works

- **From the flop on:** your computer solves the hand when you deal the flop, and solves the turn and the river again with more bet sizes when you deal those cards. Discounted CFR (α = 1.5, β = 0, γ = 2), vectorised over all combos, with exact card removal and a linear-time showdown sweep. Chance nodes deal every turn and river card, so all-ins run out exactly.
- **Threads:** the first street stays on a coordinator thread, and later streets are split by card across helper threads. The result is identical to solving on one thread.
- **Memory:** the tree's size is worked out before solving, so the page can show what a spot needs and refuse spots that don't fit your limit.
- **Push/fold:** CFR+ over the 169 hand classes with a precomputed all-in equity table, for chip EV or ICM (Malmuth–Harville).
- **Before the flop:** the answers for the six-player table are solved in advance. All-ins use exact equity, and pots that reach the flop are shared by equity plus a position bonus. The bonus is either fixed, or measured per hand by solving a fixed sample of flops.

👉 The full write-up, with diagrams, is in **[docs/how-it-works.md](docs/how-it-works.md)**.

### Typical solve times

The built-in examples, measured on a single thread. Wider ranges and more bet sizes make trees bigger; more threads make them faster.

| Spot | Memory | Time to within about 1% of the pot |
|---|---|---|
| River (two or three sizes each, one raise) | about 1 MB | under 1 second |
| Turn (one or two sizes each, one raise) | about 15 MB | about 15 seconds |

A hand that starts before the flop, button against big blind on K♥7♦2♣, measured on an 8-core Ryzen 7 9700X with 15 threads at the default 0.5% accuracy:

| Pot | Bet sizes on the flop | Memory | Flop | Turn | River |
|---|---|---|---|---|---|
| Single-raised | 33, 75 (default) | 1.8 GB | 84 s | about 4 s | under 1 s |
| Single-raised | all five | 3.4 GB | about 4 minutes | about 4 s | under 1 s |
| 3-bet | all five (default) | 1.4 GB | 74 s | about 2 s | about 1 s |
| 4-bet | all five (default) | 0.1 GB | 6 s | under 1 s | under 1 s |

The page picks as many flop sizes as fit your memory limit and solve in about two minutes. It shows the time and memory of each choice before you deal the flop.

**Calibrate** solves many flops of about 1.2 GB each. On an 8-core Ryzen 7 9700X with 15 threads, one takes about 30 seconds: roughly 25 minutes for Quick (12 flops, 2 rounds) and 75 minutes for Accurate (24 flops, 3 rounds). The page estimates the time for your computer, and you can stop and go on later.

## Project structure

```
poker-gto-lab/
├── index.html              # the whole app shell and styles
├── assets/                 # icons and the font
├── src/
│   ├── app.js              # navigation and start-up
│   ├── storage.js          # saving (browser storage)
│   ├── open-charts.js      # opening-range charts
│   ├── engine/             # pure poker maths, no DOM: runs in the browser or Node
│   │   ├── poker.js        #   cards, hand evaluation, ranges
│   │   ├── postflop.js     #   game tree + Discounted CFR solver
│   │   ├── table.js        #   six-handed preflop table: rules and stored ranges
│   │   ├── preflop.js      #   big blind model
│   │   ├── calibrate.js    #   measures the preflop model's position bonus from flop solves
│   │   ├── flop-sample.js  #   the fixed flops used for that
│   │   ├── pushfold.js     #   push/fold equilibrium (CFR+)
│   │   ├── icm.js          #   Independent Chip Model
│   │   └── hand-history.js #   PokerStars / GGPoker parser and stats
│   ├── solver/             # multi-threaded solving with Web Workers
│   └── ui/                 # one module per page (solver.js and setup.js share the Solver page)
├── data/                   # equity table, preflop ranges and sample hands
├── tests/                  # node:test suite
├── tools/                  # scripts that rebuild the data files
└── docs/                   # write-up and screenshots
```

## Testing

```bash
npm test
```

Runs 67 tests with Node's built-in test runner (Node 22 or newer). No packages to install. Among other things, they check that:

- the hand evaluator ranks every category correctly;
- the solver reaches the textbook answer of a classic river toy game;
- the multi-threaded solver matches the single-threaded one exactly;
- the memory estimate matches the real tree;
- in the preflop model both players' shares add up to 1, their EVs add up to the pot, and a fixed edge gives the same answer as before calibration existed;
- the six-handed table gives the same answer as the big blind model when only two players take part;
- one hand can be played from the first decision to a showdown, with the right pot, stacks and ranges at every step;
- all 713 two-player pots carry the right numbers to the flop, and the usual ones fit in memory;
- solving the turn or river again gives both players the same hands and nearly the same value as before;
- a calibration that was stopped and resumed gives the same result as one that wasn't;
- the big blind tool's default sizes work at every stack depth;
- the page loads nothing from other servers;
- 10 bb push/fold gives the known equilibrium (58.3% shove, 37.5% call);
- winner-take-all ICM equals chip EV;
- chips are conserved in every parsed hand history.

Tests run automatically on every push with GitHub Actions.

## Known limits

These limits are there by design:

- **The preflop table has fixed rules:** six players, 100 bb each, no antes, no limping, one raise size per step, and at most three players see a flop.
- **Its ranges are approximate.** Play after the flop is estimated, using results measured for the button and big blind for every pair of seats. Use them to learn the shape of each range, not exact percentages. Two known weak spots: players facing a 3-bet probably go all-in too often instead of making a 4-bet, and pots with three players are the least certain.
- **After the flop, two players only.** A hand with three players stops when they reach the flop.
- **The flop solve plays the turn and river with one bet size**, 75% of the pot. More would need far more memory than a browser has. The turn and river are solved again with all five sizes when you deal them, but the flop strategy itself doesn't know about the extra ones.
- **A player who only called before the flop gets one size for betting first on the flop.** The other player gets every size you choose. Raises are always 60% of the pot, once per street. Set up your own spot for anything else.
- **Calibration measures single-raised and 3-bet pots, without raises after the flop.** 4-bet pots keep the fixed position edge. Raises would make many flops several times slower to solve, and in a small test they changed only a few percent of the big blind's hands.
- **Calibrated numbers are estimates.** How often the big blind folds instead of calling can be several points off. The page shows the uncertainty.
- **Flop solves need memory**, from 0.1 GB to more than 3 GB, depending on the ranges and bet sizes. Turn and river spots are light.
- **Saved spots stay in your browser.** They can't be shared by link.

## Disclaimer

GTO Lab is a **study tool**, meant for use between sessions. Using a solver or any other real-time help while playing breaks the rules of most poker sites. Solver output is an approximation of game-theory-optimal play for the tree and ranges you give it, and the ranges before the flop come from a simplified model.

## References

- N. Brown and T. Sandholm, *Solving Imperfect-Information Games via Discounted Regret Minimization*, AAAI 2019.
- O. Tammelin, *Solving Large Imperfect Information Games Using CFR+*, 2014.
- M. Zinkevich, M. Johanson, M. Bowling and C. Piccione, *Regret Minimization in Games with Incomplete Information*, NIPS 2007.

## License

[MIT](LICENSE) © 2026 SolomonLoveOrange. The [Inter](https://github.com/rsms/inter) font is included under the [SIL Open Font License](assets/fonts/OFL.txt).
