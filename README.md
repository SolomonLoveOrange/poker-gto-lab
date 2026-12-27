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

<img src="docs/images/solver.png" alt="The solver on a K725 turn: the seats, the cards and the actions so far on top, and the button's strategy with six bet sizes for every hand on a 13 by 13 grid" width="100%">

</div>

## Features

| Tool | What it does |
|---|---|
| 🎯 **Solver** | One hand on one page, from the first preflop decision to the river. Pick what each of the six players does, deal the flop, turn and river, and see how every hand should play at each step, with its EV and equity after the flop. Two or three players can see the flop. Bets of 33, 50, 75, 100, 125 and 150% of the pot, and a box for any other size that somebody bets, or for a limp before the flop. Pick your two cards, or click a hand in the grid and then its suits, to see what to do. If one action is clearly best, the page says so. If it is close, **Random** rolls for you, as often as the solver plays each action. |
| 🧩 **Your own spots** | Set up any flop, turn or river spot: board, ranges, pot, stacks and the bet sizes each player may use. Save spots to open them again. |
| ⚡ **Solves on your graphics card** | A flop takes seconds with WebGPU. Without a fast graphics card, the same solve runs on all your CPU cores. You choose the accuracy, time limit and memory limit. |
| ♠️ **Push/fold + ICM** | Which hands go all-in from each seat with a short stack, and which hands call, in chip EV or with ICM for bubbles, final tables and Sit & Gos. |
| 📊 **Equity calculator** | How often a hand or range wins against another, preflop or on any board. Click the cards and the numbers follow. Results on a board are exact. |
| 🎮 **Practice** | Play hands from the flop, turn or river against the solver. You can choose at once, while the answer is worked out in the background. After each decision you see what it cost and why, in plain words. |
| 🧠 **Trainer** | Quick drills for opens, shoves, calls and ICM spots, with a streak counter and a list of your mistakes. |
| 📝 **Hand review** | Import PokerStars or GGPoker hand histories, find leaks, replay hands and send any street to the solver. |
| 💾 **Saved spots** | Save solved spots and your own opening charts. They stay in your browser. |

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/images/preflop.png" alt="The start of a hand: the big blind facing a button raise"><br><sub><b>Solver</b>: a hand starts before the flop, one decision at a time</sub></td>
    <td width="50%"><img src="docs/images/pushfold.png" alt="Push/fold: the button goes all-in with 10 big blinds, and the big blind calls"><br><sub><b>Push/fold</b>: who goes all-in at 10 bb, and who calls, with EV per hand</sub></td>
  </tr>
  <tr>
    <td><img src="docs/images/practice.png" alt="Practice mode: a decision on the flop, with what each choice makes and the reasons"><br><sub><b>Practice</b>: play against the solver and learn why</sub></td>
    <td><img src="docs/images/replayer.png" alt="Hand review with the hand replayer"><br><sub><b>Hand review</b>: replay a hand, then solve any street</sub></td>
  </tr>
  <tr>
    <td><img src="docs/images/equity.png" alt="Equity calculator: ace-king of hearts against a button range on K72, with the win rate of every hand in the range"><br><sub><b>Equity</b>: a hand against a range, exact on any board</sub></td>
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
- **Graphics card:** with WebGPU, all boards, hands and decisions of the same depth are worked out at once. Turn and river cards that play the same, because only their suit is different, are solved once.
- **Processor:** without a fast graphics card, the first street stays on a coordinator thread, and later streets are split by card across helper threads. The result is identical to solving on one thread.
- **Memory:** the tree's size is worked out before solving, so the page can show what a spot needs and refuse spots that don't fit your limit.
- **Push/fold:** CFR+ over the 169 hand classes with a precomputed all-in equity table, for chip EV or ICM (Malmuth–Harville). From the earlier seats, up to two players can call.
- **Before the flop:** the answers for the six-player table are solved in advance. All-ins use exact equity, and pots that reach the flop are shared by equity plus a bonus for position, measured per hand by solving a sample of flops. Hands where somebody limps are solved in advance too.
- **Three players after the flop:** the same method, with pairs of opponents' hands counted by sums instead of one by one. Once somebody folds, the next street is a normal solve for two.
- **Any other bet size:** type it, and the page solves the hand again from that decision on, with the hands both players have there.

👉 The full write-up, with diagrams, is in **[docs/how-it-works.md](docs/how-it-works.md)**.

### Typical solve times

