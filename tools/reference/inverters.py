"""Adds inverters that set their reactive power by themselves to random grids, and saves what pandapower finds.

Left out are grids that pandapower cannot solve, and what random_grids.py leaves out. In one place, powerlib differs on
purpose: an inverter that feeds in nothing is off, while pandapower's still supplies reactive power. So every inverter here
feeds in something.
"""
import json
import math
import random
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pandapower as pp
from pandapower.control import run_control
from pandapower.control.controller.DERController import (
    CosphiPCurve, DERController, QModelCosphiPCurve, QModelQVCurve, QVCurve)
from pandapower.control.run_control import ControllerNotConverged

import random_grids
from generate import OUT, solve, text

# In MW, by the voltage in kV.
SIZES = {110: 25, 20: 3, 10: 1.5, 0.4: 0.08}
SMALL_MVA = 0.0046
# In each round, pandapower goes half of the way to the curve, or less. In weak grids, only small steps come to rest.
DAMPING = (2, 8, 40)


class Precise(DERController):
    """pandapower is content if the reactive power still changes by 0.001%, which is too much to compare it."""

    def is_converged(self, net):
        self._determine_target_powers(net)
        return np.abs(self.target_q_mvar - self.q_mvar).max() < 1e-10


def model(curve, rated_mva):
    """The same curve for pandapower. Both named ones are those of the German rule VDE-AR-N 4105."""
    cos_phi = 0.95 if rated_mva <= SMALL_MVA else 0.9
    if curve == "cosPhi(P)":
        return QModelCosphiPCurve(CosphiPCurve(p_points_pu=(0, 0.5, 1), cosphi_points=(1, 1, -cos_phi)))
    most = math.sin(math.acos(cos_phi))
    points = [[0.93, most], [0.97, 0], [1.03, 0], [1.07, -most]] if curve == "Q(V)" else curve
    return QModelQVCurve(QVCurve(*map(list, zip(*points))))


def own_curve(pick):
    """Points that no rule asks for, partly very steep."""
    middle, flat = pick.uniform(0.98, 1.04), pick.choice([0, 0.005, 0.01, 0.03])
    left, right = pick.uniform(0.01, 0.06), pick.uniform(0.01, 0.06)
    points = [[middle - flat - left, pick.uniform(0.1, 1)], [middle - flat, 0], [middle + flat, 0],
              [middle + flat + right, -pick.uniform(0.1, 1)]]
    return [[round(vm, 4), round(share, 3)] for i, (vm, share) in enumerate(points) if flat or i != 1]


def add_inverters(net, pick, damping):
    """Puts inverters at two of three buses, sometimes two at once. Returns the same for powerlib."""
    added = []
    for bus in net.bus.index:
        for _ in range(pick.choice([0, 0, 1, 1, 1, 2])):
            kv = net.bus.vn_kv[bus]
            p_mw = pick.uniform(0.001, 0.0045) if kv < 1 and pick.random() < 0.25 else pick.uniform(0.1, 1) * SIZES[kv]
            p_mw = round(p_mw, 5)
            rated = pick.choice([None, round(p_mw * pick.uniform(0.95, 2.5), 5)])
            curve = pick.choice(["Q(V)", "Q(V)", "cosPhi(P)", own_curve(pick), own_curve(pick)])
            index = pp.create_sgen(net, bus, p_mw=p_mw, sn_mva=rated or p_mw, in_service=pick.random() > 0.05)
            Precise(net, index, q_model=model(curve, rated or p_mw), damping_coef=damping)
            added.append({"bus": int(bus), "pMw": p_mw, **({"snMva": rated} if rated else {}), "qCurve": curve,
                          **({} if net.sgen.in_service[index] else {"inService": False})})
    return added


def solve_one(grid, damping=DAMPING[0]):
    net, settings = random_grids.build(int(grid.removeprefix("random ")))
    before = len(net.sgen)
    added = add_inverters(net, random.Random(f"inverters {grid}"), damping)

    def run(net, **_):
        solve(net, **settings, tolerance_mva=1e-10)

    try:
        run(net)
        # Without voltage, there is nothing to go by.
        is_on = net.sgen.in_service & net.res_bus.vm_pu.notna()[net.sgen.bus].values
        net.controller["in_service"] = [is_on[item.element_index[0]] for item in net.controller.object]
        run_control(net, run=run, max_iter=100 * damping)
    except (pp.LoadflowNotConverged, ControllerNotConverged, IndexError):
        slower = [other for other in DAMPING if other > damping]
        return solve_one(grid, slower[0]) if slower else "without a solution"
    if random_grids.differs_on_purpose(net, settings["reactive_limits"]):
        return "different on purpose"
    voltages = [None if math.isnan(vm) else vm for vm in net.res_bus.vm_pu.reindex(net.bus.index)]
    supplied = [0 if math.isnan(q) else q for q in net.res_sgen.q_mvar[before:]]
    return {"grid": grid, "data": added, "expected": random_grids.compact({"vmPu": voltages, "qMvar": supplied})}


def main():
    grids = [grid["name"] for grid in json.loads((OUT.parent / "random.json").read_text())]
    with ProcessPoolExecutor(8) as pool:
        found = list(pool.map(solve_one, grids, chunksize=5))
    cases = [case for case in found if isinstance(case, dict)]
    (OUT.parent / "random-inverters.json").write_text("[\n" + ",\n".join(map(text, cases)) + "\n]\n")
    left_out = {reason: found.count(reason) for reason in found if isinstance(reason, str)}
    print(f"{len(cases)} of {len(found)} random grids with inverters, left out: {left_out}")


if __name__ == "__main__":
    main()
