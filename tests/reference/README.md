# Reference data

`grids/` holds inputs and results from pandapower 3.5.6, written by `tools/reference/generate.py`. `outages.json` says what pandapower calculates when one line or transformer of a grid is out, for each of them in turn. `limits.json` has the voltages and reactive power of five grids whose generators stop at their limits. Run `npm run reference` to recreate everything.

The data is covered by pandapower's licence, in `PANDAPOWER-LICENSE`. It is not part of the npm package.

Two grids differ from the original IEEE data, because pandapower has tap changers on the wrong side: 16 in case300 and all 17 in case57. We leave them that way, since the point is to compare with pandapower. In case57 it lowers the voltage at bus 30 from 0.936 to 0.720 pu.

One correction is applied: transformers with a negative `i0_percent` are treated as capacitive. pandapower 3.5.6 ignores the sign, which makes case118 differ from the original IEEE data by up to 0.014 pu. Its develop branch has [fixed this](https://github.com/e2nIEE/pandapower/issues/3110).
