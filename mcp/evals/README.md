# Do AI models get the right answers with powerlib?

Twenty questions that people could ask about their grid, each with a known answer. Models answer them twice: once with powerlib's tools, and once by writing Python code with pandapower. What counts is the share of right answers, not whether a calculation finishes.

Eight more questions are about grid files, another eight about short circuits, seven about what came with version 0.4, six about a day or a year, six about equipment on a single phase, six about batteries, and four about limits on what solar panels feed in. These are only asked with powerlib.

## The questions

They are in [questions](questions), exactly as the models get them. Half are about distribution grids, half about transmission grids. Two of them contain a typo that a good answer has to point out.

- **Practice:** ten questions that may be used to improve powerlib.
- **Final:** ten other questions of the same kinds, only for the result. Do not change powerlib because of them, or the result means nothing any more.
- **Files:** eight questions about a grid in `~/Documents`, to find out what trips models up when they open files. In one of the files, a value is wrong. Another one has an SVC, which powerlib could not calculate before version 0.4. In the results below, the right answer was that there is none.
- **Short circuits:** eight questions about switchgear, protection and power stations, for the same purpose. Two of them leave out data that the answer depends on. There, the right answer is to ask for it. A third one also needs faults to earth, which powerlib could not calculate before version 0.4. In the results below, the right answer was that it cannot tell.
- **Version 0.4:** seven questions about faults to earth, tap changers, wind turbines and loads that depend on the voltage, for the same purpose. One of them leaves out how the grid is earthed.
- **Over time:** six questions about a day or a year, for the same purpose. The values come from the year that is built in, from a file with a month of two meters, or from the question. One is about only four homes, where the built-in averages would hide the worst case.
- **Single phase:** six questions about chargers, sockets and small solar roofs that only use one of the three phases, for the same purpose. In three of them, nobody knows which one. Two of these want to be 95% sure, and the third one wants to be certain.
- **Batteries:** six questions about batteries in homes and on a farm, for the same purpose. Five are about a whole year, and one is about two moments. In one of the files, a battery is a thousand times too large.
- **Feed-in:** four questions about solar panels that may only feed in a part of what they could, for the same purpose. One of them comes without any grid, and another one with measured power in kW, where the size of the panels is only in the question.

[tasks.ts](tasks.ts) says what each answer has to contain, and how far off a number may be.

## The right answers

