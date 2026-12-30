"""Adds equipment to the random grids that random_grids.py leaves out, and saves pandapower's results.

random-loads.json: loads whose power depends on the voltage. pandapower applies the average of all loads at a bus to
    everything with a fixed power there, also to a generator at a reactive limit. So they are alone at their bus here, and
    independent.py covers the others.
random-voltage-control.json: SVCs and STATCOMs that hold the voltage at their bus, or stay as they are.
random-wind-turbines.json: short circuits with asynchronous generators, some with an inverter for a part of their power.
    pandapower forgets everything else that feeds a fault at the bus of such a generator, so they are alone there too.

Left out are grids that pandapower cannot solve, and what random_grids.py leaves out. In three places, powerlib differs on
purpose:
- An SVC stops at the limits of its firing angle, if generators do. pandapower ignores them.
- A STATCOM that holds the voltage has no losses. Here it has none in pandapower either.
- The peak at the bus of a doubly fed generator is not compared. pandapower takes the factor of that generator for the
  whole current there, wherever it comes from.
"""
import json
import math
import random
from concurrent.futures import ProcessPoolExecutor

import pandapower as pp

import random_grids
import short_circuits as sc
from generate import OUT, clean, rows, solve, text

SHARES = [f"const_{kind}_{power}_percent" for power in "pq" for kind in "zi"]
# What powerlib calls them has two capital letters in a row, such as constZPPercent.
OUR_SHARES = [f"const{kind}{power}Percent" for power in "PQ" for kind in "ZI"]
HOLDING = {
    "svc": ["bus", "x_l_ohm", "x_cvar_ohm", "set_vm_pu", "thyristor_firing_angle_degree", "controllable"],
    "ssc": ["bus", "r_ohm", "x_ohm", "set_vm_pu", "vm_internal_pu", "controllable"],
}
WIND = ["bus", "p_mw", "sn_mva", "generator_type", "lrc_pu", "max_ik_ka", "kappa", "rx"]


class DifferentOnPurpose(Exception):
    pass


class NothingToAdd(Exception):
    pass


def places(net, *tables):
    """Buses in service that nothing in these tables is at, and that no switch joins with another one."""
    taken = {bus for table in tables for bus in net[table].bus}
    at_switch = net.switch[net.switch.et == "b"]
    taken |= set(at_switch.bus) | set(at_switch.element)
    return [bus for bus in net.bus.index if net.bus.in_service[bus] and bus not in taken]


def voltages(net, settings):
    solve(net, **settings, tolerance_mva=1e-10)
    if random_grids.differs_on_purpose(net, settings["reactive_limits"]):
        raise DifferentOnPurpose
    found = net.res_bus.reindex(net.bus.index)
    return {ours: [clean(value) for value in found[column]] for ours, column in (("vmPu", "vm_pu"), ("vaDegree", "va_degree"))}


def loads(net, settings, pick):
    others = ["sgen", "gen"] if settings["reactive_limits"] else ["sgen"]
    alone = [bus for bus in places(net, *others) if (net.load.bus == bus).sum() == 1]
    net.load[SHARES] = 0.0
    changed = net.load.index[net.load.bus.isin(alone) & net.load.in_service]
    if not len(changed):
        raise NothingToAdd
    for index in changed:
        for power in "pq":
            first, second = sorted(round(pick.uniform(0, 100), 2) for _ in range(2))
            impedance, current = pick.choice([(100, 0), (0, 100), (first, second - first), (first, second - first)])
            net.load.loc[index, [f"const_z_{power}_percent", f"const_i_{power}_percent"]] = [impedance, current]
    data = [{"id": int(index), **dict(zip(OUR_SHARES, net.load.loc[index, SHARES].tolist()))} for index in changed]
    found = voltages(net, settings)
    return {"data": {"loads": data}, "expected": {**found, "loads": rows(net.res_load.loc[changed], ["p_mw", "q_mvar"])}}


