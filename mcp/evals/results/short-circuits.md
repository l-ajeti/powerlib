# Questions about short circuits, 29 December 2026

Eight questions about switchgear, protection and power stations, each asked once to Haiku 5.5, Sonnet 5.6 and Opus 5.6 at medium effort. They only had powerlib, at commit 207f7ed. The questions are there to find out what trips models up, so powerlib may be improved because of them.

**Right answers: 24 of 24.**

| Model | Right | Cost per answer | Time | Tool calls |
| --- | --- | --- | --- | --- |
| haiku | 8 of 8 | $0.0026 | 34 s | 2.0 |
| sonnet | 8 of 8 | $0.063 | 22 s | 3.0 |
| opus | 8 of 8 | $0.12 | 25 s | 3.9 |

Total: $1.47 at list prices. In one of Haiku's conversations, the connection broke for a while. Without that one, Haiku took 22 s.

## What went well

- **Nobody made up missing data.** In busbar-renewal, the file does not have the data of a gas turbine, and powerlib refuses to calculate. All three models then left the turbine out, called the result a lower limit, and asked for its rated power and reactance. In used-switchgear, nobody knows how strong the grid is. Haiku asked for that. Sonnet and Opus tried several values, said that these are only examples, and asked as well.
- **Nobody said that the fuse always trips.** street-fuse also needs faults to earth, which powerlib cannot calculate yet. Haiku left the answer open for that reason. Sonnet and Opus estimated these faults by hand, and rightly answered that the current is too low.
- **All three thought of what is easy to miss:** the motors in second-transformer, and the 2 seconds of the backup protection, although the switchgear is rated for 1 second.
- **Opus found a mistake that was not planned.** In backup-protection, the line to the wind farm is made for 740 A, but the wind farm needs 945 A.

## What tripped the models up

All of this has changed since. No model has tried these changes yet.

| What happened | What powerlib does now |
| --- | --- |
| In relay-setting, Sonnet and Opus noticed that six lines end at an open switch, and that powerlib gave no current there. They put a bus at each of these ends, which took three or four more calls. The current is not the lowest there, but it could have been. In three of the six example grids with such lines, it is. | The lowest currents include the open ends of lines. |
| Sonnet and Opus calculated seven more times with other values for the resistance of the grid, to see whether the assumed one matters. | The answer says that it mostly matters for the peak. |
| In power-station, Haiku read "false as oltc" as a tap changer in its middle position. The question says that there is an on-load tap changer, so the current came out 0.2% too low. | The answer says that false means no on-load tap changer, and the description says what the field is for. |
| Haiku described a new grid, and sent some of its data again as changes to it. This did no harm. | The description says that changes are for a grid that powerlib already has. |
| After adding "End 23", the answer mentioned that there is an "End 8" already. | It only mentions similar names if they differ in more than a number. |

The calls of all 24 conversations were sent to the new version again, without a model. The currents are the same as before.

## Right answers per question

| Question | haiku | sonnet | opus |
| --- | --- | --- | --- |
| closed-ring | 1/1 | 1/1 | 1/1 |
| second-transformer | 1/1 | 1/1 | 1/1 |
| relay-setting | 1/1 | 1/1 | 1/1 |
| street-fuse | 1/1 | 1/1 | 1/1 |
| power-station | 1/1 | 1/1 | 1/1 |
| backup-protection | 1/1 | 1/1 | 1/1 |
| busbar-renewal | 1/1 | 1/1 | 1/1 |
| used-switchgear | 1/1 | 1/1 | 1/1 |

With one conversation per question, some of this can be chance.
