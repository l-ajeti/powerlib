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
import pandapower as pp
import pandapower.shortcircuit as sc
from pandapower import build_branch
from pandapower.pypower.idx_bus_sc import IKCV, IKSS1, IKSS2, ITH, KAPPA

import random_grids
import small_grids
from generate import KNOWN_GRIDS, OUT, is_stand_in, rows, text

# What pandapower needs for a short circuit, by its table and by our list.
DATA = {
    "ext_grid": ("externalGrids", ["s_sc_max_mva", "s_sc_min_mva", "rx_max", "rx_min"]),
    "line": ("lines", ["endtemp_degree"]),
    "trafo": ("transformers", ["oltc", "pt_percent"]),
    "gen": ("generators", ["in_service", "sn_mva", "vn_kv", "xdss_pu", "rdss_ohm", "cos_phi", "pg_percent",
                           "power_station_trafo"]),
    "sgen": ("staticGenerators", ["sn_mva", "k"]),
    "motor": ("motors", ["bus", "pn_mech_mw", "cos_phi", "cos_phi_n", "efficiency_n_percent", "vn_kv", "lrc_pu", "rx"]),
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


def inverter_currents(net, ppci, bus_idx):
    """Adds up the sizes of all currents, as the standard does. That gives the published results of its wind farm.

    pandapower 3.5.6 adds them up with their angles, and leaves out the factor for faults between two phases.
    """
    pandapowers_way(net, ppci, bus_idx)
    if net._options["case"] == "min":
        return
    bus, base, z = ppci["bus"], ppci["internal"]["baseI"], np.abs(ppci["internal"]["Zbus"])
    factor = 1 if net._options["fault"] == "3ph" else math.sqrt(3) / 2
    bus[:, IKSS2] = factor * (z @ (bus[:, IKCV].real * base)) / np.diag(z) / base


def transformer_correction(trafos, vk, vkr, sn, *others):
    """Leaves out the factor K_T for a transformer without a real rating, because it depends on that.

    With 9,900 MVA, as in some grids from MATPOWER, the currents would be up to 24 times too high.
    """
    return np.where(is_stand_in(np.asarray(sn)), 1, any_correction(trafos, vk, vkr, sn, *others))


any_correction = build_branch._transformer_correction_factor
build_branch._transformer_correction_factor = transformer_correction
currents = importlib.import_module("pandapower.shortcircuit.currents")
pandapowers_way = currents._current_source_current
currents._current_source_current = inverter_currents
importlib.import_module("pandapower.shortcircuit.calc_sc")._calc_ith = thermal_current
kappa = importlib.import_module("pandapower.shortcircuit.kappa")
any_kappa = kappa._kappa
# A negative resistance, as in some grids converted from MATPOWER, would make the peak many times too high.
kappa._kappa = lambda rx: np.minimum(any_kappa(rx), 2)

logging.disable(logging.WARNING)
warnings.filterwarnings("ignore", module="pandapower")


def joined_buses(net):
    """The same number for all buses that closed switches join."""
    number = {bus: bus for bus in net.bus.index}
    for item in net.switch[(net.switch.et == "b") & net.switch.closed].itertuples():
        if not net.bus.in_service[[item.bus, item.element]].all():
            continue
        old, new = number[item.bus], number[item.element]
        number = {bus: new if value == old else value for bus, value in number.items()}
    return number


def add_data(net, pick, most_stations=math.inf):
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

    # pandapower also mixes up a generator with other sources at its bus. So each kind of source keeps to its own buses,
    # and a unit test covers the others.
    node = joined_buses(net)
    taken = {node[bus] for bus in net.ext_grid.bus}
    for index in net.gen.index[net.gen.in_service]:
        place = node[net.gen.bus[index]]
        net.gen.at[index, "in_service"] = bool(net.bus.in_service[net.gen.bus[index]]) and place not in taken
        taken.add(place)
    for bus in net.bus.index[net.bus.vn_kv <= 35]:
        if node[bus] in taken or pick.random() > 0.2:
            continue
        taken.add(node[bus])
        rx = between(0.1, 0.5)
        for _ in range(pick.choice([1, 1, 2])):
            pp.create_motor(net, bus, pn_mech_mw=float(f"{net.bus.vn_kv[bus] * between(0.05, 0.5):.3g}"), rx=rx,
                            cos_phi=between(0.7, 0.9), cos_phi_n=between(0.8, 0.95), lrc_pu=between(4, 8),
                            efficiency_n_percent=round(100 * between(0.85, 0.97), 1),
                            vn_kv=float(f"{net.bus.vn_kv[bus] * pick.choice([0.95, 1]):.5g}"))

    fill("gen", "sn_mva", lambda gen: round(max(abs(gen.p_mw * gen.scaling), 0.05) * between(1.1, 1.8), 3))
    fill("gen", "vn_kv", lambda gen: float(f"{net.bus.vn_kv[gen.bus] * pick.choice([1, 1.05]):.5g}"))
    fill("gen", "xdss_pu", lambda _: between(0.1, 0.3))
    fill("gen", "rdss_ohm", lambda gen: float(f"{between(0.01, 0.15) * gen.xdss_pu * gen.vn_kv**2 / gen.sn_mva:.4g}"))
    fill("gen", "cos_phi", lambda _: between(0.75, 0.95))
    fill("gen", "pg_percent", lambda _: pick.choice([0, 0, 5, 7.5]))
    fill("sgen", "sn_mva", lambda gen: round(max(abs(gen.p_mw * gen.scaling), 0.01) * between(1, 1.4), 3))
    fill("sgen", "k", lambda _: between(1, 2))

    # Some generators have a transformer of their own.
    net.gen["power_station_trafo"] = None
    net.trafo["power_station_unit"] = False
    net.trafo["oltc"], net.trafo["pt_percent"] = None, math.nan
    opened = set(net.switch.element[(net.switch.et == "t") & ~net.switch.closed])
    for index, trafo in net.trafo.iterrows():
        if net.trafo.power_station_unit.sum() >= most_stations:
            break
        is_connected = trafo.in_service and net.bus.in_service[[trafo.hv_bus, trafo.lv_bus]].all() and index not in opened
        if not is_connected or pick.random() < 0.3:
            continue
        free = net.gen.in_service & net.gen.power_station_trafo.isna()
        for generator in net.gen.index[free & (net.gen.bus.map(node) == node[trafo.lv_bus])]:
            net.gen.at[generator, "power_station_trafo"] = index
            net.trafo.at[index, "power_station_unit"] = True
            net.trafo.at[index, "oltc"] = pick.random() < 0.5 and not is_stand_in(trafo.sn_mva)
            # Without this, pandapower takes the last tap instead of the neutral one.
            net.trafo.at[index, "pt_percent"] = pick.choice([0, between(1, 12)])


def rounded(values):
    """Twelve digits are plenty, and the same on every computer. None stands for a bus that no source reaches."""
    return [float(f"{value:.12g}") if math.isfinite(value) else None for value in values]


def reference(net, runs):
    results = []
    for run in runs:
        sc.calc_sc(net, ip=True, ith=True, kappa_method="C", **run)
        found = {column: rounded(net.res_bus_sc[column].reindex(net.bus.index)) for column in RESULTS}
        results.append({**run, **found})
    data = {ours: [row for row in rows(net[table], columns) if len(row) > 1] for table, (ours, columns) in DATA.items()}
    return {"data": {ours: items for ours, items in data.items() if items}, "runs": results}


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
