"""Faults from one line to earth in pandapower, for the same grids as the other short circuits.

The files only hold what the grids need on top of the data for those, and the results. All of these values are made up, and
different for each piece of equipment, so that a mix-up shows. Inverters are out of service, because pandapower adds their
current as in a fault between three phases.
"""
import importlib
import json
import logging
import math
import random
import re

import numpy as np
import pandapower.shortcircuit as sc
from pandapower.pypower.idx_brch import BR_B, BR_B_ASYM, BR_G, BR_G_ASYM, BR_R, BR_STATUS, F_BUS, T_BUS
from pandapower.pypower.idx_bus import BS, GS

import random_grids
import short_circuits
import small_grids
from generate import KNOWN_GRIDS, OUT, rows

SIDES = ("hv", "mv", "lv")
# What pandapower needs for a fault to earth, by its table and by our list.
DATA = {
    "ext_grid": ("externalGrids", ["x0x_max", "x0x_min", "r0x0_max", "r0x0_min"]),
    "line": ("lines", ["r0_ohm_per_km", "x0_ohm_per_km", "c0_nf_per_km"]),
    "trafo": ("transformers", ["vector_group", "vk0_percent", "vkr0_percent", "mag0_percent", "mag0_rx", "si0_hv_partial",
                               "rn_hv_ohm", "xn_hv_ohm", "rn_lv_ohm", "xn_lv_ohm"]),
    "trafo3w": ("threeWindingTransformers", ["vector_group"] + [f"vk{r}0_{side}_percent" for side in SIDES for r in ("", "r")]),
}
RUNS = [
    dict(case="max", lv_tol_percent=10), dict(case="min", lv_tol_percent=6), dict(case="max", lv_tol_percent=6),
    dict(case="min", lv_tol_percent=10),
]
# Yzn is missing, because pandapower has a wrong factor for it. See finding 1 in its issue 3337.
TWO_WINDINGS = ["Dyn", "Dyn", "YNd", "YNd", "Yyn", "YNyn", "YNyn", "YNy", "Dd", "Yy", "Yd", "Dy"]
# YNyy is missing, because it depends on the core, which pandapower leaves out with three windings.
THREE_WINDINGS = ["YNyd", "YNdy", "Yynd", "Ydyn", "YNynd", "YNynd", "YNdyn", "YNdd", "Ddd", "Dynyn"]


def with_way_to_earth(net, *others):
    """Gives each part of the grid without any way to earth a tiny one.

    Without it, the matrix of pandapower 3.5.6 is singular, and the currents of other parts can be up to 97% too low. See
    finding 2 in https://github.com/e2nIEE/pandapower/issues/3337.
    """
    ppc, ppci = pandapowers_way(net, *others)
    bus, branch = ppci["bus"], ppci["branch"]
    first = list(range(len(bus)))

    def find(i):
        while first[i] != i:
            i = first[i]
        return i

    leads = np.abs(bus[:, GS]) + np.abs(bus[:, BS]) > 1e-14
    for row in branch[branch[:, BR_STATUS].real != 0]:
        start, stop = int(row[F_BUS].real), int(row[T_BUS].real)
        # Transformers that let no such current through have a huge impedance instead.
        if abs(row[BR_R]) < 1e15:
            first[find(start)] = find(stop)
        leads[start] |= abs(row[BR_G]) + abs(row[BR_B]) > 1e-14
        leads[stop] |= abs(row[BR_G] + row[BR_G_ASYM]) + abs(row[BR_B] + row[BR_B_ASYM]) > 1e-14
    has_way = {find(i) for i in np.flatnonzero(leads)}
    for i in range(len(bus)):
        if find(i) not in has_way:
            bus[i, GS] += 1e-7 * ppci["baseMVA"]
    return ppc, ppci


calculation = importlib.import_module("pandapower.shortcircuit.calc_sc")
pandapowers_way = calculation._pd2ppc_zero
calculation._pd2ppc_zero = with_way_to_earth
zero = importlib.import_module("pandapower.pd2ppc_zero")
zero._transformer_correction_factor = short_circuits.transformer_correction
# pandapower gives every generator a made-up way to earth.
zero._add_gen_sc_impedance_zero = lambda net, ppc: None
logging.disable(logging.WARNING)


