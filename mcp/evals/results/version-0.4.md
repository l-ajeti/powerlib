# Questions about version 0.4, 30 December 2026

Eight questions about faults to earth, tap changers, wind turbines and heaters, each asked once to Haiku 5.5, Sonnet 5.6 and Opus 5.6 at medium effort. They only had powerlib, at commit bed4411. street-fuse was already part of the [questions about short circuits](short-circuits.md), and the other seven are new. They are there to find out what trips models up, so powerlib may be improved because of them.

**Right answers: 23 of 24.** The other one is star-points. Opus left a part of the answer open there, for a good reason, as explained below.

| Model | Right | Cost per answer | Time | Tool calls |
| --- | --- | --- | --- | --- |
| haiku | 8 of 8 | $0.0044 | 25 s | 3.4 |
| sonnet | 8 of 8 | $0.067 | 25 s | 3.5 |
| opus | 7 of 8 | $0.16 | 30 s | 6.4 |

Total: $1.86 at list prices.

## What went well

- **Everybody knows now that the fuse in street-fuse does not trip in time.** In the last round, powerlib could not calculate faults to earth. Haiku left the answer open, and the other two estimated them by hand. Now all three had both currents after the first calculation: 1,776 A between two phases, and 1,115 A from one phase to earth.
- **Nobody made up missing data.** In new-connection, the grid operator only gave the short-circuit power between phases, and the switchgear seems to be enough for that. All three models still did not say yes, and asked how much current flows from one phase to earth.
- **All three got both answers in transformer-failure:** the voltage right after the failure, when the taps have not moved yet, and the one after they have.
- **Models noticed more than was asked.** Sonnet and Opus said in longest-cable that the voltage drop may be the stricter limit. Opus found in turbine-choice that the cable is overloaded by 8% at full output.

## What tripped the models up

All of this has changed since. No model has tried these changes yet.

| What happened | What powerlib does now |
| --- | --- |
| star-points left out R/X, the resistance of the grid divided by its reactance. powerlib takes 0.1 then. With that, the switchgear is enough if one star point is earthed, at 98.7% of what it can take. Haiku and Sonnet said yes. Opus tried other values, saw that the first peak is too high from 0.06 down, and left the answer open. That is fair, but still counts as wrong here. | If a lower R/X than the assumed one can make the peak too high, the answer says so next to the result. The question names R/X now. |
| In earthing-resistor, powerlib assumed a direct connection between star point and earth, without saying on which side of the transformer. Haiku took it for the wrong side. That did not change the answer. | The answer names the side. |
| Models asked for single buses by name, and got the 30 with the lowest currents as well. | Only those they ask for. |
| Models asked for a line, a transformer or a grid by name, and heard that there is no bus with that name. | They get its data. |
| In transformer-failure, the table that compares variants had no tap position where the model had set the taps itself. | It has. |

In four other answers, Haiku also listed something as missing, although nothing was needed.

The calls of all 24 conversations were sent to the new version again, without a model. The currents and voltages are the same as before.

## Right answers per question

| Question | haiku | sonnet | opus |
| --- | --- | --- | --- |
| street-fuse | 1/1 | 1/1 | 1/1 |
| longest-cable | 1/1 | 1/1 | 1/1 |
| star-points | 1/1 | 1/1 | 0/1 |
| new-connection | 1/1 | 1/1 | 1/1 |
| earthing-resistor | 1/1 | 1/1 | 1/1 |
| transformer-failure | 1/1 | 1/1 | 1/1 |
| turbine-choice | 1/1 | 1/1 | 1/1 |
| heaters | 1/1 | 1/1 | 1/1 |

With one conversation per question, some of this can be chance.