[answers.py](answers.py) works them out with pandapower and saves them in `answers.json`. `npm run answers` does all of them, and `npm run answers street-fuse` only one. [with-powerlib.ts](with-powerlib.ts) does it again with powerlib, written separately from the questions. The tests check that both agree within 0.01%, that other fair ways to calculate also count as right, and that typical slips do not. Currents to earth are worked out by hand, because pandapower has [known errors](../../docs/modelling.md#in-short-circuits) there. A whole year would take pandapower minutes, so it only calculates the quarter hours that matter, or checks a formula.

Where nobody knows the phases, [power-grid-model](https://github.com/PowerGridModel/power-grid-model) draws them hundreds or thousands of times, and pandapower checks a few of its results. powerlib draws other phases. So these values only have to agree as closely as a model's answer has to.

What batteries do comes from [batteries.py](../../tools/reference/batteries.py), which has the rules for charging a second time, written in another way. For limits on the feed-in, answers.py looks at the meter: no more than the limit flows out there, and the rest is lost.

## The files

[files.py](files.py) makes the eleven in [files](files). Five are example grids from pandapower, some of them changed, and covered by [its licence](../../tests/reference/PANDAPOWER-LICENSE). What meters recorded in `cold-store.csv`, `holiday-park.csv`, `sports-hall.csv` and `hamlet.json` is made up, and so is `estate.json`.

The questions worst-line and line-maintenance are about `case39.m` and `case1354pegase.m`, which [come with MATPOWER](https://github.com/MATPOWER/matpower/tree/master/data) and are not ours to share. They belong in `tools/reference/more/matpower/`. Without them, the tests leave these two questions out. Their right answers come from MATPOWER's equations.

## Results

- [Practice round, 25 December 2026](results/practice-1.md): 30 of 30 right with powerlib, 27 of 30 with pandapower.
- [The same with variants in one call, 25 December 2026](results/practice-2.md): 30 of 30 right with powerlib, with half the tool calls.
- [Final round, 25 December 2026](results/final.md): 90 of 90 right with powerlib, 87 of 90 with pandapower.
- [Questions about grid files, 29 December 2026](results/files.md): 21 of 22 right with powerlib. The test stopped at its budget, before all 48 conversations.
- [The same questions again, 29 December 2026](results/files-2.md): 24 of 24 right, after powerlib changed because of the first round.
- [Questions about short circuits, 29 December 2026](results/short-circuits.md): 24 of 24 right.
- [Questions about version 0.4, 30 December 2026](results/version-0.4.md): 23 of 24 right. The other one left a part of the answer open, because the question was not clear.
- [Questions about a day or a year, 31 December 2026](results/over-time.md): 22 of 24 right. One model used the average of all of Germany for a single roof, which powerlib warns about now. Another one calculated with a hotter cable, because the question was not clear.
- [Questions about equipment on a single phase, 1 January 2027](results/single-phase.md): 24 of 24 right.
- [Questions about batteries, 1 January 2027](results/batteries.md): 23 of 24 right. One model gave homes a thousandth of the energy they need, which powerlib warns about now.
- [Questions about limits on feed-in, 2 January 2027](results/feed-in.md): 17 of 17 right. Two models gave each roof a direction of its own, because the average of all directions loses less. powerlib's answer has both numbers now.

The final questions have been used now. Measuring powerlib again after larger changes needs new ones. Two of them, island-city and phase-shifter, also name standard lines that powerlib has corrected since.

## Run it

You need macOS, [Claude Code](https://code.claude.com), and the Python environment in `tools/reference/.venv`. Try it out first. This is free, because a stand-in on your computer plays the model:

```bash
npm run build
npm run rehearse
```

The real test costs money, or counts towards the usage limit of your plan:

```bash
node evals/run.ts first-try --budget 5 --plan pro
```

- `--budget` is a limit in dollars at list prices. No conversation starts if it could exceed it.
- `--plan` names the plan that pays: the one your `claude` command is signed in to, or `api` if `ANTHROPIC_API_KEY` is set. If it is another one, nothing starts.
- To use another account than usual, give it a folder of its own and sign in there once with `CLAUDE_CONFIG_DIR=~/.claude-pro claude auth login`. Then put the same `CLAUDE_CONFIG_DIR=~/.claude-pro` in front of the command above.
- `--set final`, `--set files`, `--set short-circuits`, `--set version-0.4`, `--set over-time`, `--set single-phase`, `--set batteries` or `--set feed-in`, `--models haiku,sonnet`, `--arms powerlib`, `--tasks ring-losses`, `--attempts 3` and `--parallel 2` choose what to run.

Conversations are saved in `evals/runs`, which stays out of git. The same command continues where it stopped, and `node evals/report.ts first-try` shows the results again.

## What a model can do meanwhile

It only gets the tools of the test, without your settings, notes or other tools. In the questions about short circuits and version 0.4, it may ask you for missing data. In all others, it is told to make sensible assumptions, because nobody can answer. Its Python code runs in a [sandbox](python/sandbox.sb) without internet, other programs or access to your files.

If a plan pays, Claude Code also tells the model the email address of your account, as it does in every session. There is no setting against that. The address only goes to Anthropic, but a model can mention it in what it writes. So do not share the conversations in `evals/runs`.

## What the result does not say

- Only Claude models are tested.
- With ten questions and a few attempts, a difference of ten percentage points can be chance.
- Every question asks for doubts about the data, or for what is missing in those about short circuits and version 0.4. That may help models to notice things they would otherwise miss.
