# Practice round with variants, 25 December 2026

The ten practice questions again, after `run_power_flow` learned to compare variants and to take out equipment in turn. Only with powerlib, so 30 conversations with Haiku 5.5, Sonnet 5.6 and Opus 5.6 at medium effort. powerlib was at commit 574a767. The pandapower numbers are from the [first round](practice-1.md).

**Right answers: 30 of 30, as before, with half the tool calls.** powerlib was improved with these same questions, so this shows that the change helps. It does not show how good powerlib is with new questions.

| Model | With | Right | Cost per answer | Time | Tool calls |
| --- | --- | --- | --- | --- | --- |
| haiku | powerlib, first round | 10 of 10 | $0.0034 | 18 s | 4.5 |
| haiku | powerlib now | 10 of 10 | $0.0032 | 16 s | 2.3 |
| haiku | pandapower | 7 of 10 | $0.0040 | 29 s | 3.5 |
| sonnet | powerlib, first round | 10 of 10 | $0.044 | 15 s | 4.2 |
| sonnet | powerlib now | 10 of 10 | $0.040 | 13 s | 2.2 |
| sonnet | pandapower | 10 of 10 | $0.035 | 15 s | 1.5 |
| opus | powerlib, first round | 10 of 10 | $0.080 | 15 s | 3.9 |
| opus | powerlib now | 10 of 10 | $0.065 | 14 s | 1.4 |
| opus | pandapower | 10 of 10 | $0.074 | 16 s | 1.1 |

Total: $1.09 at list prices for 30 conversations.

## What we learned

- **The models find the new options by themselves.** They used them in 24 of 30 conversations, 23 times already in the first calculation. The other six had nothing to compare.
- **The ring with six sections now takes one call.** Before, it took 6 to 10.
- **No call was refused.**
- **A third of the calls that are left look up standard types,** often one that the question names. A type can be used without looking it up, because an unknown name is refused with the closest ones.
- **Questions for a limit take two or three calculations,** such as the highest solar power for a barn. The models close in on it.
- **Haiku once typed 1.0175 pu for 112 kV at a 110 kV bus.** Right is 1.0182. It noticed and corrected itself. If powerlib accepted kV there, nobody would have to convert.

## Tool calls per question, first round and now

| Question | haiku | sonnet | opus |
| --- | --- | --- | --- |
| village-voltage | 3, now 3 | 2, now 2 | 1, now 1 |
| car-park-cable | 4, now 1 | 5, now 3 | 4, now 2 |
| barn-solar | 6, now 4 | 5, now 5 | 6, now 2 |
| ring-losses | 10, now 1 | 7, now 1 | 6, now 1 |
| bakery-typo | 2, now 2 | 3, now 1 | 1, now 1 |
| tap-position | 7, now 4 | 6, now 3 | 5, now 2 |
| data-centre | 3, now 2 | 5, now 3 | 8, now 1 |
| regional-table | 1, now 1 | 1, now 1 | 1, now 1 |
| transformer-outage | 5, now 3 | 5, now 1 | 4, now 2 |
| wind-voltage | 4, now 2 | 3, now 2 | 3, now 1 |
