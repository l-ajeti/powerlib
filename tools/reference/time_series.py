"""Calculates a few grids over time and saves what sums up the results: 1,500 quarter hours with pandapower, one after the
other, and a full year with power-grid-model at once.

Every load and generator follows made-up values between a lowest one and 1, which value_at says. The tests have the same
formula. The limits for counting hours lie in the middle between two results, so that rounding changes no hours.
"""
import json
import math
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from pandapower.control import DiscreteTapControl, run_control
from power_grid_model import ComponentType as Kind, DatasetType, initialize_array

import random_grids
from generate import KNOWN_GRIDS, OUT, is_stand_in, solve
from independent import equipment_of
from more_equipment import OUR_SHARES, SHARES
from small_grids import three_winding_supply

STEPS = 1500
YEAR = 35_040
HOURS = 0.25
BRANCHES = {"line": "lines", "trafo": "transformers", "trafo3w": "threeWindingTransformers"}


def value_at(step, column, lowest):
    day = np.sin(2 * math.pi * (step / 96 + column / 7))
    quick = np.sin(1 + column + step * (1.7 + column / 10))
    return lowest + (1 - lowest) * (0.5 + 0.35 * day + 0.15 * quick)


def column_of(table, number):
    """Loads follow the first five columns, and generators the last two."""
    return number % 5 if table in ("load", "loads") else 5 + number % 2


def with_shares(count):
    """Loads that draw more or less when the voltage changes."""
    kinds = [[100, 0, 100, 0], [0, 100, 0, 0], [30, 20, 40, 10]]
    return {"loads": [{"id": n, **dict(zip(OUR_SHARES, kinds[n % 3]))} for n in range(count)]}


def heaters(net):
    """pandapower only has the average of all loads at one bus, so each one is alone."""
    assert net.load.bus.is_unique
    changes = with_shares(len(net.load))
    for index, item in zip(net.load.index, changes["loads"]):
        net.load.loc[index, SHARES] = [item[field] for field in OUR_SHARES]
    return changes


def taps(net):
    """Taps that keep the voltage in a band."""
    band = {"vmLowerPu": 1.0, "vmUpperPu": 1.015}
    steps = {"tapSide": "hv", "tapNeutral": 0, "tapMin": -9, "tapMax": 9, "tapStepPercent": 1, "tapPos": 0}
    net.trafo = net.trafo.assign(tap_changer_type="Ratio", tap_step_degree=0.0,
                                 **{f"tap_{field[3:].lower().replace('step', 'step_')}": value for field, value in steps.items()})
    for index in net.trafo.index:
        DiscreteTapControl(net, index, *band.values(), side="lv")
    return {"transformers": [{"id": n, "controlSide": "lv", **steps, **band} for n in range(len(net.trafo))]}


# What to change in a grid, the lowest value that its loads and generators follow, and whether generators have limits.
CASES = {
    "example_simple": (None, 0, False),
    "small_three_windings_supply": (None, 0, False),
    "cigre_mv": (None, 0, False),
    "cigre_mv with taps": (taps, 0, False),
    "cigre_lv": (None, 0, False),
    "cigre_lv with heaters": (heaters, 0, False),
    "mv_oberrhein": (None, 0, False),
    "case_ieee30 with limits": (None, 0.5, True),
    "case39 with limits": (None, 0.8, True),
    "case57 with limits": (None, 0.8, True),
}


# power-grid-model has no tap changers, and leaves generators at limits that no longer apply.
YEARS = ["cigre_mv", "cigre_lv with heaters", "mv_oberrhein"]


def limit_between(values, share, otherwise):
    """A limit that about this share of the values is below, in the middle of a gap between two of them.

    The highest or lowest voltage of a grid is often one that a supply or generator holds, so it has no gaps.
    """
    ordered = np.sort(values)
    first = int((share - 0.02) * len(ordered))
    place = first + np.diff(ordered)[first : first + 60].argmax()
    limit = round(float(ordered[place] + ordered[place + 1]) / 2, 8)
    return limit if np.abs(ordered - limit).min() > 1e-7 else otherwise


def steps_of_peaks(loading, vm, power):
    """When the highest loading, the lowest and highest voltage, and the highest power came up. None if that is not clear."""
    def step_of(values):
        ordered = np.sort(values)
        return int(values.argmax()) if ordered[-1] - ordered[-2] > 1e-7 else None

    return [step_of(loading), step_of(-np.nanmin(vm, axis=1)), step_of(np.nanmax(vm, axis=1)), *map(step_of, power.T)]


