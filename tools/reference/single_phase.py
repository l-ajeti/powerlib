"""Grids with equipment on a single phase, calculated by pandapower and by power-grid-model.

    single_phase.py          the grids for the tests, as listed here
    single_phase.py more     these two and 19 of pandapower's example grids for low voltage, with more digits, for npm run bench
    single_phase.py times    how long both programs take for them, one after the other

- 200 random grids of low and medium voltage. Every second one only has what pandapower can do here, so both solve it. The
  others also have zigzag windings, three windings, shunts, joined buses and loads that depend on the voltage.
- Kerber's village, which AI models also get in our tests, with solar on every roof and a charger at every second home
- the IEEE's test grid for low voltage in Europe, which comes with pandapower. All of its 55 homes are on a single phase.

powerlib holds the voltage of each phase at an external grid, whatever flows. In pandapower, it gives way a little, unless its
short-circuit power is huge. The same goes for the core of a transformer, which powerlib leaves out next to a delta winding.
So both are as good as gone here.
"""
import json
import math
import random
import re
import statistics
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from functools import partial
from pathlib import Path

import numpy as np
import pandapower as pp
import pandapower.networks as pn
from pandapower.pf.runpp_3ph import runpp_3ph
from power_grid_model.errors import IterationDiverge

from earth_faults import DATA, SIDES
from generate import INPUTS, OUT, rows, text
from independent import equipment_of, with_shares
from random_grids import compact

COUNT = 200
MORE = Path(__file__).parent / "more" / "single-phase"
TIMES = "times.json"
PHASES = {"L1": "a", "L2": "b", "L3": "c"}
HOLDS = dict(s_sc_max_mva=1e12, rx_max=0.1, x0x_max=1.0, r0x0_max=0.1)
NO_CORE = dict(mag0_percent=1e12, mag0_rx=0.0, si0_hv_partial=0.5)
# How windings are connected, and how far they lag behind the one for medium voltage. A zigzag winding has a tenth of the usual
# impedance in power-grid-model. Those that start with YN only let a current through if medium voltage has a neutral too.
TWO_WINDINGS = [("Dyn", 150)] * 4 + [("Dyn", 330)] * 2
ZIGZAG = [("Yzn", 150)] * 2
THREE_WINDINGS = [("Dynyn", 150, 150), ("Dynyn", 150, 330), ("Dynd", 150, 0)]
EARTHED = {"two": [("YNyn", 0)] * 3, "three": [("YNynd", 0, 150), ("YNdyn", 150, 0), ("YNynyn", 0, 0)] * 2}


def on_one_phase(net, table, bus, phase, p_mw, q_mvar=0.0, **options):
    """Adds a load or static generator on one phase. In pandapower, every row has a power for each of them."""
    create = {"load": pp.create_asymmetric_load, "sgen": pp.create_asymmetric_sgen}[table]
    create(net, bus, **{f"p_{PHASES[phase]}_mw": p_mw, f"q_{PHASES[phase]}_mvar": q_mvar}, **options)