Solving the flop to the river, button against big blind on K♥7♦2♣, at the default accuracy of 0.5% of the pot:

| Pot | Bet sizes on the flop | Graphics card (RTX 5060 Ti) | Processor (Ryzen 7 9700X, 15 threads) |
|---|---|---|---|
| Single-raised | 33, 75 | **5 s** | 84 s |
| Single-raised | all six | **15 s** | about 4 minutes |
| 3-bet | all six | **5 s** | 75 s |
| 4-bet | all six | **under 1 s** | 6 s |

- **On the graphics card, a flop with two cards of the same suit takes about half as long**: K♥7♥2♣ with all six sizes takes 8 s.
- **The turn and the river**, solved again when you deal them, take less than a second on the card. On the processor, the turn takes up to about 7 s.
- **Memory:** these flops take 0.2 to 3.5 GB on the card, and 0.1 to 3.9 GB on the processor.

**With three players**, a flop takes longer. Cutoff, button and big blind, on the card: **63 s** on K♥7♦2♣, **32 s** on K♥7♥2♣ and **16 s** on K♥7♥2♥ with two bet sizes, or 45, 23 and 11 s with one. That takes up to 3.8 GB of memory. While all three are in, the turn takes 5 to 17 s and the river about 1 s. On the processor, that flop takes about 75 s with one bet size and no raises, and the turn about a minute.

Other cards were not measured. The page tests your card when you open the Solver, uses the processor if the card is too slow, and shows the time and memory of each choice before you deal the flop.

