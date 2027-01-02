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

All of this has changed since. In the conversations below, models have already used the first of these changes.

| What happened | What powerlib does now |
| --- | --- |
| In village-limits, the roofs face all directions. The built-in "solar" is the average of these, and it hides that some roofs are above the limit while others are below it. Haiku used it and got a loss of 9.6 MWh, or 37 MWh if all of them faced south. Sonnet and Opus gave each roof a direction of its own, in 57 single changes, because real roofs face one way. That makes 15.7 MWh. | The answer also says what would be lost if each roof faced one way. |
| Sonnet wanted to compare its roofs with the average. powerlib refused to give all of them another profile at once, to protect those that had one already. | It allows that if both are built-in roofs. |
| In sports-hall, Haiku sent the CSV file of the meters as a grid. | The message says where such a file belongs. |
| Sonnet and Opus guessed the names of the columns in that file. The message only had the three closest names, and most of them were built-in ones. | It has all names in the file, if there are not too many. |

In sports-hall, Opus needed 31 calls. It could not open the file in this test, so it calculated single days to look for mistakes in it. In most apps it could just read the file.

Sonnet's answer to village-limits first counted as wrong, because the list of fair answers was too short. It only had roofs that face south, east and west in turn, and Sonnet had begun with the east. A calculation in Python shows that its numbers are right. The list has every order now.

## Three conversations in Claude Code

People ask more loosely than these questions do. So Claude Code got this one three times, with the village in a file:

> The grid of our village is in village.json. Every home gets 10 kW of solar. What changes over a year if each roof may feed in at most 60% of its size, or 50%? And what if every second home also has a 10 kWh battery?

It picked Opus 5.5 and could use all of its usual tools, with powerlib at commit d31c985. Together, the three cost $0.55 at list prices.

**Only one of them used powerlib.** All numbers in its table are right. With a limit of 60%, the transformer is never overloaded, and 1.9% of the solar energy gets lost. With 50%, it's 6%. Batteries that charge from their own roof first change neither of these. The other two only gave rules of thumb, and said so.

| What happened | What has changed since |
| --- | --- |
| Two conversations never opened powerlib's tools. They believed that these only calculate single moments, so that a year would take 8,760 calls. Until a model opens a tool, Claude Code only shows the tool's name and a short introduction of the server, and that did not mention a year. | The introduction says that a year takes one call, and which values are built in. |
| Both also thought that their budget was too small. Each conversation could cost $0.35 here, and Claude Code tells the model how much is left. | The test keeps its limit to itself. People have no such limit either. |
| The one that did calculate expected batteries to lower the highest load as well if they wait for the sunniest hours. powerlib had said that this eases the grid. With a limit of 60%, it does not, because homes with a battery still reach their limit. | Next to a limit, powerlib says that less is held back then, and when the highest load falls. |
| It also wrote that the loss "roughly doubles" if all roofs face south. With 50% it does, but with 60% it is three times as much. | Nothing. powerlib's answer had both numbers. |

## The same three times again

With these changes, at commit fbb77ab, Claude Code got the same question three more times. Together, that cost $0.89 at list prices.

**All three opened powerlib first,** and calculated every option over a whole year. Two of them gave an answer after 40 and 52 seconds, and all results in both are right. The third one sent all its options in one call and got its results. Then the test ended it before it could answer, because the budget for all three was used up.

Both noticed that the homes in the file draw 6 kW all day and night, and said what they took in place of that: 3.5 or 3 MWh a year. Both also compared the two ways to charge a battery without being asked, and said that the sunniest hours are the best case. Three remarks next to these results were wrong:

| What happened | What has changed since |
| --- | --- |
| With batteries that wait for the sunniest hours, the transformer still reaches the same load next to a limit. One answer said that this is because half the homes have no battery. But a battery at every home would not change it either. On summer nights, homes use so little that their batteries have no room for all that is above the limit. powerlib only said that homes have to stay below their limit, and that the limit holds them back for "108.25 to 282" hours. | powerlib says why, and that it does not depend on how many homes have a battery. It also gives homes with a battery apart, such as "282 (108.25 with a battery)". |
| The same answer said that the loss is "about twice as high" if all roofs face south. As in the first round, that is only right for 50%. | Nothing. It had the right numbers next to it. |
| The other answer said that the village has 4 feeders. It has 6. | Nothing. powerlib's list had all of them, and no result depends on it. |

No model has tried these last changes yet.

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
