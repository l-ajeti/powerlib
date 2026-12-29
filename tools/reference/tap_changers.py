"""Lets the tap changers in random grids move by themselves, and saves where they stop in pandapower.

Left out are grids that pandapower cannot solve at some position on the way, those with a tap changer that goes back and
forth forever, and what random_grids.py leaves out. In three places, powerlib differs on purpose:
- pandapower moves the taps of a transformer that is open at one end, although that changes nothing.
- It also does so if the voltage is fixed by an external grid at another bus, which a closed switch joins.
- With three windings, and the taps at one of the two lower voltages, it goes the wrong way to hold the other one.
"""
import json
import math
import random
from concurrent.futures import ProcessPoolExecutor

import pandapower as pp
from pandapower.control import DiscreteTapControl, run_control
from pandapower.control.run_control import ControllerNotConverged

import random_grids
from generate import OUT, solve, text

COUNT = 200
TABLES = {"trafo": ("transformers", "t", ["hv", "lv"]), "trafo3w": ("threeWindingTransformers", "t3", ["hv", "mv", "lv"])}


class DifferentOnPurpose(Exception):
    pass


def add_tap_changers(net, pick):
    """Gives most transformers new steps and a voltage to hold. Returns the same for powerlib."""
    added = {}
    for table, (ours, _, sides) in TABLES.items():
        for index in net[table].index:
            if pick.random() < 0.2:
                continue
            tap_side = net[table].at[index, "tap_side"]
            usual = [side for side in sides if side != "hv" and tap_side in ("hv", side)]
            side = "hv" if pick.random() < 0.1 else pick.choice(usual)
            most = pick.choice([4, 9, 9, 13])
            percent = pick.choice([0.625, 1.25, 1.25, 1.5, 2.5, -1.25])
            tap = {"tap_pos": pick.randint(-most, most), "tap_min": -most, "tap_max": most, "tap_step_percent": percent,
                   "tap_step_degree": pick.choice([0, 0, 0, 0, 30, 60, 180])}
            for column, value in tap.items():
                net[table].at[index, column] = value
            middle, half = pick.uniform(0.97, 1.05), abs(percent) / 100 * pick.uniform(0.6, 1.5)
            low, high = round(middle - half, 4), round(middle + half, 4)
            DiscreteTapControl(net, index, low, high, side=side, element=table)
            added.setdefault(ours, []).append({
                "id": int(index), "tapPos": tap["tap_pos"], "tapMin": -most, "tapMax": most, "tapStepPercent": percent,
                "tapStepDegree": tap["tap_step_degree"], "controlSide": side, "vmLowerPu": low, "vmUpperPu": high})
    return added


def can_change_voltage(net, controller):
    """Whether power gets through the transformer, and the voltage is not fixed by an external grid."""
    node = net._pd2ppc_lookups["bus"]
    _, kind, sides = TABLES[controller.element]
    item = net[controller.element].loc[controller.element_index]
    opened = net.switch[(net.switch.et == kind) & (net.switch.element == item.name) & ~net.switch.closed].bus
    buses = {side: item[f"{side}_bus"] for side in sides}
    connected = [side for side, bus in buses.items() if bus not in set(opened) and net.res_bus.vm_pu.notna()[bus]]
    fixed = set(node[net.ext_grid.bus[net.ext_grid.in_service]])
    return len(connected) > 1 and {item.tap_side, controller.side} <= set(connected) and node[buses[controller.side]] not in fixed


def solve_one(job):
    grid, attempt = job
    net, settings = random_grids.build(int(grid.removeprefix("random ")))
    added = add_tap_changers(net, random.Random(f"taps {attempt} {grid}"))

    def run(net, **_):
        solve(net, **settings, tolerance_mva=1e-10)
        if random_grids.differs_on_purpose(net, settings["reactive_limits"]):
            raise DifferentOnPurpose

    try:
        run(net)
        for number, controller in net.controller.object.items():
            net.controller.at[number, "in_service"] = can_change_voltage(net, controller)
        run_control(net, run=run, max_iter=100)
    except (pp.LoadflowNotConverged, IndexError):
        return "without a solution"
    except DifferentOnPurpose:
        return "different on purpose"
    except ControllerNotConverged:
        return "back and forth"
    voltages = [None if math.isnan(vm) else vm for vm in net.res_bus.vm_pu.reindex(net.bus.index)]
    taps = {ours: [int(tap) for tap in net[table].tap_pos] for table, (ours, _, _) in TABLES.items()}
    return {"grid": grid, "data": added, "expected": {**taps, "vmPu": random_grids.compact(voltages)}}


def main():
    grids = [grid["name"] for grid in json.loads((OUT.parent / "random.json").read_text())]
    # Some grids get other tap changers a second time, in place of those that are left out.
    jobs = [(grid, attempt) for attempt in (1, 2) for grid in grids]
    with ProcessPoolExecutor(8) as pool:
        found = list(pool.map(solve_one, jobs, chunksize=5))
    cases = [case for case in found if isinstance(case, dict)][:COUNT]
    tried = found[:found.index(cases[-1]) + 1]
    (OUT.parent / "tap-changers.json").write_text("[\n" + ",\n".join(map(text, cases)) + "\n]\n")
    left_out = {reason: tried.count(reason) for reason in tried if isinstance(reason, str)}
    print(f"{len(cases)} of {len(tried)} random grids with tap changers, left out: {left_out}")


if __name__ == "__main__":
    main()
