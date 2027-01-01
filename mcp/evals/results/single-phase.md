# Questions about equipment on a single phase, 1 January 2027

Six new questions about chargers, sockets and small solar roofs on a single phase, each asked once to Haiku 5.5, Sonnet 5.6 and Opus 5.6 at medium effort. They only had powerlib, at commit 3bdf132. [transformer-failure](version-0.4.md) and [regional-table](practice-2.md) are from earlier rounds. They came along because the descriptions of what they need have become shorter. All of this is there to find out what trips models up, so powerlib may be improved because of it.

**Right answers: 24 of 24.**

| Model | Right | Cost per answer | Time | Tool calls |
| --- | --- | --- | --- | --- |
| haiku | 8 of 8 | $0.0061 | 31 s | 3.5 |
| sonnet | 8 of 8 | $0.070 | 26 s | 2.5 |
| opus | 8 of 8 | $0.13 | 23 s | 2.6 |

Total: $1.62 at list prices.

## What went well

- **All three answered the question that version 0.6 is for,** with three calls each. In village-phases, 95 of 100 draws stay below 250 V, and with all inverters on the same phase it's 262 V. All of them said that the phases were drawn by chance, and that the neutral is assumed to be as thick as the phases. Sonnet and Opus also suggested taking the phases in turn from house to house.
- **Everyone told powerlib what is on a single phase,** in all six questions. Otherwise, powerlib spreads it evenly, and the voltages look better than they are.
- **Everyone noticed what sockets doesn't say:** an ordinary socket uses a single phase. And because the question wants to be certain, all of them looked at the worst case, with all twelve on the same one.
- **Models noticed more than was asked.** In charger-phase, Sonnet warned not to go by the home that gets the charger: L1 has the least load there, but the most along its branch. In sockets, Opus worked out that up to eight on one phase are fine, even if the cable gets hot. In holiday-park, Sonnet and Opus said that the limits of EN 50160 are for 95% of each week, so a few hours beyond them can be within the standard.

## What tripped the models up

All of this has changed since. No model has tried these changes yet.

| What happened | What powerlib does now |
| --- | --- |
| In evening-cars, all three compared both cases in one call. The table only had the lowest and highest voltage of each home, not that of each phase, and nothing about the neutral. So all of them had to ask again. Sonnet took the value of L2 for that of L3 in a table next to its answer. | It has the voltage of each phase, and the current in the neutral. |
| powerlib counts 1 pu as 230 V to the neutral, as in EN 50160. Models often use 400 V / √3, which is 230.9 V. Four answers had to explain the difference of 1 V, and one of them could only guess where it came from. | The answer says so. |
| With several options over a day or a year, the voltages were only in pu, and models had to convert them. | They are in volts too. |

In village-phases, Haiku first took the values of "electric car" for single chargers, which are the mean of many. powerlib warned about that, and Haiku went on with single cars. In holiday-park, it needed four tries for its first calculation. Each message said what to change.

Haiku also doubted three values in evening-cars and village-phases that are fine, and asked for three things in transformer-failure, although nothing was left out.

The calls of all 24 conversations were sent to the new version again, without a model. All numbers are the same as before. This also showed that powerlib sometimes skipped quarter hours with a few options over a year, although there was time for all of them. It no longer does that.

## Right answers per question

| Question | haiku | sonnet | opus |
| --- | --- | --- | --- |
| village-phases | 1/1 | 1/1 | 1/1 |
| evening-cars | 1/1 | 1/1 | 1/1 |
| charger-phase | 1/1 | 1/1 | 1/1 |
| street-chargers | 1/1 | 1/1 | 1/1 |
| holiday-park | 1/1 | 1/1 | 1/1 |
| sockets | 1/1 | 1/1 | 1/1 |
| transformer-failure | 1/1 | 1/1 | 1/1 |
| regional-table | 1/1 | 1/1 | 1/1 |

With one conversation per question, some of this can be chance.

## Four conversations in Claude Code

The questions above come with all the data and have one right answer. People ask more loosely. So Claude Code also got four questions like theirs, each in a conversation of its own. It picked Opus 5.5 and could use all of its usual tools, with powerlib at commit 14c849f. Together, they cost $1.36 at list prices.

| Question | Answer |
| --- | --- |
| One evening in a street with known phases, and whether another phase for one of the cars helps | Right, in every number. |
| What helps more against high voltages over a year: a second cable, or electricians who take the phases in turn? | Right: taking them in turn. |
| How low and how high is the voltage on each phase? This was about a colleague's pandapower file with 907 buses | Right for the whole street, but not for each phase. The answer said that it only knows 100 of the buses. |
| The question that version 0.6 is for, with the village in a file | Misleading. It only calculated single moments, with every home at full power, and recommended a larger transformer. Over a year, its busiest phase stays at 83% or below in 95 of 100 draws. The answer also missed that the voltage rises to 248 V on sunny days. |

powerlib has changed because of this:

| What happened | What powerlib does now |
| --- | --- |
| The answer about the village did not say that powerlib can calculate a whole year. | If phases are unknown, an answer about one moment points to overTime. |
| The solar roofs in the village had no phase. The voltage only rises to 237 V then, even over a year. | The answer names what has no phase, and says that small solar roofs are often on a single one. |
| Two of the three cases for the village were the same grid by mistake. | The answer says so, and which change had no effect. |
| For the file with 907 buses, the answer of powerlib only had the voltages of 100. | It starts with the lowest and highest voltage of each phase, from all buses. |
| To take the phases in turn, the model wrote a list of 86 chargers and solar roofs. | The description says that powerlib does this by itself if phases are unknown. |
| One of the cases was the grid as it is, which powerlib adds anyway. So it was there twice. | It is only there once. |

## Two of them again

The two questions that had gone wrong were asked once more, with powerlib at commit d9fe0a6. That cost $0.65.

| Question | Answer |
| --- | --- |
| The colleague's file | Right, now for each phase too. It also noticed that 257 V on L3 would be too much in a grid with 230 V. Only one sentence was wrong: that 539 lines have 3.97 ohm per km. That is true for 36 of them. |
| The village | Still misleading, although every number is right, and the solar roofs are on a single phase now. It says that homes never peak all at once, and offers to calculate a whole year. But it begins with a transformer that is clearly overloaded, and that is only true if they do. |

So powerlib has changed again.

| What happened | What powerlib does now |
| --- | --- |
| A warning about one line ended with "The same goes for" and the names of others. That sounds as if all of them had the same values. | It says that others have the same problem, some with other values. |
| The model read that overTime goes through a whole year, but first judged the grid by a single moment. | The answer says why a single moment is not enough for that, and which built-in values the year needs. |

## The village once more

The question about the village was asked a third time, with powerlib at commit 588f07e. That cost $0.46.

The answer is still misleading. It judges the transformer by an evening in which everything has its full power at once, with 120 to 133%, and recommends a larger one. It calls this a stress test, but leaves the whole year as the next step. It also says that the voltage gets too low in 17% of the draws. It is 1.7%, because powerlib had counted 17 of 1,000. All other numbers are right, apart from one voltage that is from another street, and power-grid-model counts the same for these 1,000 draws.

| What happened | What powerlib does now |
| --- | --- |
| In the table, powerlib had only written 17, below "draws below 0.9 pu". How many draws there were was in another place. | It says "17 of 1,000". |
| The model only read that a single moment is not enough when it already had its numbers. | The description says so, which models read before they calculate. Below the numbers, powerlib also says how to calculate the year. This is only for 20 homes or more. With fewer, everything really can run at once. |
| In all three conversations about the village, the model first read the whole file by itself. That was about two thirds of everything it had to read. | The first thing that models hear about powerlib is that it only needs the path. |

## Both once more

Then the village and the colleague's file were asked about again, with powerlib at commit 02efdae. That cost $0.39. Both answers took one calculation, and the model no longer read the files by itself.

| Question | Answer |
| --- | --- |
| The colleague's file | Right, and it used the power in the file, not a built-in year. But it took the resistance of the first line that powerlib warned about for that of all 539. Only 36 have it. |
| The village | Better, but still misleading. It calculated a whole year right away, but with every home at its full 6 kW day and night. So it found 108% at the transformer, and recommended a larger one or controlled charging. The answer does say that this makes 53 MWh a year for each home, far more than a real one uses. With 3 MWh, 95 of 100 draws stay at 75% or below, and between 220 and 248 V. One date was wrong too: the voltage is lowest in April, not in October. |

| What happened | What powerlib does now |
| --- | --- |
| The question did not say how much the homes use, and the model did not know that the file has nothing about it. | The description says that homes in a file need values for a year, and how to give them the built-in ones. |
| powerlib only warned that these loads draw the same power day and night. | It also says how much energy that is, how much a home needs, and the exact change that helps. The last line says to calculate again before answering. |
| While trying what a model could do next, another problem showed up: a profile for all loads also replaced that of the chargers, and the answer said "no warnings". | powerlib does not calculate this, and says which name only changes the homes. |
| Twice, a model took the values of the first line in a warning for those of all others. | The warning lists the ones with the same values and those with other values apart. |

## The village three times

A model answers a little differently each time. So the question about the village was asked three times, with powerlib at commit 54426fe. That cost $0.35.

All three answers are right: in 95 of 100 draws, the voltage stays between 220 and 248 V, and the busiest phase of the transformer reaches 75% at most. All of them say which values they assumed for the homes, cars and roofs, and recommend planning the phases, such as in turn from house to house.

- Two looked at the file first, and then gave the homes a built-in year as the description says.
- One calculated the homes with their full power all year, like the time before. Then it did what the last line of the answer says, and only used the second result.

| What was still wrong | What powerlib does now |
| --- | --- |
| Two answers said that the voltage is lowest on winter evenings. That is true for 55 of the 100 draws. But in the worst one, it is lowest at 13:30 on a day in April: two cars charge on L3, while the sun on L1 and L2 pulls it down further. | For a day or a year, the table of draws also says when each value comes up. |
| One answer said that 0.21 to 0.24 MW flow back at midday. 0.24 MW is what the roofs make, and at most 0.21 MW flow back. | Nothing, because the answer of powerlib has both. |