def build(seed):
    pick = random.Random(f"phases {seed}")
    is_plain = seed % 2 == 0

    def chance(share):
        return pick.random() < share

    def between(low, high):
        return round(pick.uniform(low, high), 3)

    net = pp.create_empty_network(f_hz=pick.choice([50, 60]), sn_mva=pick.choice([0.1, 1, 10]))
    kv = pick.choice([10, 20])
    # Some have a neutral at medium voltage too, as in North America.
    is_earthed = chance(0.3)

    def line(first, second, r, x, c, km):
        data = dict(r_ohm_per_km=between(*r), x_ohm_per_km=between(*x), c_nf_per_km=between(*c))
        index = pp.create_line_from_parameters(
            net, first, second, length_km=between(*km), max_i_ka=pick.choice([0.14, 0.27]), df=pick.choice([1, 1, 0.9]),
            parallel=pick.choice([1, 1, 1, 2]), g_us_per_km=0 if is_plain else pick.choice([0, 3]),
            r0_ohm_per_km=round(data["r_ohm_per_km"] * between(1.5, 5), 3),
            x0_ohm_per_km=round(data["x_ohm_per_km"] * between(1, 4.5), 3),
            c0_nf_per_km=round(data["c_nf_per_km"] * between(0.3, 1), 3), **data)
        # Behind an open end at medium voltage, a part could be left that has supply through low voltage, but no neutral.
        for bus in (first, second):
            if chance(0.04) and not (is_earthed and first in medium):
                pp.create_switch(net, bus, index, "l", closed=False)

    def grow(group, count, *data):
        """Adds buses to a part of the grid, sometimes with a loop, or with a busbar in two halves."""
        for _ in range(count):
            group.append(pp.create_bus(net, net.bus.vn_kv[group[0]]))
            line(pick.choice(group[:-1]), group[-1], *data)
        if len(group) > 3 and chance(0.4):
            line(*pick.sample(group, 2), *data)
        if not is_plain and chance(0.3):
            group.append(pp.create_bus(net, net.bus.vn_kv[group[0]]))
            pp.create_switch(net, group[-2], group[-1], "b", closed=chance(0.8))

    def equip(group, size):
        for bus in group:
            for _ in range(pick.choice([0, 1, 1, 2, 3])):
                table = pick.choice(["load", "load", "sgen"])
                on_one_phase(net, table, bus, pick.choice(list(PHASES)), between(0.5, 8) * size / 1000,
                             between(-1, 3) * size / 1000, scaling=pick.choice([1, 1, 0.6]), in_service=not chance(0.05))
            if chance(0.3):
                pp.create_load(net, bus, between(0, 20) * size / 1000, between(-5, 10) * size / 1000)
            if chance(0.15):
                # Without a type that it knows, pandapower leaves these out here.
                pp.create_sgen(net, bus, between(0, 20) * size / 1000, between(-5, 5) * size / 1000, type="wye")
            if not is_plain and chance(0.1):
                pp.create_shunt(net, bus, between(-20, 10) * size / 1000, between(0, 1) * size / 1000)

    def two_windings():
        groups = TWO_WINDINGS + (EARTHED["two"] if is_earthed else []) + ([] if is_plain else ZIGZAG)
        group, shift = pick.choice(groups)
        low, share = pp.create_bus(net, 0.4), 0.1 if "z" in group else 1
        for _ in range(pick.choice([1, 1, 1, 2])):
            vk, vkr = between(4, 6), between(0.9, 2)
            pp.create_transformer_from_parameters(
                net, pick.choice(medium), low, sn_mva=pick.choice([0.16, 0.25, 0.4, 0.63]), vn_hv_kv=kv,
                vn_lv_kv=pick.choice([0.4, 0.42]), vk_percent=vk, vkr_percent=vkr, pfe_kw=between(0.3, 1),
                i0_percent=between(0.4, 0.8), shift_degree=shift, tap_side="hv", tap_neutral=0, tap_pos=pick.randint(-2, 2),
                tap_step_percent=2.5, tap_changer_type="Ratio", parallel=pick.choice([1, 1, 1, 2]), vector_group=group,
                vk0_percent=vk * share, vkr0_percent=vkr * share, **NO_CORE)
        return {low: True}

    def three_windings():
        group, *shifts = pick.choice(THREE_WINDINGS + (EARTHED["three"] if is_earthed else []))
        low = [pp.create_bus(net, 0.4) for _ in range(2)]
        # Resistances have the same share in all impedances, as power-grid-model needs it. See independent.py.
        share, impedances = between(0.1, 0.4), {}
        for side in SIDES:
            vk = between(5, 8)
            impedances.update({f"vk_{side}_percent": vk, f"vk0_{side}_percent": vk,
                               f"vkr_{side}_percent": vk * share, f"vkr0_{side}_percent": vk * share})
        pp.create_transformer3w_from_parameters(
            net, pick.choice(medium), *low, sn_hv_mva=0.8, sn_mv_mva=0.5, sn_lv_mva=0.4, vn_hv_kv=kv, vn_mv_kv=0.42,
            vn_lv_kv=0.4, pfe_kw=0, i0_percent=0, shift_mv_degree=shifts[0], shift_lv_degree=shifts[1],
            tap_side=pick.choice(SIDES), tap_neutral=0, tap_pos=pick.randint(-2, 2), tap_step_percent=2.5, tap_step_degree=0,
            tap_changer_type="Ratio", vector_group=group, mag0_percent=1e12, **impedances)
        return dict(zip(low, [kind == "yn" for kind in re.findall("yn|d", group.lower())[1:]]))

    medium = [pp.create_bus(net, kv)]
    pp.create_ext_grid(net, medium[0], vm_pu=between(0.98, 1.04), va_degree=pick.choice([0, 0, 15]), is_earthed=is_earthed, **HOLDS)
    grow(medium, pick.randint(0, 3), (0.1, 0.5), (0.1, 0.38), (10, 300), (0.2, 5))
    # Without a neutral, the other programs let loads for three phases send a small current through the earth, which powerlib
    # rules out. So such parts have none here.
    if is_earthed:
        equip(medium, 20)
    for _ in range(pick.randint(1, 2)):
        supplied = three_windings() if not is_plain and chance(0.4) else two_windings()
        for low, has_neutral in supplied.items():
            group = [low]
            grow(group, pick.randint(1, 9), (0.12, 0.9), (0.07, 0.1), (200, 900), (0.01, 0.15))
            if has_neutral:
                equip(group, 1)
    return net