def add_earth_data(net, pick):
    def between(low, high):
        return round(pick.uniform(low, high), 4)

    line = net.line
    has_capacitance = pick.random() < 0.8
    line["r0_ohm_per_km"] = [r * between(1.5, 5) for r in line.r_ohm_per_km]
    line["x0_ohm_per_km"] = [x * between(1, 4.5) for x in line.x_ohm_per_km]
    line["c0_nf_per_km"] = [c * between(0.3, 1) if has_capacitance else 0.0 for c in line.c_nf_per_km]
    for case in ("max", "min"):
        net.ext_grid[f"x0x_{case}"] = [between(0.5, 4) for _ in net.ext_grid.index]
        net.ext_grid[f"r0x0_{case}"] = [between(0.05, 1) for _ in net.ext_grid.index]

    trafo = net.trafo
    if len(trafo):
        def group(row):
            if row.power_station_unit:  # Its delta winding is at the generator.
                return pick.choice(["YNd", "YNd", "YNd", "Yd"])
            return "Dyn" if row.vn_lv_kv < 1 and pick.random() < 0.7 else pick.choice(TWO_WINDINGS)

        trafo["vector_group"] = [group(row) for row in trafo.itertuples()]
        trafo["vk0_percent"] = [abs(vk) * between(0.7, 1.1) for vk in trafo.vk_percent]
        trafo["vkr0_percent"] = [min(abs(vkr) * between(0.8, 1.5), 0.9 * vk0)
                                 for vkr, vk0 in zip(trafo.vkr_percent, trafo.vk0_percent)]
        trafo["mag0_percent"] = [between(300, 10000) for _ in trafo.index]
        trafo["mag0_rx"] = [between(0, 0.4) for _ in trafo.index]
        trafo["si0_hv_partial"] = [between(0.3, 0.95) for _ in trafo.index]
        for r in ("r", "x"):
            trafo[f"{r}n_ohm"] = 0.0
            for side in ("hv", "lv"):
                trafo[f"{r}n_{side}_ohm"] = math.nan
        for index, row in trafo.iterrows():
            # pandapower splits the impedance of a star point if both sides have one. See its issue 3206.
            side = {"YNd": "hv", "YNy": "hv", "Dyn": "lv", "Yyn": "lv"}.get(row.vector_group)
            for r in ("r", "x"):
                if side is None or pick.random() > 0.3:
                    continue
                ohm = between(0, 0.1) * row[f"vn_{side}_kv"]
                trafo.at[index, f"{r}n_ohm"] = ohm
                # In pandapower, transformers in parallel share the impedance. In powerlib, each has its own.
                trafo.at[index, f"{r}n_{side}_ohm"] = ohm * row.parallel

    trafo3w = net.trafo3w
    if len(trafo3w):
        trafo3w["vector_group"] = [pick.choice(THREE_WINDINGS) for _ in trafo3w.index]
        for side in SIDES:
            trafo3w[f"vk0_{side}_percent"] = [vk * between(0.8, 1.05) for vk in trafo3w[f"vk_{side}_percent"]]
            trafo3w[f"vkr0_{side}_percent"] = [vkr * between(0.8, 1.2) for vkr in trafo3w[f"vkr_{side}_percent"]]

    if len(net.impedance):
        for column in ("rft", "xft"):
            net.impedance[f"{column}0_pu"] = [value * between(1, 4) for value in net.impedance[f"{column}_pu"]]
        for column in ("rtf", "xtf"):
            net.impedance[f"{column}0_pu"] = net.impedance[f"{column[0]}ft0_pu"]
        net.impedance[["gf0_pu", "bf0_pu", "gt0_pu", "bt0_pu"]] = 0.0


def with_way(found):
    """Where more than the tiny way from with_way_to_earth leads to earth. That one is nothing but a resistance."""
    return found.rk0_ohm < 1e4 * found.xk0_ohm.abs()


def at_power_stations(net):
    """The positions of all buses that a generator with its own transformer is joined to.

    The standard has other corrections for a fault there, which pandapower leaves out if the fault is to earth.
    """
    node = short_circuits.joined_buses(net)
    stations = net.gen[net.gen.in_service & net.gen.power_station_trafo.notna()]
    places = {node[bus] for bus in stations.bus}
    return [i for i, bus in enumerate(net.bus.index) if node[bus] in places]


def reference(net, name, runs):
    add_earth_data(net, random.Random(f"earth {name}"))
    net.sgen["in_service"] = False
    results = []
    for run in runs:
        sc.calc_sc(net, fault="1ph", ip=False, ith=False, **run)
        found = net.res_bus_sc.reindex(net.bus.index)
        has_way = with_way(found)
        ikss = short_circuits.rounded(found.ikss_ka.where(has_way | found.ikss_ka.isna(), 0))
        impedances = {column: short_circuits.rounded(found[column].where(has_way)) for column in ("rk0_ohm", "xk0_ohm")}
        results.append({**run, "ikss_ka": ikss, **impedances})
    data = {ours: rows(net[table], columns) for table, (ours, columns) in DATA.items()}
    return {"data": {ours: items for ours, items in data.items() if items}, "runs": results,
            "left_out": at_power_stations(net)}


def known(name):
    grids = {**KNOWN_GRIDS, **{key: build for key, (build, _) in small_grids.GRIDS.items()}}
    net = grids[name]()
    short_circuits.add_data(net, random.Random(name))
    return reference(net, name, RUNS[:2])


def at_random(name):
    seed = int(re.fullmatch(r"random (\d+)", name)[1])
    net, _ = random_grids.build(seed)
    short_circuits.add_data(net, random.Random(name))
    return reference(net, name, [RUNS[seed % len(RUNS)]])


def main():
    names = sorted(file.stem for file in OUT.glob("*.json") if file.stem not in short_circuits.LEFT_OUT)
    short_circuits.write("earth-faults.json", names, known)
    grids = json.loads((OUT.parent / "random.json").read_text())
    short_circuits.write("random-earth-faults.json", [grid["name"] for grid in grids], at_random)


if __name__ == "__main__":
    main()