def calculate(name):
    change, lowest, reactive_limits = CASES[name]
    grid = name.split(" with ")[0]
    net = three_winding_supply() if grid.startswith("small") else KNOWN_GRIDS[grid]()
    changes = change(net) if change else {}
    scaling = {table: net[table].scaling.to_numpy(float) for table in ("load", "sgen", "gen")}
    columns = {table: [column_of(table, n) for n in range(len(net[table]))] for table in scaling}
    branches = [table for table in BRANCHES if len(net[table])]

    def run(net, **_):
        solve(net, reactive_limits=reactive_limits, tolerance_mva=1e-9)
        assert not random_grids.differs_on_purpose(net, reactive_limits)

    seen = {key: [] for key in ("vm", "taps", *branches, *(f"losses {table}" for table in branches), "power")}
    for step in range(STEPS):
        for table, usual in scaling.items():
            net[table]["scaling"] = usual * [value_at(step, column, lowest) for column in columns[table]]
        run_control(net, run=run, max_iter=100) if len(net.controller) and "taps" in name else run(net)
        seen["vm"].append(net.res_bus.vm_pu.to_numpy())
        seen["taps"].append(net.trafo.tap_pos.to_numpy(float))
        for table in branches:
            seen[table].append(net[f"res_{table}"].loading_percent.to_numpy())
            seen[f"losses {table}"].append(net[f"res_{table}"].pl_mw.to_numpy())
        grids = net.res_ext_grid.p_mw
        seen["power"].append([
            net.res_load.p_mw.sum(), 0, net.res_sgen.p_mw.sum(), net.res_gen.p_mw.sum(), grids[grids > 0].sum(),
            -grids[grids < 0].sum(), net.res_shunt.p_mw.sum(), sum(net[f"res_{table}"].pl_mw.sum() for table in branches)])
    seen = {key: np.array(rows) for key, rows in seen.items()}

    is_known = np.concatenate([has_limit(net, table) for table in branches])
    highest = np.concatenate([seen[table] for table in branches], axis=1)[:, is_known].max(axis=1, initial=0)
    lowest_vm, highest_vm = np.nanmin(seen["vm"], axis=1), np.nanmax(seen["vm"], axis=1)
    limits = {"loadingPercent": limit_between(highest, 0.8, 100), "vmLowerPu": limit_between(lowest_vm, 0.1, 0.9),
              "vmUpperPu": limit_between(highest_vm, 0.9, 1.1)}

    def of_branch(table):
        loading, losses = seen[table], seen[f"losses {table}"]
        over = (loading > limits["loadingPercent"]).sum(axis=0) * HOURS
        return [list(row) for row in zip(loading.max(axis=0), over, losses.sum(axis=0) * HOURS)]

    moves = [[[step, int(positions[step])] for step in range(STEPS) if step == 0 or positions[step] != positions[step - 1]]
             for positions in seen["taps"].T] if "taps" in name else []
    hours = [(highest > limits["loadingPercent"]).sum(), (lowest_vm < limits["vmLowerPu"]).sum(),
             (highest_vm > limits["vmUpperPu"]).sum()]
    expected = {
        "buses": of_buses(seen["vm"], limits, seen["vm"].mean(axis=0)),
        **{BRANCHES[table]: of_branch(table) for table in branches},
        "hours": [float(count * HOURS) for count in hours],
        "energy": list(seen["power"].sum(axis=0) * HOURS),
        "highestPower": list(seen["power"].max(axis=0)),
        "peaks": steps_of_peaks(highest, seen["vm"], seen["power"]),
        "taps": moves,
    }
    print(f"{name:28} {limits} hours {expected['hours']} taps moved {sum(map(len, moves)) - len(moves)} times", flush=True)
    settings = {"transformerModel": "t", "enforceReactiveLimits": reactive_limits}
    return {"name": name, "grid": grid, "steps": STEPS, "lowest": lowest, "changes": changes, "settings": settings, "limits": limits,
            "expected": random_grids.compact(plain(expected))}


def of_buses(vm, limits, *more):
    """Lowest and highest voltage of each bus, and hours below and above the limits."""
    below, above = vm < limits["vmLowerPu"], vm > limits["vmUpperPu"]
    return [list(row) for row in zip(vm.min(axis=0), vm.max(axis=0), below.sum(axis=0) * HOURS, above.sum(axis=0) * HOURS, *more)]


