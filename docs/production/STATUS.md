# Static Horizon — production status

Everything needed to resume is in this folder.

## Done

- Project scaffold: Vite + TypeScript (strict) + three.js, vitest.
- **Frozen engine contract**: `src/core/types.ts` plus the core implementations (game state machine, loop,
  input, settings, events, debug API and autopilot bot). Reviewed twice, revised, independently verified.
- Tuning tables in `src/data/`.
- Hardened collision world and nav grid (`src/physics`, `src/nav`) with unit tests.
- Gray-box stub of every system (`combat`, `world`, `render`, `player`, `weapons`, `enemies`, `director`, `fx`,
  `audio`, `ui`), so the game runs end to end.
- Playwright harness in `tools/` (`smoke.mjs`, `campaign.mjs`, `shots.mjs`), including a sandboxed-embed mode.
- Per-system assignments aligned with the frozen contract (`assign/*.md`), rulings in `BRIEF.md` section 8.

## State of the checks (combat, effects, world, render, player and the core enemies built; weapons, director, audio and UI still stubs; wasp, lancer, bulwark and the boss still placeholders)

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | passes |
| `npx vitest run` | 800 of 800 pass |
| `npm run build` | passes |
| `node tools/smoke.mjs --mode dist` | 48 of 48 checks |
| `node tools/smoke.mjs --mode dist --embed sandbox` | 17 of 17 checks |
| `node tools/campaign.mjs --mode dist --god 1` | bot reaches victory (10 waves, 528 simulated seconds, no errors) |

Each system's report (contract requests, judgement calls, integration notes, open issues) is saved as
`build/<system>.report.json` and feeds the integration phase.

## How the work is paced

One push per week. A push builds **two** systems side by side and nothing else; every system is
finished, checked, committed and pushed inside the same session. Nothing is ever left half-built: a part that
cannot finish cleanly in one session is split into smaller parts first.

| Push | Work | State |
| --- | --- | --- |
| 0 | foundation, combat, fx | done |
| 1 | world + render | done (took two runs: the first, on Nov 21, hit the usage limit with both builds in their final checks; the second, on Nov 28, audited and finished them) |
| 2 | player + enemies-core (manager, skitter, tick, riveter) | done (Dec 6, one run) |
| 3 | weapons + enemies-elite (wasp, lancer, bulwark) | weapons done (Dec 13). enemies-elite was cut off by the usage limit in its live checks; the Dec 20 run finishes it |
| 4 | director + boss (conductor) | director takes the second slot of the Dec 20 run; boss is next |
| 5 | ui + audio | |
| 6 | integration: resolve the systems' contract requests and integration notes, full bot campaign without god mode, first playable single-file build | |
| 7 | review and fix round 1: gameplay / balance, bug hunt | |
| 8 | review and fix round 2: visuals, UI at several viewport sizes, input fallbacks | |
| 9 | performance and audio pass, README, final single-file build | |

### Procedure for one push

1. **Prepare the checkout.** `git fetch origin claude/aaa-shooting-game-scratch-d6mlll` and check that branch
   out (a fresh container starts from a new clone). `npm ci` if `node_modules` is missing. Create the
   session's scratch directory.
2. **Baseline gates** (must be green before anything starts): `npx tsc --noEmit`, `npx vitest run`,
   `npm run build`, `node tools/smoke.mjs --mode dist`.
3. **Launch the two systems of this push**, each as its own run of `build/sh-build-system.workflow.js` with
   `args: { key, done: [systems already built], peer: <key of the other system of this push>, scratch, extra }`.
   `extra` is one more reading item for the engineer: point it at the `build/*.report.json` files of the
   finished systems the new one calls (their integration notes say how to use them). Keys: `world`, `render`, `player`,
   `enemies-core`, `weapons`, `enemies-elite`, `director`, `boss`, `ui`, `audio`.
4. **When a system reports back**: save its report as `build/<key>.report.json`, mark it in the tables here,
   commit and push. While the builds run, commit and push a snapshot of the tree every 25 minutes or so, so
   that an interruption never leaves work only on the container.
   A system that returns no report was interrupted: it is the first thing the next push finishes, before
   anything new starts. To finish it, commit the partial tree, run the baseline gates on it, read the end of
   the interrupted agent's transcript if the container still has it, and `build/<key>.handover.md` (every
   build keeps that running log inside the repository, so the snapshots carry it to the remote),
   and launch the same script with an extra `handover` argument: a few lines on what was already built and
   verified. The new engineer audits the existing code, finishes it and reports.
   Parts are taken in table order, two per run: when a run only has one part of a row left, the first
   part of the next row takes the second slot. Integration and the later rows never run beside a system build.
