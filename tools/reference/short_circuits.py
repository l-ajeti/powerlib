"""Short-circuit currents from pandapower, for the same grids as the power flow.

The files only hold what the grids need in addition, and the results. Most values are made up, and different for each
piece of equipment, so that a mix-up shows.
"""
import importlib
import json
import logging
import math
import random
import re
import warnings
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pandapower.shortcircuit as sc
from pandapower.pypower.idx_bus_sc import IKSS1, IKSS2, ITH, KAPPA

import random_grids
import small_grids
from generate import KNOWN_GRIDS, OUT, rows, text

# What pandapower needs for a short circuit, by its table and by our list.
DATA = {
    "ext_grid": ("externalGrids", ["s_sc_max_mva", "s_sc_min_mva", "rx_max", "rx_min"]),
    "line": ("lines", ["endtemp_degree"]),
}
RESULTS = ["ikss_ka", "ip_ka", "ith_ka", "rk_ohm", "xk_ohm"]
RUNS = [
    dict(fault="3ph", case="max", tk_s=1, lv_tol_percent=10),
    dict(fault="2ph", case="max", tk_s=0.2, lv_tol_percent=6),
    dict(fault="3ph", case="min", tk_s=3, lv_tol_percent=6),
    dict(fault="2ph", case="min", tk_s=0.5, lv_tol_percent=10),
]
LEFT_OUT = {
    "case1354pegase",  # The file would be too large.
    "case_ieee30",  # Buses of exactly 1 kV are low voltage in the standard, and medium voltage in pandapower.
}


def thermal_current(net, ppci):
    """pandapower 3.5.6 calculates with 50 Hz in every grid, and leaves out the part that fades if it fades slowly.

    See findings 5 and 6 in https://github.com/e2nIEE/pandapower/issues/3337.
    """
    bus = ppci["bus"]
    with np.errstate(invalid="ignore"):
        fading = 2 * net.f_hz * net._options["tk_s"] * np.log(bus[:, KAPPA] - 1)
        heat = np.where(fading == 0, 2, np.expm1(2 * fading) / fading)
    bus[:, ITH] = (bus[:, IKSS1] + bus[:, IKSS2]) * np.sqrt(1 + heat)


importlib.import_module("pandapower.shortcircuit.calc_sc")._calc_ith = thermal_current
kappa = importlib.import_module("pandapower.shortcircuit.kappa")
any_kappa = kappa._kappa
# A negative resistance, as in some grids converted from MATPOWER, would make the peak many times too high.
kappa._kappa = lambda rx: np.minimum(any_kappa(rx), 2)

logging.disable(logging.WARNING)
warnings.filterwarnings("ignore", module="pandapower")


def add_data(net, pick):
    """Fills in what a short circuit needs. What the grid says itself stays."""

    def fill(table, column, value):
        frame = net[table]
        given = frame[column].tolist() if column in frame else [None] * len(frame)
        frame[column] = [value(row) if old is None or old != old else old
                         for old, row in zip(given, frame.itertuples())]

    def between(low, high):
        return round(pick.uniform(low, high), 3)

    fill("ext_grid", "s_sc_max_mva", lambda grid: round(math.sqrt(3) * net.bus.vn_kv[grid.bus] * between(3, 40), 1))
    fill("ext_grid", "s_sc_min_mva", lambda grid: round(grid.s_sc_max_mva * between(0.4, 0.95), 1))
    # The same for all, because pandapower converts sources at one bus together for the peak. That is only right if they
    # have the same ratio. See finding 3 in https://github.com/e2nIEE/pandapower/issues/3369.
    rx = {column: between(0.05, 0.5) for column in ("rx_max", "rx_min")}
    for column, value in rx.items():
        fill("ext_grid", column, lambda _, value=value: value)
    fill("line", "endtemp_degree", lambda _: round(pick.uniform(40, 250)))
    net.gen["in_service"] = False
    net.sgen["in_service"] = False


def rounded(values):
    """Twelve digits are plenty, and the same on every computer. None stands for a bus that no source reaches."""
    return [float(f"{value:.12g}") if math.isfinite(value) else None for value in values]


def reference(net, runs):
    results = []
    for run in runs:
        sc.calc_sc(net, ip=True, ith=True, kappa_method="C", **run)
        found = {column: rounded(net.res_bus_sc[column].reindex(net.bus.index)) for column in RESULTS}
        results.append({**run, **found})
    data = {ours: rows(net[table], columns) for table, (ours, columns) in DATA.items() if len(net[table])}
    return {"data": data, "runs": results}


def known(name):
    grids = {**KNOWN_GRIDS, **{key: build for key, (build, _) in small_grids.GRIDS.items()}}
    net = grids[name]()
    add_data(net, random.Random(name))
    return reference(net, RUNS)


def at_random(name):
    seed = int(re.fullmatch(r"random (\d+)", name)[1])
    net, _ = random_grids.build(seed)
    add_data(net, random.Random(name))
    return reference(net, [RUNS[seed % len(RUNS)]])


def write(file, names, solve):
    with ProcessPoolExecutor(8) as pool:
        found = dict(zip(names, pool.map(solve, names, chunksize=5)))
    (OUT.parent / file).write_text(text(found) + "\n")
    print(f"{file}: {len(found)} grids")


def main():
    names = sorted(file.stem for file in OUT.glob("*.json") if file.stem not in LEFT_OUT)
    write("short-circuits.json", names, known)
    grids = json.loads((OUT.parent / "random.json").read_text())
    write("random-short-circuits.json", [grid["name"] for grid in grids], at_random)


if __name__ == "__main__":
    main()
