# Questions about grid files again, 29 December 2026

The same eight questions, after powerlib changed because of the [first round](files.md). Haiku 5.5, Sonnet 5.6 and Opus 5.6 got each question once at medium effort. That makes 24 conversations. powerlib was at commit d24be09.

**Right answers: 24 of 24.** In the first round, it was 21 of 22.

powerlib was improved with these same questions, so this shows that the changes help. It does not show how good powerlib is with new questions.

| Model | Round | Right | Cost per answer | Time | Tool calls |
| --- | --- | --- | --- | --- | --- |
| haiku | first | 7 of 8 | $0.0050 | 21 s | 2.4 |
| haiku | now | 8 of 8 | $0.0051 | 23 s | 2.5 |
| sonnet | first | 8 of 8 | $0.077 | 21 s | 3.5 |
| sonnet | now | 8 of 8 | $0.075 | 21 s | 2.9 |
| opus | first, only six questions | 6 of 6 | $0.23 | 34 s | 4.2 |
| opus | now, the same six | 6 of 6 | $0.19 | 27 s | 4.2 |
| opus | now, all eight | 8 of 8 | $0.19 | 30 s | 4.4 |

Total: $2.19 at list prices.

## What we learned

- **20% more load now takes Haiku and Sonnet a single call.** All three models used `"+20%"`, which is the example in powerlib's description. Sonnet and Opus also used it in cable-fault, where nobody asked, to see how much more load the grid can take.
- **All models see the open switches in their first call,** and have the answer to cable-fault after the second. In the first round, Opus had to search for them.
- **All models find limits,** such as the highest solar power for the barn. They try many values at once, and end up within 2% of the right one.
- **The costs hardly changed,** although the answers of powerlib got shorter. Every question asks for doubts about the data, and the models use the room to check more of it. In cable-fault, Opus made nine more calls only for that. With one conversation per question, small differences can also be chance.
- **Nobody made up a folder any more.**

## What still tripped the models up

Both have changed since. No model has tried these changes yet.

| What happened | What powerlib does now |
| --- | --- |
| Haiku compared ten sizes of solar power for the barn. Each row only said that a generator was added, not how large it is. So Haiku mixed up the rows and first searched above the limit. It noticed that from the next results and a warning. | Each row comes with the values of what was added. |
| Haiku and Opus looked for a static generator in the list of generators, as Sonnet and Opus did in the first round. The message said where it is, but that took another call. | The change finds it in either list. |

## Tool calls per question, first round and now

| Question | haiku | sonnet | opus |
| --- | --- | --- | --- |
| load-growth | 2, now 1 | 3, now 1 | 3, now 4 |
| village-solar | 3, now 4 | 4, now 4 | 3, now 3 |
| cable-fault | 2, now 2 | 3, now 4 | 10, now 11 |
| does-not-converge | 2, now 2 | 3, now 2 | 2, now 2 |
| plant-generator | 4, now 4 | 6, now 5 | 5, now 4 |
| coast-line | 1, now 1 | 1, now 1 | 2, now 1 |
| worst-line | 3, now 4 | 4, now 3 | not asked, now 3 |
| line-maintenance | 2, now 2 | 4, now 3 | not asked, now 7 |
