# Grid files

Files the way other tools save them, so that the tests cover what people will really open.

| | What it holds | Written by |
|---|---|---|
| `pandapower/` | One small grid for each kind of equipment, with pandapower's results in the same file, also for each phase, short circuits, faults to earth, and over time | `tools/reference/files.py`, which `npm run reference` runs |
| `pandapower/example_*.json` | A grid saved by older versions of pandapower, with its results | Unchanged from [pandapower's own tests](https://github.com/e2nIEE/pandapower/tree/v3.5.6/pandapower/test/test_files/old_versions), covered by [its licence](../reference/PANDAPOWER-LICENSE) |
| `matpower/` | Case files with everything that a MATPOWER grid can have, next to the results of MATPOWER's equations | By hand. `tools/reference/matpower.py` solves them, which `npm run reference` runs |

`npm run bench` compares many more files, which are too large for git or not ours to share:

- all of pandapower's example grids, saved by `files.py more` into `tools/reference/more/files/`
- the same grids with made-up data for short circuits, in `tools/reference/more/short-circuits/` for faults between phases and in `earth-faults/` for those to earth. `files.py times` measures how long pandapower takes for them
- the other files from the folder with older versions, if they are in `tools/reference/more/older/` when `files.py more` runs
- the case files that [come with MATPOWER](https://github.com/MATPOWER/matpower/tree/master/data), if they are in `tools/reference/more/matpower/` when `matpower.py more` runs
