# Questions about limits on feed-in, 2 January 2027

Four new questions about limits on what solar panels may feed in, each asked once to Haiku 5.5, Sonnet 5.6 and Opus 5.6 at medium effort. They only had powerlib, at commit 6773e8e. [closed-ring](short-circuits.md) and [cable-fault](files-2.md) are from earlier rounds. They came along because the description of switches has become shorter. Opus did not get cable-fault, because the budget was used up. All of this is there to find out what trips models up, so powerlib may be improved because of it.

**Right answers: 17 of 17.**

| Model | Right | Cost per answer | Time | Tool calls |
| --- | --- | --- | --- | --- |
| haiku | 6 of 6 | $0.0047 | 20 s | 2.0 |
| sonnet | 6 of 6 | $0.084 | 26 s | 3.0 |
| opus | 5 of 5 | $0.21 | 31 s | 8.2 |

Total: $1.57 at list prices.

## What went well

- **All three answered the question that version 0.8 is for.** In village-limits, the highest load on the transformer falls from 121% to 84% with a limit of 60%, and to 70% with 50%. Batteries save a part of the energy that is lost, but they do not change the load.
- **One call was enough for two of the questions.** In highest-limit, all three compared several limits at once and found the 55%. In one-roof, they compared both ways to charge a battery.
- **Everyone who recommended waiting for the sunniest hours said that it is the best case.** powerlib knows how sunny each day will be, and a real battery only has a forecast.
- **All of them explained what the limit counts.** In sports-hall, the hall takes its share first, and only what is left has to stay below 60%.
- **The shorter description of switches is enough.** Both questions about them were answered as before.

## What tripped the models up

All of this has changed since. No model has tried these changes yet.

| What happened | What powerlib does now |
| --- | --- |
| In village-limits, the roofs face all directions. The built-in "solar" is the average of these, and it hides that some roofs are above the limit while others are below it. Haiku used it and got a loss of 9.6 MWh, or 37 MWh if all of them faced south. Sonnet and Opus gave each roof a direction of its own, in 57 single changes, because real roofs face one way. That makes 15.7 MWh. | The answer also says what would be lost if each roof faced one way. |
| Sonnet wanted to compare its roofs with the average. powerlib refused to give all of them another profile at once, to protect those that had one already. | It allows that if both are built-in roofs. |
| In sports-hall, Haiku sent the CSV file of the meters as a grid. | The message says where such a file belongs. |
| Sonnet and Opus guessed the names of the columns in that file. The message only had the three closest names, and most of them were built-in ones. | It has all names in the file, if there are not too many. |

In sports-hall, Opus needed 31 calls. It could not open the file in this test, so it calculated single days to look for mistakes in it. In most apps it could just read the file.

Sonnet's answer to village-limits first counted as wrong, because the list of fair answers was too short. It only had roofs that face south, east and west in turn, and Sonnet had begun with the east. A calculation in Python shows that its numbers are right. The list has every order now.

## Right answers per question

| Question | haiku | sonnet | opus |
| --- | --- | --- | --- |
| village-limits | 1/1 | 1/1 | 1/1 |
| highest-limit | 1/1 | 1/1 | 1/1 |
| one-roof | 1/1 | 1/1 | 1/1 |
| sports-hall | 1/1 | 1/1 | 1/1 |
| closed-ring | 1/1 | 1/1 | 1/1 |
| cable-fault | 1/1 | 1/1 | not asked |

With one conversation per question, some of this can be chance.