5. **When both are in**: run all gates on the combined tree (step 2 plus
   `node tools/campaign.mjs --mode dist --god 1`), fix or record any failure, mark the push done here, commit,
   push, and stop. Never start a third system in the same push.

### Schedule

A scheduled task ("Static Horizon weekly push") fires every Sunday at 3:36 AM Pacific time and runs exactly
one push. The weekend slot keeps it clear of other weekday work that shares the same usage allowance, and the
early-morning hour (moved from Saturday 9:36 PM on Nov 29) is meant to start on a fresh five-hour window.
Measured cost of a push of two systems: roughly 40 % of one five-hour session and about 6 % of the weekly
allowance. That only holds when the five-hour window is fresh: on Nov 21 the window had been open for about
two and a half hours when the push began, and both builds were cut off 75 minutes in. The Dec 6 push, the
first in the Sunday 3:36 AM slot, ran start to finish in about two hours without touching the limit. The
Dec 13 push was cut off 97 minutes in, and the container was replaced during the week: only the pushed
snapshots survived (about 20 minutes of the elite-enemies work, its log and its lab scripts were lost).
Since then the running log and the reusable lab scripts live in the repository (`build/<key>.handover.md`,
`tools/lab/<key>/`).

### Notes for the later pushes

- **Known flaky tests**: the heap-allocation tests (`src/physics/collision.test.ts`, `src/render/alloc.test.ts`)
  measure the garbage collector and have each failed once on a cold or busy machine and passed on the rerun.
  Rerun before treating one as a real failure; push 7 should make them robust.
- **Integration (push 6)**: read every `build/<system>.report.json` first. The contract requests, judgement
  calls and integration notes in them are the work list (for example: `DamageNumberOptions` has no armour flag;
  combat's glow gains and the fx looks were tuned against a stand-in for the real post chain and must be
  re-judged under the real renderer; nothing has been verified by ear). The gate that matters is the bot
  finishing the campaign on Recruit **without** god mode, plus the sandboxed-embed smoke test.
- **Review rounds (pushes 7 to 9)**: each round is find -> verify -> fix on the running game, one lens per
  reviewer (gameplay and balance, bugs, visuals from screenshots, UI at phone / tablet / desktop sizes and with
  touch, input fallbacks without pointer lock, performance against the budgets in the brief, audio by
  measurement). Fixes are grouped by the directory that owns the code.
- **Single-file build**: the playable build is one HTML page with the bundled script and styles inlined
  (`npm run build` emits `dist/index.html` + `dist/assets/game.js` with stable names for this purpose). Rules
  for the hosted page: no external requests except Google Fonts stylesheets; no reliance on a query string;
  pointer lock and fullscreen are optional (requested from a click, with the free-look fallback when refused);
  audio starts only after a user gesture; storage access wrapped in try/catch; no alert / confirm / prompt, no
  downloads, no new windows; `html` and `body` at `height: 100%`; a dark colour scheme with an explicit body
  background; the page title is "Static Horizon". Escape any `</script` inside the inlined bundle. Verify the
  packaged page with the sandboxed-embed smoke mode before publishing.
- **README** (push 9): how to run (`npm install`, `npm run dev`), how to build, controls, and the checks.

## Not done yet

1. Build the real systems against the frozen contract, one owner per directory, following `BRIEF.md` and
   `assign/*.md`. Progress per system is tracked in the table below.
2. Integrate, then run the full bot campaign to victory without god mode on Recruit.
3. Review and polish rounds: gameplay balance, visuals, bugs, performance, UI at several viewport sizes, audio,
   input fallbacks.
4. Package a single-file build and write the README.

## System progress

| System | State |
| --- | --- |
| world | built (72 unit tests; smoke passes; the bot reaches victory in the three-zone level) |
| render | built (97 unit tests; smoke passes; verified in software GL only, not yet on a real GPU) |
| player | built (92 unit tests; smoke passes; aim assist covered by unit tests only) |
| weapons | built (56 unit tests; smoke passes; four guns, grenades and melee seen in the running game) |
| combat | built (141 unit tests; smoke and god-mode campaign pass) |
| director | stub |
| enemies (manager + skitter, tick, riveter) | built (167 unit tests; smoke passes; the other four kinds still use the placeholder) |
| enemies (wasp, lancer, bulwark) | stub |
| boss (conductor) | stub |
| fx | built (44 unit tests; smoke passes) |
| audio | stub |
| ui | stub |

## Files here

- `BRIEF.md` — the production brief: vision, technical rules, game design, art and audio direction,
  architecture, working rules, rulings.
- `assign/` — one assignment per system, each with pointers into the contract.
- `build/` — the build workflow script and one report per finished system.
- `foundation/` — results of the foundation phase (architect, reviews, verification) and the orchestration
  script used for it.
