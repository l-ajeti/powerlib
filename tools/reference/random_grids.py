"""Solves random grids with every kind of equipment, to find mistakes that nobody thought to look for.

Left out are grids that pandapower cannot solve, and those where powerlib differs on purpose:
- a generator joined to an external grid, or one that pandapower keeps at a reactive limit although it could hold its
  voltage again
- three windings whose high-voltage bus is out of service. pandapower drops their iron losses then, although the other two
  windings still have voltage, and keeps them if a switch opens that winding.
"""
import math
import random
from concurrent.futures import ProcessPoolExecutor

import pandapower as pp

from generate import OUT, reference, text
from small_grids import CABLE, DISTRIBUTION, OVERHEAD, SUBSTATION, three_windings, transformer

COUNT = 200
# Per voltage in kV: number of buses, length of a line in km, usual power in MW.
LEVELS = {110: ((2, 5), (5, 40), 25), 20: ((2, 6), (0.5, 6), 2), 10: ((0, 3), (0.3, 3), 1), 0.4: ((0, 4), (0.05, 0.4), 0.06)}
# What the tests take for granted if a value is missing.
DEFAULTS = {"inService": True, "closed": True, "parallel": 1, "df": 1, "scaling": 1, "gUsPerKm": 0, "step": 1,
            "tapAtStarPoint": False}
FROM_THE_REST = {"plMw", "qlMvar", "iFromKa", "iToKa", "iHvKa", "iMvKa", "iLvKa"}


def build(seed):
    pick = random.Random(seed)

    def chance(share):
        return pick.random() < share

    def between(low, high):
        return round(pick.uniform(low, high), 3)

    net = pp.create_empty_network(f_hz=pick.choice([50, 60]), sn_mva=pick.choice([1, 10, 100]))
    buses = {kv: [pp.create_bus(net, kv) for _ in range(pick.randint(*count))] for kv, (count, _, _) in LEVELS.items()}
    held = {kv: between(0.98, 1.04) for kv in LEVELS}

    def switches(element, kind, *ends):
        for bus in ends:
            if chance(0.4):
                pp.create_switch(net, bus, element, kind, closed=not chance(0.2))

    def line(first, second, kv):
        data = OVERHEAD if kv == 110 else CABLE
        element = pp.create_line_from_parameters(
            net, first, second, length_km=between(*LEVELS[kv][1]), parallel=pick.choice([1, 1, 1, 2]),
            df=pick.choice([1, 0.9]), g_us_per_km=pick.choice([0, 0, 3]), in_service=not chance(0.07), **data)
        switches(element, "l", first, second)

    for kv, group in buses.items():
        for i in range(1, len(group)):
            line(pick.choice(group[:i]), group[i], kv)
        for _ in range(pick.randint(0, 2) if len(group) > 2 else 0):
            line(*pick.sample(group, 2), kv)
        # Busbars in two halves, which a switch may join.
        for bus in list(group):
            if chance(0.25):
                other_half = pp.create_bus(net, kv, in_service=not chance(0.1))
                pp.create_switch(net, bus, other_half, "b", closed=not chance(0.25))
                if chance(0.5):
                    line(pick.choice(group), other_half, kv)
                group.append(other_half)

    for hv, lv, data in [(110, 20, SUBSTATION), (20, 0.4, DISTRIBUTION)]:
        for _ in range(pick.randint(1, 3) if buses[lv] else 0):
            ends = pick.choice(buses[hv]), pick.choice(buses[lv])
            transformer(net, *ends, data, shift_degree=150, tap_side=pick.choice(["hv", "lv"]), tap_neutral=0,
                        tap_pos=pick.randint(-3, 3), tap_step_percent=1.25, tap_changer_type="Ratio",
                        parallel=pick.choice([1, 1, 2]), in_service=not chance(0.07))
            switches(net.trafo.index[-1], "t", *ends)
    shift_lv = pick.choice([0, 30, 330])
    for _ in range(pick.randint(1, 2) if buses[10] else 0):
        ends = [pick.choice(buses[kv]) for kv in (110, 20, 10)]
        tap = pick.choice(["hv", "mv", "lv"]), pick.randint(-2, 4), 1.25, pick.choice([0, 0, 0, 90]), "Ratio"
        three_windings(net, *ends, tap, shift_mv_degree=150, shift_lv_degree=shift_lv, tap_at_star_point=chance(0.3),
                       vkr_mv_percent=pick.choice([0.13, 0.3]), in_service=not chance(0.07))
        switches(net.trafo3w.index[-1], "t3", *ends)

    pp.create_ext_grid(net, buses[110][0], vm_pu=held[110], va_degree=pick.choice([0, 0, 15]))
    if chance(0.25):
        pp.create_ext_grid(net, pick.choice(buses[110]), vm_pu=held[110], va_degree=net.ext_grid.va_degree[0],
                           in_service=not chance(0.3))
    for kv, group in buses.items():
        size = LEVELS[kv][2]
        for bus in group:
            on = dict(in_service=not chance(0.1))
            if chance(0.7):
                pp.create_load(net, bus, p_mw=between(0.1, 1) * size, q_mvar=between(-0.1, 0.5) * size,
                               scaling=pick.choice([1, 1, 0.6]), **on)
            if chance(0.2):
                pp.create_sgen(net, bus, p_mw=between(0.1, 1) * size, q_mvar=between(-0.2, 0.2) * size, **on)
            if chance(0.15):
                pp.create_shunt(net, bus, p_mw=between(0, 0.02) * size, q_mvar=between(-0.3, 0.3) * size,
                                step=pick.choice([1, 2]), **on)
            for _ in range(0 if bus in set(net.ext_grid.bus) else pick.choice([0, 0, 0, 0, 1, 2])):
                low, high = sorted(between(-0.6, 0.8) * size for _ in range(2))
                pp.create_gen(net, bus, p_mw=between(0.1, 1) * size, vm_pu=held[kv], scaling=pick.choice([1, 0.8]),
                              min_q_mvar=math.nan if chance(0.15) else low, max_q_mvar=high, **on)
    for bus in net.bus.index[1:]:
        if chance(0.04):
            net.bus.at[bus, "in_service"] = False
    return net, {"transformer_model": pick.choice(["t", "pi"]), "reactive_limits": chance(0.5)}