def voltage_control(net, settings, pick):
    free = [bus for bus in places(net, "ext_grid", "gen") if net.bus.vn_kv[bus] >= 10]
    held = pick.choice([0.99, 1.0, 1.02])
    for bus in pick.sample(free, min(len(free), pick.choice([1, 1, 2]))):
        ohm = round(net.bus.vn_kv[bus] ** 2 / pick.uniform(15, 30), 3)  # per unit of its size
        holds = pick.random() < 0.7
        if pick.random() < 0.5:
            angle = 130 if holds else round(pick.uniform(95, 175), 1)
            pp.create_svc(net, bus, x_l_ohm=ohm / 2, x_cvar_ohm=-ohm, set_vm_pu=held, thyristor_firing_angle_degree=angle,
                          controllable=holds)
        else:
            pp.create_ssc(net, bus, r_ohm=0 if holds else 0.002 * ohm, x_ohm=0.1 * ohm, set_vm_pu=held,
                          vm_internal_pu=round(pick.uniform(0.97, 1.05), 3), controllable=holds)
    found = voltages(net, settings)
    angles = net.res_svc.thyristor_firing_angle_degree[net.svc.controllable & net.res_svc.vm_pu.notna()]
    if settings["reactive_limits"] and not angles.between(90, 180).all():
        raise DifferentOnPurpose
    data = {table: net[table][columns].to_dict("records") for table, columns in HOLDING.items() if len(net[table])}
    power = {table: [clean(0 - value) for value in net[f"res_{table}"].q_mvar] for table in data}
    return {"data": data, "expected": {**found, "qMvar": power}}


def wind_turbines(net, settings, pick, name):
    # The same data as in random-short-circuits.json, and motors at the same buses.
    sc.add_data(net, random.Random(name))
    first = len(net.sgen)
    free = [bus for bus in places(net, "ext_grid", "gen", "motor", "sgen") if net.bus.vn_kv[bus] <= 20]
    for bus in pick.sample(free, min(len(free), 4)):
        kv = net.bus.vn_kv[bus]
        size = round((0.2 if kv < 1 else 3) * pick.uniform(0.5, 1.5), 3)
        kind = pick.choice(["async", "async_doubly_fed"])
        data = {"lrc_pu": round(pick.uniform(4, 8), 2)} if kind == "async" else {
            "max_ik_ka": round(size / kv / math.sqrt(3) * pick.uniform(4, 9), 4), "kappa": round(pick.uniform(1.4, 1.8), 2)}
        pp.create_sgen(net, bus, p_mw=round(size * pick.uniform(0, 1), 3), sn_mva=size, k=0, generator_type=kind,
                       current_source=False, rx=pick.choice([0.1, 0.42, round(pick.uniform(0.05, 0.6), 3)]), **data)
    turbines = net.sgen[net.sgen.index >= first]
    if not len(turbines):
        raise NothingToAdd
    run = sc.RUNS[pick.randrange(2)]  # the lowest current does without them
    sc.sc.calc_sc(net, ip=True, ith=True, kappa_method="C", **run)
    found = {column: sc.rounded(net.res_bus_sc[column].reindex(net.bus.index)) for column in sc.RESULTS}
    for bus in turbines.bus[turbines.generator_type == "async_doubly_fed"]:
        for column in ("ip_ka", "ith_ka"):
            found[column][net.bus.index.get_loc(bus)] = None
    return {"data": {"staticGenerators": rows(turbines, WIND)}, "runs": [{**run, **found}]}


def solve_one(job):
    kind, name = job
    net, settings = random_grids.build(int(name.removeprefix("random ")))
    pick = random.Random(f"{kind} {name}")
    try:
        if kind == "random-wind-turbines":
            return {"grid": name, **wind_turbines(net, settings, pick, name)}
        case = {"random-loads": loads, "random-voltage-control": voltage_control}[kind](net, settings, pick)
        return {"grid": name, **random_grids.compact(case)}
    except (pp.LoadflowNotConverged, IndexError):
        return "without a solution"
    except DifferentOnPurpose:
        return "different on purpose"
    except NothingToAdd:
        return "no bus for the new equipment"


def main():
    names = [grid["name"] for grid in json.loads((OUT.parent / "random.json").read_text())]
    with ProcessPoolExecutor(8) as pool:
        for kind in ("random-loads", "random-voltage-control", "random-wind-turbines"):
            found = list(pool.map(solve_one, [(kind, name) for name in names], chunksize=5))
            cases = [case for case in found if isinstance(case, dict)]
            (OUT.parent / f"{kind}.json").write_text("[\n" + ",\n".join(map(text, cases)) + "\n]\n")
            left_out = {reason: found.count(reason) for reason in found if isinstance(reason, str)}
            print(f"{kind}: {len(cases)} of {len(names)} grids, left out: {left_out}")


if __name__ == "__main__":
    main()