def with_neutral(net):
    """Gives every cable a neutral as thick as the phases, and every transformer the usual connection."""
    net.line["r0_ohm_per_km"], net.line["x0_ohm_per_km"] = 4 * net.line.r_ohm_per_km, 4 * net.line.x_ohm_per_km
    net.line["c0_nf_per_km"] = net.line.c_nf_per_km
    for column, value in {"vector_group": "Dyn", "vk0_percent": net.trafo.vk_percent, "vkr0_percent": net.trafo.vkr_percent,
                          **NO_CORE}.items():
        net.trafo[column] = value
    for column, value in HOLDS.items():
        net.ext_grid[column] = value
    return net


def village():
    """Kerber's village with 57 homes, on phases picked by chance. Its neutrals are as thick as the phases."""
    pick = random.Random("village")
    random.seed("village")  # pandapower picks some of the cables by chance.
    net = with_neutral(pn.create_kerber_dorfnetz())
    net.load["scaling"] = 0.3
    for number, bus in enumerate(list(net.load.bus)):
        on_one_phase(net, "sgen", bus, pick.choice(list(PHASES)), 0.0046, scaling=0.25)
        if number % 2 == 0:
            on_one_phase(net, "load", bus, pick.choice(list(PHASES)), 0.0037)
    return net


def ieee():
    """The IEEE's grid at the minute with the highest load."""
    net = pn.ieee_european_lv_asymmetric("on_peak_566")
    for column, value in NO_CORE.items():
        net.trafo[column] = value
    for column, value in HOLDS.items():
        net.ext_grid[column] = value
    return net


EXAMPLES = [
    "create_dickert_lv_network", "create_cigre_network_lv", "create_kerber_landnetz_freileitung_1",
    "create_kerber_landnetz_freileitung_2", "create_kerber_landnetz_kabel_1", "create_kerber_landnetz_kabel_2",
    "create_kerber_vorstadtnetz_kabel_1", "create_kerber_vorstadtnetz_kabel_2", "kb_extrem_landnetz_freileitung",
    "kb_extrem_landnetz_kabel", "kb_extrem_landnetz_freileitung_trafo", "kb_extrem_landnetz_kabel_trafo", "kb_extrem_dorfnetz",
    "kb_extrem_dorfnetz_trafo", "kb_extrem_vorstadtnetz_1", "kb_extrem_vorstadtnetz_2", "kb_extrem_vorstadtnetz_trafo_1",
    "kb_extrem_vorstadtnetz_trafo_2", "lv_schutterwald",
]