def differs_on_purpose(net, reactive_limits):
    node = net._pd2ppc_lookups["bus"]
    supplied = net.res_bus.vm_pu.notna()
    opened = net.switch[(net.switch.et == "t3") & ~net.switch.closed]
    for index, item in net.trafo3w[net.trafo3w.in_service].iterrows():
        is_open = ((opened.element == index) & (opened.bus == item.hv_bus)).any()
        if not is_open and not net.bus.in_service[item.hv_bus] and (supplied[item.mv_bus] or supplied[item.lv_bus]):
            return True
    generators = net.gen[net.gen.in_service & supplied[net.gen.bus].values]
    grids = net.ext_grid[net.ext_grid.in_service]
    if set(node[generators.bus]) & set(node[grids.bus]):
        return True
    if not reactive_limits:
        return False
    found = net.res_gen.loc[generators.index]
    off = found.vm_pu - generators.vm_pu
    low, high = generators.min_q_mvar.fillna(-math.inf), generators.max_q_mvar.fillna(math.inf)
    could_rise, could_fall = found.q_mvar < high - 1e-6, found.q_mvar > low + 1e-6
    return bool(((off < -1e-7) & could_rise | (off > 1e-7) & could_fall).any())


def compact(value):
    """Leaves out what the tests know anyway, and rounds to ten digits."""
    if isinstance(value, dict):
        return {key: compact(item) for key, item in value.items()
                if key not in FROM_THE_REST and not (key in DEFAULTS and item == DEFAULTS[key])}
    if isinstance(value, list):
        return [compact(item) for item in value]
    return float(f"{value:.10g}") if isinstance(value, float) else value


def solve_one(seed):
    net, settings = build(seed)
    try:
        grid = reference(f"random {seed}", net, tolerance_mva=1e-10, **settings)
    except (pp.LoadflowNotConverged, IndexError):  # pandapower raises an IndexError for a few very small grids.
        return "without a solution"
    if net.res_bus.vm_pu.count() < 4:
        return "hardly any supply"
    return "different on purpose" if differs_on_purpose(net, settings["reactive_limits"]) else compact(grid)


def main():
    with ProcessPoolExecutor(8) as pool:
        found = list(pool.map(solve_one, range(2 * COUNT), chunksize=5))
    grids = [grid for grid in found if isinstance(grid, dict)][:COUNT]
    tried = found[:found.index(grids[-1]) + 1]
    (OUT.parent / "random.json").write_text("[\n" + ",\n".join(map(text, grids)) + "\n]\n")
    left_out = {reason: tried.count(reason) for reason in tried if isinstance(reason, str)}
    print(f"{len(grids)} of {len(tried)} random grids, left out: {left_out}")


if __name__ == "__main__":
    main()