The page picks as many flop sizes as fit your memory limit and solve in about two minutes. On a fast card, that is all six.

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
│   │   ├── threeway.js     #   counting hands and showdowns with three players
│   │   ├── suits.js        #   cards that play the same, because only the suit differs
│   │   ├── practice.js     #   the first question of a practice hand, before the solve
│   │   ├── explain.js      #   why a decision is right or wrong, in plain words
│   │   ├── table.js        #   six-handed preflop table: rules and stored ranges
│   │   ├── table-solver.js #   solves that table, or the part after a raise of another size
│   │   ├── pushfold.js     #   push/fold, small blind against big blind (CFR+)
│   │   ├── shove.js        #   push/fold from the other seats
│   │   ├── icm.js          #   Independent Chip Model
│   │   ├── equity.js       #   how often hands and ranges win
│   │   └── hand-history.js #   PokerStars / GGPoker parser and stats
│   ├── solver/             # solving in the background with Web Workers
│   │   ├── gpu.js          #   on the graphics card (WebGPU)
│   │   ├── shaders.js      #   the programs that run on the card (WGSL)
│   │   ├── coordinator.js  #   on the processor, split over several threads
│   │   └── table-worker.js #   preflop raises of another size
│   └── ui/                 # one module per page (solver.js and setup.js share the Solver page)
├── data/                   # equity tables, preflop ranges and sample hands
├── tests/                  # node:test suite
├── tools/                  # scripts that rebuild the data files
└── docs/                   # write-up and screenshots
```

## Testing

```bash
npm test
```

Runs 98 tests with Node's built-in test runner (Node 22 or newer). No packages to install. Among other things, they check that:

- the hand evaluator ranks every category correctly;
- the solver reaches the textbook answer of a classic river toy game;
- with three players, what each hand wins is close to a full count of all hands, the values add up to the pot, and a hand goes on correctly when somebody folds;
- the multi-threaded solver matches the single-threaded one exactly;
- the memory estimate matches the real tree;
- cards that are solved once for several suits really play the same, and every number on the graphics card has its own place;
- the six-handed table gives the same answer as a separate two-player solver when only two players take part;
- solving a preflop raise of the usual size again gives the answers of the table, and a bet that you type gives the same answers as a normal solve with that size;
- after a limp, the others have the right choices, the stored answers match a new solve, and everyone raises more often against a limper with weaker hands;
- one hand can be played from the first decision to a showdown, with the right pot, stacks and ranges at every step;
- all 713 pots with two players and all 1,004 with three carry the right numbers to the flop, and the usual ones fit in memory;
- solving the turn or river again gives both players the same hands and nearly the same value as before;
- the equity of a range against a range matches a full count of every hand and card;
- the Random button picks each action as often as the solver plays it, and a clear choice needs no roll;
- a hand the solver would never have still gets a good answer, and the other player's value stays the same;
- the first question in Practice, shown before the solve, is the same one that the solver has at that point, and the other player gets a hand that fits what they did;
- the explanations in Practice name an action that really is best, with the right numbers;
- the page loads nothing from other servers, and its code only uses elements that exist;
- 10 bb push/fold gives the known equilibrium (58.3% shove, 37.5% call), and the other seats agree with a slower solver without their limits;
- winner-take-all ICM equals chip EV;
- chips are conserved in every parsed hand history.

Tests run automatically on every push with GitHub Actions. The programs on the graphics card need a real card, so they are not part of these tests: see [how they were checked](docs/how-it-works.md#checked-against-the-processor).

## Known limits

These limits are there by design:

- **The preflop table has fixed rules:** six players, 100 bb each, no antes, one raise size per step, and at most three players see a flop. You can type another size for any raise, but the answers to it use the table's sizes.
- **A limp has two kinds of limper to choose from**, because the best answer depends on which hands somebody limps with. Real players differ more than that, so [read what each one means](docs/how-it-works.md#a-limp).
- **Its ranges are approximate.** Play after the flop is estimated, using results measured for the button and big blind for every pair of seats. Use them to learn the shape of each range, not exact percentages. Two known weak spots: players facing a 3-bet probably go all-in too often instead of making a 4-bet, and pots with three players are the least certain.
- **Pots with three players are less certain.** No solver can promise perfect play with three: the page measures how much each player could still win by changing only their own strategy. Cards that two opponents can't both hold are partly estimated, which costs up to about 0.1 bb. The flop solve leaves out bets on the river unless you turn them on, and the two callers get one bet size on the flop. [More about this](docs/how-it-works.md#three-players-after-the-flop).
- **Three players only in hands from the preflop table.** Your own spots, Practice and Hand review are for two players.
- **The flop solve plays the turn and river with one bet size**, 75% of the pot. More would need far more memory than a browser has. The turn and river are solved again with all six sizes when you deal them (three on the turn if three players are in and you have no good graphics card), but the flop strategy itself doesn't know about the extra ones.
- **A player who only called a raise before the flop gets one size for betting first on the flop.** The other player gets every size you choose. With three players, only the last raiser does, or the last to act if nobody raised. In a spot you set up yourself, you choose the sizes for both players.
- **There are six bet sizes**, 33, 50, 75, 100, 125 and 150% of the pot. Raises are always 60% of the pot, once per street. For a bet or raise of another size, use the box: the answers to it use these sizes again.
- **A size that you type is taken as good play.** The page assumes that the player picks the best hands for that size. Somebody who only bets that much with strong hands should get more folds than the page says. A size that good players almost never use is marked as a rough guess.
- **Fast flops need a graphics card and a browser with WebGPU**, such as a recent Chrome or Edge. Only one card, an RTX 5060 Ti, was tested. Everything else works the same without one, but a flop can take minutes.
- **Flop solves need memory**, up to a few GB for hands that start before the flop, depending on the ranges and bet sizes. Your own spots can need more. You can allow up to 16 GB. On the processor that is the most Chrome gives one tab, and the browser needs 2 to 3 GB on top of what the page shows. Turn and river spots are light.
- **Practice always plays the same kind of hand**: the button raises and the big blind calls, with up to three bet sizes. After a start on the flop, the turn and river have one size, 75%. The flop is solved to about 1% of the pot, so differences smaller than that are not counted as mistakes.
- **Push/fold covers six seats**, and at most two players can call. Seats before the small blind start at 5 bb. The ranges can be off by 1 or 2 points, and by up to 4 at 5 bb with antes, in hands where going in and folding are worth nearly the same.
- **Saved spots stay in your browser.** They can't be shared by link.

## Disclaimer

GTO Lab is a **study tool**, meant for use between sessions. Using a solver or any other real-time help while playing breaks the rules of most poker sites. Solver output is an approximation of game-theory-optimal play for the tree and ranges you give it, and the ranges before the flop come from a simplified model.

## References

- N. Brown and T. Sandholm, *Solving Imperfect-Information Games via Discounted Regret Minimization*, AAAI 2019.
- O. Tammelin, *Solving Large Imperfect Information Games Using CFR+*, 2014.
- M. Zinkevich, M. Johanson, M. Bowling and C. Piccione, *Regret Minimization in Games with Incomplete Information*, NIPS 2007.

## License

[MIT](LICENSE) © 2026 SolomonLoveOrange. The [Inter](https://github.com/rsms/inter) font is included under the [SIL Open Font License](assets/fonts/OFL.txt).