def calculate_year(name):
    """A year with power-grid-model. It does not say how much of a transformer's rating is in use in the same way."""
    grid = json.loads((OUT / f"{name.split(' with ')[0]}.json").read_text())
    changes = with_shares(len(grid["loads"])) if "heaters" in name else {}
    for item, fields in zip(grid["loads"], changes.get("loads", [])):
        item.update({field: value for field, value in fields.items() if field != "id"})
    equipment, numbers = equipment_of(grid, "t")
    steps, update = np.arange(YEAR), {}
    for kind, table in ((Kind.sym_load, "loads"), (Kind.sym_gen, "staticGenerators")):
        rows = {row["id"]: row for row in equipment.rows.get(kind, [])}
        parts = [(rows[number], column_of(table, n)) for n, item in enumerate(numbers[table].values()) for number in item]
        if not parts:
            continue
        update[kind] = initialize_array(DatasetType.update, kind, (YEAR, len(parts)))
        update[kind]["id"] = [row["id"] for row, _ in parts]
        for field in ("p_specified", "q_specified"):
            update[kind][field] = np.stack([row[field] * value_at(steps, column, 0) for row, column in parts], axis=1)
    found = equipment.model(grid["frequencyHz"]).calculate_power_flow(
        update_data=update, error_tolerance=1e-10, max_iterations=50)

    def of(kind, field, wanted):
        order = {row["id"]: i for i, row in enumerate(equipment.rows.get(kind, []))}
        return found[kind][field][:, [order[number] for number in wanted]] if wanted else np.zeros((YEAR, 0))

    vm = of(Kind.node, "u_pu", list(numbers["buses"].values()))
    lines = list(numbers["lines"].values())
    loading = of(Kind.line, "loading", lines) * 100
    losses = (of(Kind.line, "p_from", lines) + of(Kind.line, "p_to", lines)) / 1e6
    limits = {"loadingPercent": limit_between(loading.max(axis=1), 0.8, 100),
              "vmLowerPu": limit_between(vm.min(axis=1), 0.1, 0.9), "vmUpperPu": limit_between(vm.max(axis=1), 0.9, 1.1)}
    grids, loads, feed_in = (found[kind]["p"] / 1e6 if kind in found else np.zeros((YEAR, 1))
                             for kind in (Kind.source, Kind.sym_load, Kind.sym_gen))
    assert not grid["shunts"] and not grid["generators"]
    nothing = np.zeros(YEAR)
    drawn, fed_in = loads.sum(axis=1), feed_in.sum(axis=1)
    supplied, taken = np.maximum(grids, 0).sum(axis=1), np.maximum(-grids, 0).sum(axis=1)
    power = np.stack([drawn, nothing, fed_in, nothing, supplied, taken, nothing, supplied - taken + fed_in - drawn], axis=1)
    expected = {
        "buses": of_buses(vm, limits),
        "lines": [list(row) for row in zip(loading.max(axis=0), (loading > limits["loadingPercent"]).sum(axis=0) * HOURS,
                                           losses.sum(axis=0) * HOURS)],
        "energy": list(power.sum(axis=0) * HOURS),
        "highestPower": list(power.max(axis=0)),
        "peaks": steps_of_peaks(loading.max(axis=1), vm, power),
    }
    print(f"{name:28} {limits} a year", flush=True)
    return {"name": f"{name}, a year in power-grid-model", "grid": grid["name"], "steps": YEAR, "lowest": 0, "changes": changes,
            "settings": {"transformerModel": "t", "enforceReactiveLimits": False}, "limits": limits,
            "expected": random_grids.compact(plain(expected))}


def has_limit(net, table):
    """Which lines or transformers have a rating that is not only a placeholder."""
    if table == "line":
        kv = net.bus.vn_kv[net.line.from_bus].to_numpy()
        return (net.line.max_i_ka < 90_000).to_numpy() & ~is_stand_in(math.sqrt(3) * kv * net.line.max_i_ka.to_numpy())
    ratings = ["sn_mva"] if table == "trafo" else ["sn_hv_mva", "sn_mv_mva", "sn_lv_mva"]
    return ~np.any([is_stand_in(net[table][rating].to_numpy()) for rating in ratings], axis=0)


def plain(value):
    if isinstance(value, dict):
        return {key: plain(item) for key, item in value.items()}
    if isinstance(value, list):
        return [plain(item) for item in value]
    if value is None or isinstance(value, (int, str)):
        return value
    return float(value) if math.isfinite(value) else None


def main():
    with ProcessPoolExecutor(8) as pool:
        cases = list(pool.map(calculate, CASES))
    cases += map(calculate_year, YEARS)
    for case in cases:
        case["expected"] = {key: case["expected"][key] for key in case["expected"] if case["expected"][key]}
    lines = [json.dumps(case, allow_nan=False) for case in cases]
    (OUT.parent / "time-series.json").write_text("[\n" + ",\n".join(lines) + "\n]\n")


if __name__ == "__main__":
    main()
