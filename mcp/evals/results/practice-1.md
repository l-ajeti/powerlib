# Practice round, 25 December 2026

Ten practice questions, each asked once per model and set of tools. That makes 60 conversations with Haiku 5.5, Sonnet 5.6 and Opus 5.6 at medium effort. powerlib was at commit 49b7b70.

**Right answers: 30 of 30 with powerlib, 27 of 30 with pandapower.** With one attempt per question, this is a first impression and no proof.

## What we learned

- **All three wrong answers came from Haiku with pandapower.** Each time it made up the data of a cable or line instead of looking up the type that the question names. Twice it took copper for aluminium. In the third case, the wind farm, it was only 7% off.
- **One standard cable had wrong data.** pandapower's resistance for NAYY 4x120 SE is 11% too low, and powerlib had copied it. Only Opus noticed, in the car park question. [A cable catalogue](https://dam.rexel.si/assets/1/1A145794F0B54D85B70CC548CC773D79/doc/1FECFB07A7504DFD9E2CC3AF29989832/2739075_katalog_tehnicnih_informacij_2.pdf) lists it with 0.253 ohm/km instead of 0.225. With that, the cable no longer keeps the voltage that the question asks for. powerlib is corrected now, and both answers count as right, because pandapower still leads to the other one.
- **powerlib's messages help.** Haiku once forgot a transformer. The message named the mistake, and the next try was right.
- **powerlib takes more calls,** because every variant needs its own. For the ring with six sections, that was 6 to 10 calls, while one Python script tries all six. So powerlib cost 25% more than pandapower with Sonnet and 9% more with Opus, but 15% less with Haiku.
- **Haiku once sent the name of a grid instead of its id.** The message now says where to find the id.

## Numbers

| Model | With | Right | Cost per answer | Time | Tool calls | Tool errors |
| --- | --- | --- | --- | --- | --- | --- |
| haiku | powerlib | 10 of 10 (100%) | $0.0034 | 18 s | 4.5 | 0.2 |
| haiku | pandapower | 7 of 10 (70%) | $0.0040 | 29 s | 3.5 | 0.5 |
| sonnet | powerlib | 10 of 10 (100%) | $0.044 | 15 s | 4.2 | 0.0 |
| sonnet | pandapower | 10 of 10 (100%) | $0.035 | 15 s | 1.5 | 0.0 |
| opus | powerlib | 10 of 10 (100%) | $0.080 | 15 s | 3.9 | 0.0 |
| opus | pandapower | 10 of 10 (100%) | $0.074 | 16 s | 1.1 | 0.0 |

| Question | haiku, powerlib | haiku, pandapower | sonnet, powerlib | sonnet, pandapower | opus, powerlib | opus, pandapower |
| --- | --- | --- | --- | --- | --- | --- |
| village-voltage | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| car-park-cable | 1/1 | 0/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| barn-solar | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| ring-losses | 1/1 | 0/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| bakery-typo | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| tap-position | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| data-centre | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| regional-table | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| transformer-outage | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| wind-voltage | 1/1 | 0/1 | 1/1 | 1/1 | 1/1 | 1/1 |

Total: $2.41 at list prices for 60 conversations.

Wrong answers:
- car-park-cable, pandapower, haiku, attempt 1: cable is "NAYY 4x120 SE" instead of "NAYY 4x150 SE"; voltageV is 385 instead of 383.23
- ring-losses, pandapower, haiku, attempt 1: lossesKw is 40.4 instead of 52.212
- wind-voltage, pandapower, haiku, attempt 1: fullPowerMvar is -7.7 instead of -8.3328

Doubts about data that is fine:
- car-park-cable, pandapower, opus, attempt 1: NAYY 4x120 SE
- data-centre, pandapower, haiku, attempt 1: The conductor designation '243-AL1/39-ST1A 110.0' has a trailing '110.0' that looks like a voltage rating, not part of the conductor type; the line parameters should be confirmed.
