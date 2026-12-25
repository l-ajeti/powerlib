# Final round, 25 December 2026

Ten questions that were not used to improve powerlib. Each was asked three times per model and set of tools, which makes 180 conversations with Haiku 5.5, Sonnet 5.6 and Opus 5.6 at medium effort. powerlib was at commit 574a767.

**Right answers: 90 of 90 with powerlib, 87 of 90 with pandapower.**

| Model | With | Right | Cost per answer | Time (median) | Tool calls per answer | Tool errors in total |
| --- | --- | --- | --- | --- | --- | --- |
| haiku | powerlib | 30 of 30 | $0.0032 | 17 s | 2.2 | 0 |
| haiku | pandapower | 27 of 30 | $0.0029 | 19 s | 2.3 | 19 |
| sonnet | powerlib | 30 of 30 | $0.041 | 13 s | 2.1 | 0 |
| sonnet | pandapower | 30 of 30 | $0.040 | 16 s | 1.5 | 3 |
| opus | powerlib | 30 of 30 | $0.071 | 16 s | 1.7 | 0 |
| opus | pandapower | 30 of 30 | $0.075 | 16 s | 1.1 | 1 |

Total: $7.03 at list prices. The time is the median, because three answers took two to four minutes, one of them with the same calls that otherwise take 24 seconds.

## What this shows

- **Sonnet and Opus got everything right with both.** For them, powerlib is as good as writing pandapower code, at about the same cost and speed, and without installing Python.
- **The difference is Haiku.** Three misses in 30 could be chance, but they have the same cause as the three in the practice round: Haiku made up the data of a cable or line instead of looking up the type that the question names.
- **No powerlib call was refused.** pandapower programs failed 23 times.
- **Large grids cost more with powerlib.** In feeder-table, the model has to write out every line with all its field names. That cost 50 to 70% more than a Python script. Accepting tables would help.

## Four standard lines had wrong data

The standard lines for 220 and 380 kV came from pandapower, and powerlib had copied them. For three of the four, reactance and capacitance can't both be right: waves on them would travel 4 to 12% faster than light. A comment in pandapower's source explains it. The reactance is that of a bundle of two or four conductors, the capacitance is estimated, and resistance and current limit are those of a single conductor.

This affects island-city. With the standard line, the city can grow to 240 MW. With a more usual reactance for a single conductor, 0.4 ohm/km, the voltage collapses at about 180 MW. Haiku and Sonnet each said so in one conversation with pandapower. Haiku's miss in this question is therefore debatable: it had made up exactly that value. By the rules set before the test, it counts as wrong.

**powerlib has corrected them since.** They now have the data of the whole bundle, and a name that says so, such as `490-AL1/64-ST1A 2-bundle 220.0`. With that line, the city can grow to 262 MW. [Values from a textbook](https://pomato.readthedocs.io/en/latest/line_parameters.html) treat bundles the same way: two or four conductors have half or a quarter of the resistance, and two or four times the current limit.

## Right answers per question

| Question | haiku, powerlib | haiku, pandapower | sonnet, powerlib | sonnet, pandapower | opus, powerlib | opus, pandapower |
| --- | --- | --- | --- | --- | --- | --- |
| factory-cable | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| transformer-size | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| heat-pumps | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| feeder-table | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| day-losses | 3/3 | 1/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| capacitor-steps | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| island-city | 3/3 | 2/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| line-outages | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| limit-typo | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| phase-shifter | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |

Wrong answers, all from Haiku with pandapower:

- day-losses, attempt 1: 1911 kWh instead of 1456, and 10.84 kV instead of 10.69
- day-losses, attempt 3: 1501 kWh instead of 1456
- island-city, attempt 1: 180 MW instead of 239.6

Haiku also doubted three lines of feeder-table in all six conversations. It has a point: the table calls them cables, but they have the data of overhead lines. This doesn't change the answer.
