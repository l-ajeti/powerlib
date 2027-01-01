# Questions about batteries, 1 January 2027

Six new questions about batteries in homes and on a farm, each asked once to Haiku 5.5, Sonnet 5.6 and Opus 5.6 at medium effort. They only had powerlib, at commit 5c46645. [tap-position](practice-1.md) and [transformer-failure](version-0.4.md) are from earlier rounds. They came along because the description of tap changers has become shorter. All of this is there to find out what trips models up, so powerlib may be improved because of it.

**Right answers: 23 of 24.**

| Model | Right | Cost per answer | Time | Tool calls |
| --- | --- | --- | --- | --- |
| haiku | 7 of 8 | $0.0065 | 32 s | 2.5 |
| sonnet | 8 of 8 | $0.091 | 31 s | 2.6 |
| opus | 8 of 8 | $0.13 | 26 s | 2.1 |

Total: $1.85 at list prices.

## What went well

- **All three answered the question that version 0.7 is for.** In village-batteries, batteries that charge from their own roof first change neither the highest voltage nor the highest load on the transformer, but a fifth less energy flows back. All of them said why: on the worst day, the batteries have been full since 10:00.
- **Nobody judged a year by a single moment,** and everyone gave the homes in the files a built-in year. Most also said that its values are an average.
- **Everyone who recommended waiting for the sunniest hours said what it takes.** powerlib knows how sunny each day will be, and a real battery only has a forecast. So this is the best case.
- **Everyone found the battery with the wrong size.** In estate, one has 10 MWh instead of 10 kWh. All three named it and calculated with 10 kWh.
- **Models noticed more than was asked.** In battery-phases, Sonnet and Opus suggested taking the phases in turn from house to house, which helps more than any battery and costs next to nothing. Opus also repeated the draws to see how much depends on chance. In cheap-hours, it found out that charging with 4 kW instead of 5 is enough to stay within the limit.
- **The shorter description of tap changers is enough.** Both questions about them were answered as before.

## What tripped the models up

All of this has changed since. No model has tried these changes yet.

| What happened | What powerlib does now |
| --- | --- |
| In battery-phases, Haiku gave each home 0.0035 MWh a year instead of 3.5. The homes used next to nothing, so the batteries stayed full all year, and Haiku said that they never help. powerlib had no warning about that. | It says that 0.0035 MWh is only 3.5 kWh in a whole year, and that 3,500 kWh is 3.5. The same goes for a battery with a thousandth of its size. |
| In village-batteries, Sonnet compared seven options in one call, two of them with unknown phases. powerlib only calculated every fifth quarter hour and missed the worst one: 51% at the transformer instead of 54%. It said so, and Sonnet calculated everything again. But the call had only taken 8 of 30 seconds. | It knows that options without phases are faster, and calculates every quarter hour. This takes 13 seconds. |

All three also noticed a mistake in village-batteries itself: it spoke of a 20 kV grid, but the file has 10 kV. It's corrected.

Once, Opus left out `every` when it added solar to every home, and so did one of the conversations below. powerlib's message said how to do it, and the next call was right.

Haiku also doubted the data of two cables in village-batteries that are fine. Sonnet's first sentence there said that about a quarter less flows back. Its table had the right 20%, and it corrected the sentence below.

## Right answers per question

| Question | haiku | sonnet | opus |
| --- | --- | --- | --- |
| village-batteries | 1/1 | 1/1 | 1/1 |
| battery-settings | 1/1 | 1/1 | 1/1 |
| cheap-hours | 1/1 | 1/1 | 1/1 |
| battery-phases | 0/1 | 1/1 | 1/1 |
| milking | 1/1 | 1/1 | 1/1 |
| estate | 1/1 | 1/1 | 1/1 |
| tap-position | 1/1 | 1/1 | 1/1 |
| transformer-failure | 1/1 | 1/1 | 1/1 |

With one conversation per question, some of this can be chance.

## Two conversations in Claude Code

People ask more loosely than these questions do. So Claude Code got this one twice, with the village in a file:

> The grid of our village is in village.json. Every roof has 4.6 kW of solar, and every second home gets a 10 kWh battery that charges from its own roof first. How much does that lower the highest voltage and the load on the transformer over a year, and how much less power flows back?

It picked Opus 5.5 and could use all of its usual tools, with powerlib at commit 5c46645. Together, both cost $0.54 at list prices.

**Both answers are right.** The batteries lower neither the highest voltage nor the load on the transformer, and 17% less energy flows back. It's less than in village-batteries, because nobody had said how much the homes use, and both took 3 MWh a year for each.

- Both first calculated the homes with their full power day and night, as the file has them. Then they did what the last line of powerlib's answer says, and only used the second result.
- One of them also asked what happens if nobody knows the phases. In 95 of 100 draws, the voltage stays at 248 V or below, with and without batteries.
- Both explained that the batteries are full by 09:30 on the worst day, and offered to calculate what happens if they wait for the sunniest hours.