def example(name):
    """One of these grids, with every load on a phase picked by chance. Some would collapse with more than half of their load."""
    pick = random.Random(name)
    random.seed(name)
    net = with_neutral(getattr(pn, name)())
    for _, item in net.load.iterrows():
        on_one_phase(net, "load", int(item.bus), pick.choice(list(PHASES)), item.p_mw, item.q_mvar,
                     scaling=item.scaling / 2, in_service=bool(item.in_service))
    net.load.drop(net.load.index, inplace=True)
    return net


MORE_GRIDS = {"village": village, "ieee_european_lv": ieee,
              **{name.replace("create_", ""): partial(example, name) for name in EXAMPLES}}


def as_json(name, net):
    """The grid in our own fields. What is on a single phase comes last, with its number in pandapower plus 10000."""
    grid = {"name": name, "frequencyHz": float(net.f_hz), "baseMva": float(net.sn_mva)}
    for table, (ours, columns) in INPUTS.items():
        more = DATA[table][1] if table in ("line", "trafo", "trafo3w") else []
        grid[ours] = rows(net[table], columns + more + (["mag0_percent"] if table == "trafo3w" else []))
    if "is_earthed" in net.ext_grid and net.ext_grid.is_earthed.all():
        for item in grid["externalGrids"]:
            item.update(x0xMax=1, r0x0Max=0.1)
    for table in ("load", "sgen"):
        for index, item in net[f"asymmetric_{table}"].iterrows():
            used = [(phase, letter) for phase, letter in PHASES.items() if item[f"p_{letter}_mw"] or item[f"q_{letter}_mvar"]]
            for phase, letter in used:
                grid[INPUTS[table][0]].append({
                    "id": 10_000 + index, "bus": int(item.bus), "pMw": float(item[f"p_{letter}_mw"]),
                    "qMvar": float(item[f"q_{letter}_mvar"]), "scaling": float(item.scaling), "inService": bool(item.in_service),
                    "phase": phase})
            assert len(used) == 1, "every row has to be on one phase"
    return grid


def from_pandapower(net):
    """What pandapower finds: three values for each quantity, one for each phase. And the neutral, and how uneven they are."""
    # Its last steps stop at 3e-8 per unit, so a small base makes them more precise.
    net.sn_mva = 0.001
    runpp_3ph(net, tolerance_mva=1e-10, max_iteration=100, trafo_model="t")
    bus, line, trafo = net.res_bus_3ph, net.res_line_3ph, net.res_trafo_3ph

    def each(table, *names):
        return table[[name.replace("?", letter) for name in names for letter in "abc"]].to_numpy()

    return {
        "buses": np.column_stack([each(bus, "vm_?_pu", "va_?_degree"), bus.unbalance_percent]),
        # It has no values where there is no supply, so nothing flows there.
        "lines": np.nan_to_num(np.column_stack(
            [each(line, "p_?_from_mw", "q_?_from_mvar", "i_?_to_ka"), line[["i_n_from_ka", "i_n_to_ka"]].max(axis=1)])),
        "transformers": np.nan_to_num(
            np.column_stack([each(trafo, "p_?_hv_mw", "q_?_hv_mvar", "i_?_lv_ka"), trafo.loading_percent])),
    }


def from_power_grid_model(grid):
    """The same from power-grid-model, which has no results for the neutral, and another way to count the loading."""
    equipment, numbers = equipment_of(grid, "pi")
    found = equipment.solve(grid["frequencyHz"], symmetric=False, error_tolerance=1e-10)

    def ends(first, last):
        """The power into one end, and the current at the other one."""
        return [*(found[first]["p_from"] / 1e6), *(found[first]["q_from"] / 1e6), *(found[last]["i_to"] / 1e3)]

    buses = [found[n] for n in numbers["buses"].values()]
    return {
        "buses": [[*row["u_pu"], *np.degrees(row["u_angle"])] if row["energized"] else [math.nan] * 6 for row in buses],
        "lines": [ends(n, n) for n in numbers["lines"].values()],
        "transformers": [ends(n, n) for n, _ in numbers["transformers"].values()],
        "threeWindingTransformers": [ends(hv, lv) for hv, _, lv in numbers["threeWindingTransformers"].values()],
    }


