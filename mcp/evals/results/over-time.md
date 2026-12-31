# Questions about a day or a year, 31 December 2026

Six new questions about a day, a month or a year, each asked once to Haiku 5.5, Sonnet 5.6 and Opus 5.6 at medium effort. They only had powerlib, at commit 32000fb. [heaters](version-0.4.md) and [capacitor-steps](final.md) are from earlier rounds. They came along because the descriptions of what they need have become shorter. All of this is there to find out what trips models up, so powerlib may be improved because of it.

**Right answers: 22 of 24.** One of the other two is fair as well, as explained below.

| Model | Right | Cost per answer | Time | Tool calls |
| --- | --- | --- | --- | --- |
| haiku | 7 of 8 | $0.0053 | 27 s | 2.9 |
| sonnet | 7 of 8 | $0.073 | 27 s | 4.8 |
| opus | 8 of 8 | $0.14 | 52 s | 5.0 |

Total: $1.71 at list prices.

## What went well

- **All three answered the question that version 0.5 is for,** after two or three calls: the transformer in village-year is overloaded for 23.5 hours a year, most of them in May, and the voltage rises to 423 V. All of them said that the values over time are built in and from 2019.
- **Nobody trusted averages where they hide the worst case.** For the four homes in wallboxes, all three calculated the moment when everything is on.
- **Nobody mixed up units.** The file in cold-store has the energy of each quarter hour in kWh, with German headings. The table in school-day is in kW.
- **Models noticed more than was asked.** In wind-lines, all three said that the wind farms of one region vary more than those of all of Germany. Sonnet also calculated a moment with full wind and little load, with the remaining line at 208%. In barn-year, Opus saw that the inverter is a little too small for its highest power and the reactive power together. A real one would feed in less then, which powerlib [leaves out](../../../docs/modelling.md#inverters-that-set-their-reactive-power). Opus worked out that the voltage would rise to 427.4 V, instead of 428.1 V.

## What tripped the models up

All of this has changed since. No model has tried these changes yet.

| What happened | What powerlib does now |
| --- | --- |
| In barn-year, Haiku used "German solar" for a single roof. That is the average of all of Germany, with lower peaks. So it found 119 hours with too much voltage instead of 751.5. powerlib only mentioned this at the end of its answer. | The answer starts with a warning, and names values that fit better. The description says that the German values are for the whole country. |
| In wallboxes, Sonnet calculated with a cable at 70 °C, and got 338 V instead of 350 V. It said so, and gave both numbers. That is fair, but still counts as wrong here. | The question names the temperature now. |
| In cold-store, powerlib said that the values of 6 hours are missing, but not when. To find out, Sonnet and Opus calculated single weeks, days and hours, with 23 calls each. | The answer says when values are missing, and which ones. |
| In one call for cold-store, Haiku left out the path of the file, and only heard that there are no such values. | The message says that every call needs the file. |

Haiku also doubted two things in village-year that are fine, and asked for three values in heaters, although nothing was left out.

The calls of all 24 conversations were sent to the new version again, without a model. All numbers are the same as before.

## Right answers per question

| Question | haiku | sonnet | opus |
| --- | --- | --- | --- |
| village-year | 1/1 | 1/1 | 1/1 |
| cold-store | 1/1 | 1/1 | 1/1 |
| school-day | 1/1 | 1/1 | 1/1 |
| barn-year | 0/1 | 1/1 | 1/1 |
| wind-lines | 1/1 | 1/1 | 1/1 |
| wallboxes | 1/1 | 0/1 | 1/1 |
| heaters | 1/1 | 1/1 | 1/1 |
| capacitor-steps | 1/1 | 1/1 | 1/1 |

With one conversation per question, some of this can be chance.
