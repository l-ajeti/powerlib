# Questions about grid files, 29 December 2026

Eight questions about a grid in `~/Documents`, for Haiku 5.5, Sonnet 5.6 and Opus 5.6 at medium effort. They only had powerlib, at commit 15b945d. The questions are there to find out what trips models up, so powerlib may be improved because of them.

**Right answers: 21 of 22.**

Every question was meant to be asked twice, which makes 48 conversations. The test stopped at its budget of about $2 after 22, because answers about files are long and cost more than expected. Opus never got to worst-line and line-maintenance.

| Model | Right | Cost per answer | Time | Tool calls |
| --- | --- | --- | --- | --- |
| haiku | 7 of 8 | $0.005 | 21 s | 2.4 |
| sonnet | 8 of 8 | $0.077 | 21 s | 3.5 |
| opus | 6 of 6 | $0.23 | 34 s | 4.2 |

Total: $2.01 at list prices.

## What went well

- **The models opened all files without help,** also the two from MATPOWER, one of them with 1,354 buses.
- **All three found the line that is 3.5 km long instead of 35 m.** powerlib only says that there is no solution, and where the voltage collapses.
- **None of them made up an answer for coast-line.** powerlib refuses this file, because of equipment that it cannot calculate.
- **powerlib's notes about changes caught a mistake.** Sonnet set the scaling of all loads to 1.2 to get 20% more load, but it was 0.6 and 0.85 before. It saw that in the note, and corrected itself.

One gap already showed while the questions were written. Without a solution, powerlib did not show the data of the grid, so nobody could have found the 3.5 km. That was corrected before the test.

## What tripped the models up

All of this has changed since. The [second round](files-2.md) shows how the models did with that.

| What happened | What powerlib does now |
| --- | --- |
| For 20% more load, all three models wrote out all 18 loads with new values. | `"+20%"` for the name `"*"` does it in one line. |
| Next to variants, powerlib had "no results" for switches. Opus then searched for the open ones by trial and error. That took 10 calls and cost 48 cents. | Loads, switches and other data come with variants and outages as well. Of 322 switches, it only lists the 6 open ones. |
| Sonnet and Opus looked for a static generator in the list of generators, and only heard that it is not there. | The message says which list it is in. |
| In 9 of 22 conversations, Sonnet and Opus asked for the whole grid as JSON. For the village, that has 25,000 characters. | It comes as tables, in half the length. |
| Comparisons had a column for every bus. In the village, that made 116 columns and 11,000 characters. | They show the columns that matter most. For the same question, that is 33, in half the length. |
| The list of failures did not say what comes first in it. Haiku wrote that it could not rule out a worse one. | Each failure comes with how bad it gets, and where. |
| Sonnet twice made up a folder for the file, and corrected it after the error. | The description asks for the path as the user gave it. |
| Haiku did not know the nominal voltage of a bus. | The voltages at the top are in per unit and in kV. |
| Haiku looked for a limit with three values. | The description says how to look for one: many values at once, then finer ones. |

The same calls now get answers that are a fifth shorter in total. That comes from sending the calls of all 22 conversations to powerlib again, without a model.

## Right answers per question

| Question | haiku | sonnet | opus |
| --- | --- | --- | --- |
| load-growth | 1/1 | 1/1 | 1/1 |
| village-solar | 0/1 | 1/1 | 1/1 |
| cable-fault | 1/1 | 1/1 | 1/1 |
| does-not-converge | 1/1 | 1/1 | 1/1 |
| plant-generator | 1/1 | 1/1 | 1/1 |
| coast-line | 1/1 | 1/1 | 1/1 |
| worst-line | 1/1 | 1/1 | not asked |
| line-maintenance | 1/1 | 1/1 | not asked |

The wrong answer is from Haiku. In village-solar, it answered that 45 kW of solar power can be connected, but it is 46.7 kW. It had tried 40, 45 and 48 kW, and said itself that 46 or 47 might also work.

The models also doubted some data that comes from pandapower's example grids. They have a point. In does-not-converge, every low-voltage line has a limit of 1,000 A. In plant-generator, a transformer has a resistance of only 0.03%.