def written(values, digits):
    """Rows of numbers with this many digits. Nothing where there is no voltage."""
    return [[float(f"{value:.{digits}g}") if math.isfinite(value) else None for value in row] for row in np.asarray(values).tolist()]


def solve(name, net, is_plain, digits=(10, 8)):
    """A grid with what both programs find, or only power-grid-model. pandapower is less precise, so it gets fewer digits."""
    grid = as_json(name, net)
    if not is_plain:
        grid = with_shares(grid)
    expected = {"power-grid-model": {key: written(values, digits[0]) for key, values in from_power_grid_model(grid).items()}}
    if is_plain:
        expected["pandapower"] = {key: written(values, digits[1]) for key, values in from_pandapower(net).items()}
    return compact({key: value for key, value in grid.items() if value != []}) | {"expected": expected}


def solve_one(seed):
    net = build(seed)
    if not (net.asymmetric_load.in_service.any() or net.asymmetric_sgen.in_service.any()):
        return "nothing on a single phase"
    try:
        return solve(f"random {seed}", net, seed % 2 == 0)
    except IterationDiverge:
        return "no precise solution in power-grid-model"
    except ValueError:  # pandapower raises it if nothing with supply has a load.
        return "no load for pandapower"


def save_more(name):
    net = MORE_GRIDS[name]()
    (MORE / f"{name}.json").write_text(text(solve(name, net, True, digits=(16, 16))) + "\n")
    return f"{name:40} {len(net.bus):5} buses, {len(net.asymmetric_load):4} loads on a single phase"


def milliseconds(work):
    times = []
    for _ in range(10):
        start = time.perf_counter()
        work()
        times.append(1000 * (time.perf_counter() - start))
    return statistics.median(times)


def measure():
    """The time for one calculation in both programs, without building the grid."""
    times = {}
    for name, build in MORE_GRIDS.items():
        net = build()
        grid = as_json(name, net)
        model = equipment_of(grid, "pi")[0].model(grid["frequencyHz"])
        times[name] = {"pandapower": milliseconds(lambda: runpp_3ph(net)),
                       "power-grid-model": milliseconds(lambda: model.calculate_power_flow(symmetric=False))}
        print(f"{name:40} {len(net.bus):5} buses", {program: round(ms, 2) for program, ms in times[name].items()}, flush=True)
    (MORE / TIMES).write_text(json.dumps(times))


def main(what):
    if what == ["times"]:
        return measure()
    if what == ["more"]:
        MORE.mkdir(parents=True, exist_ok=True)
        with ProcessPoolExecutor(8) as pool:
            for line in pool.map(save_more, MORE_GRIDS):
                print(line, flush=True)
        return None
    with ProcessPoolExecutor(8) as pool:
        known = [pool.submit(solve, name, build(), True) for name, build in (("village", village), ("ieee", ieee))]
        found = list(pool.map(solve_one, range(COUNT + 20), chunksize=5))
        (OUT.parent / "single-phase.json").write_text("[\n" + ",\n".join(text(item.result()) for item in known) + "\n]\n")
    grids = [grid for grid in found if isinstance(grid, dict)][:COUNT]
    tried = found[:found.index(grids[-1]) + 1]
    (OUT.parent / "random-single-phase.json").write_text("[\n" + ",\n".join(map(text, grids)) + "\n]\n")
    left_out = {reason: tried.count(reason) for reason in tried if isinstance(reason, str)}
    both = sum("pandapower" in grid["expected"] for grid in grids)
    print(f"{len(grids)} of {len(tried)} random grids, {both} of them from both programs, left out: {left_out}")


if __name__ == "__main__":
    main(sys.argv[1:])
