"""Solves the reference grids again with power-grid-model, a separate program with its own equations.

It only knows the pi circuit for transformers. For the T circuit, a transformer becomes two halves with the magnetising
branch between them. Reactive limits are left out, because it can leave a generator at one that no longer applies.

Transformers with three windings are only compared with their pi circuit. It splits the size of their impedances among
the windings, where pandapower and powerlib split resistance and reactance. Both are the same if resistance has the same
share in all three, so the grids it solves have such transformers. Otherwise it is off by about 0.001 MW.

It also solves these grids with loads that depend on the voltage, and with several of them at some buses. Their shares are
random. power-grid-model has each kind on its own, so a load becomes up to three.

single_phase.py uses this too, with data for the neutral and equipment on a single phase.
"""
import copy
import json
import math
import random
import re

from power_grid_model import (
    Branch3Side, BranchSide, ComponentType as Kind, DatasetType, LoadGenType, PowerGridModel, WindingType,
    initialize_array,
)

from generate import OUT, text
from more_equipment import OUR_SHARES

LEFT_OUT = {
    # It shifts phases in steps of 30 degrees only, and has no tap changers at the star point.
    "case1354pegase", "small_transformer_phase_shifters", "small_three_windings_t", "small_three_windings_pi",
    "small_joined_buses",  # It cannot have a generator at the bus of an external grid.
    "case300",  # It finds no solution.
}


class Equipment:
    """Collects equipment as power-grid-model wants it: numbered in one row, and in V, A, W, ohm, farad and siemens."""

    def __init__(self):
        self.rows = {}
        self.count = 0

    def add(self, kind, **values):
        self.rows.setdefault(kind, []).append({"id": self.count, **values})
        self.count += 1
        return self.count - 1

    def model(self, frequency):
        data = {}
        for kind, rows in self.rows.items():
            data[kind] = initialize_array(DatasetType.input, kind, len(rows))
            for field in rows[0]:
                data[kind][field] = [row[field] for row in rows]
        return PowerGridModel(data, system_frequency=frequency)

    def solve(self, frequency, symmetric=True, error_tolerance=1e-12):
        """The result of each piece of equipment, by its number."""
        result = self.model(frequency).calculate_power_flow(
            symmetric=symmetric, error_tolerance=error_tolerance, max_iterations=50)
        return {int(row["id"]): row for rows in result.values() for row in rows}


def zero_sequence(line):
    """What a line does with a current that is the same in all phases and comes back through the neutral."""
    if "r0OhmPerKm" not in line:
        return {}
    km, count = line["lengthKm"], line["parallel"]
    return {"r0": line["r0OhmPerKm"] * km / count, "x0": line["x0OhmPerKm"] * km / count,
            "c0": line["c0NfPerKm"] * 1e-9 * km * count, "tan0": 0}


WINDINGS = {"d": WindingType.delta, "y": WindingType.wye, "yn": WindingType.wye_n, "z": WindingType.zigzag,
            "zn": WindingType.zigzag_n}


def windings_of(item, *clocks):
    """How the windings are connected, from high to low voltage. Without a vector group, only the clock numbers matter."""
    if "vectorGroup" in item:
        return [WINDINGS[kind] for kind in re.findall("yn|zn|y|z|d", item["vectorGroup"].lower())]
    return [WindingType.delta if clock % 2 else WindingType.wye_n for clock in clocks]


def earthing(item):
    """What only matters for currents that return through the neutral of a transformer."""
    if "vectorGroup" not in item:
        return {}
    sides = [("Hv", "from"), ("Lv", "to")]
    impedances = {f"{r}_grounding_{end}": item.get(f"{r}n{side}Ohm", 0) for r in "rx" for side, end in sides}
    # Next to a delta winding, powerlib and pandapower leave out the core for such currents.
    return {**impedances, "i0_zero_sequence": 0, "p0_zero_sequence": 0}


def star_of(equipment, item, nodes, clocks, kinds):
    """Three transformers around a node in the middle, in place of one with three windings.

    Next to equipment on a single phase, power-grid-model 1.13 leaves out the impedance of a delta winding at high voltage.
    In a transformer with the connection Dynyn, the neutral then sees only a part of the short-circuit voltage.
    """
    va = item["snHvMva"] * 1e6
    between = []
    for side, ends in [("Hv", ("Hv", "Mv")), ("Mv", ("Mv", "Lv")), ("Lv", ("Hv", "Lv"))]:
        share = item["snHvMva"] / min(item[f"sn{end}Mva"] for end in ends) / 100
        vk, vkr = item[f"vk{side}Percent"] * share, item[f"vkr{side}Percent"] * share
        between.append(complex(vkr, math.sqrt(vk**2 - vkr**2)))
    hv_mv, mv_lv, hv_lv = between
    impedances = {"Hv": (hv_mv + hv_lv - mv_lv) / 2, "Mv": (hv_mv + mv_lv - hv_lv) / 2, "Lv": (hv_lv + mv_lv - hv_mv) / 2}
    middle = equipment.add(Kind.node, u_rated=1e3)
    # A delta winding next to a star winding always shifts by an odd number of hours.
    first = 0 if kinds[0] == WindingType.wye_n else 5
    numbers = []
    for (side, node), kind in zip(nodes.items(), kinds):
        z, volt = impedances[side], item[f"vn{side}Kv"] * 1e3
        is_first, has_taps = side == "Hv", side.lower() == item["tapSide"]
        ends = [(node, volt, kind), (middle, 1e3, WindingType.wye_n)]
        (from_node, u1, winding_from), (to_node, u2, winding_to) = ends if is_first else reversed(ends)
        numbers.append(equipment.add(
            Kind.transformer, from_node=from_node, from_status=1, to_node=to_node, to_status=1, u1=u1, u2=u2, sn=va, uk=abs(z),
            pk=z.real * va, i0=0, p0=0, **earthing({"vectorGroup": item["vectorGroup"]}), winding_from=winding_from,
            winding_to=winding_to, clock=first if is_first else (clocks[side] - first) % 12,
            tap_side=BranchSide.from_side if is_first else BranchSide.to_side, tap_min=-100, tap_max=100,
            tap_nom=item["tapNeutral"], tap_pos=item["tapPos" if has_taps else "tapNeutral"],
            tap_size=item["tapStepPercent"] / 100 * volt))
    return numbers


def on_phase(item, value):
    """The value on the phase of a load or generator, and 0 on the others. Or the value itself if it has none."""
    return [value if name == item["phase"] else 0 for name in ("L1", "L2", "L3")] if "phase" in item else value


def equipment_of(grid, circuit):
    """All equipment of a grid, and the numbers of what the results need."""
    equipment = Equipment()
    add = equipment.add
    volt = {bus["id"]: bus["vnKv"] * 1e3 for bus in grid["buses"]}
    node = {bus: add(Kind.node, u_rated=volt[bus]) for bus in volt}
    in_service = {bus["id"]: bus["inService"] for bus in grid["buses"]}
    opened = {(item["et"], item["element"], item["bus"]) for item in grid["switches"] if not item["closed"]}

    for item in grid["switches"]:
        if item["et"] == "b" and item["closed"] and in_service[item["bus"]] and in_service[item["element"]]:
            add(Kind.link, from_node=node[item["bus"]], to_node=node[item["element"]], from_status=1, to_status=1)

    lines = {}
    for line in grid["lines"]:
        first, second, count, km = line["fromBus"], line["toBus"], line["parallel"], line["lengthKm"]
        farad = line["cNfPerKm"] * 1e-9 * km * count
        siemens = line["gUsPerKm"] * 1e-6 * km * count
        assert farad > 0 or siemens == 0, "it needs a capacitance to describe the leakage"
        lines[line["id"]] = add(
            Kind.line, from_node=node[first], to_node=node[second],
            from_status=line["inService"] and in_service[first] and ("l", line["id"], first) not in opened,
            to_status=line["inService"] and in_service[second] and ("l", line["id"], second) not in opened,
            r1=line["rOhmPerKm"] * km / count, x1=line["xOhmPerKm"] * km / count,
            c1=farad, tan1=siemens / (2 * math.pi * grid["frequencyHz"] * farad) if siemens else 0,
            **zero_sequence(line), i_n=line.get("maxIKa", math.nan) * 1e3 * line["df"] * count)

    transformers = {}
    for item in grid["transformers"]:
        hv, lv, count = item["hvBus"], item["lvBus"], item["parallel"]
        hv_closed, lv_closed = ("t", item["id"], hv) not in opened, ("t", item["id"], lv) not in opened
        if not item["inService"] or hv_closed and not in_service[hv] or lv_closed and not in_service[lv]:
            continue
        clock = round(item["shiftDegree"] / 30)
        assert clock * 30 == item["shiftDegree"] and not item.get("tapStepDegree"), "unsupported phase shift"
        side = item.get("tapSide", "hv")
        rated = {"hv": item["vnHvKv"] * 1e3, "lv": item["vnLvKv"] * 1e3}
        step = item.get("tapStepPercent", 0) / 100 * rated[side]
        va = item["snMva"] * 1e6 * count
        vk, vkr = item["vkPercent"] / 100, item["vkrPercent"] / 100
        i0, iron = item["i0Percent"] / 100, item["pfeKw"] * 1e3 * count

        winding_hv, winding_lv = windings_of(item, clock, 0)

        def unit(to_node, to_status, share, **magnetising):
            return add(
                Kind.transformer, from_node=node[hv], from_status=hv_closed, to_node=to_node, to_status=to_status,
                u1=rated["hv"], u2=rated["lv"], sn=va, uk=vk * share, pk=vkr * share * va, **magnetising, **earthing(item),
                winding_from=winding_hv, winding_to=winding_lv, clock=clock % 12,
                tap_side=BranchSide.from_side if side == "hv" else BranchSide.to_side, tap_min=-100,
                tap_max=100, tap_nom=item.get("tapNeutral", 0), tap_pos=item.get("tapPos", 0), tap_size=step)

        if circuit == "pi":
            assert i0 >= 0, "it ignores the sign of the no-load current"
            only = unit(node[lv], lv_closed, 1, i0=i0, p0=iron)
            transformers[item["id"]] = only, only
            continue
        middle = add(Kind.node, u_rated=volt[lv])
        upper = unit(middle, 1, 1 / 2, i0=0, p0=0)
        lv_volt = rated["lv"] + (step * (item.get("tapPos", 0) - item.get("tapNeutral", 0)) if side == "lv" else 0)
        ohm = lv_volt**2 / va
        magnetising = math.sqrt(max(0, i0**2 - (iron / va) ** 2))
        add(Kind.shunt, node=middle, status=1, g1=iron / va / ohm, b1=-math.copysign(magnetising, i0) / ohm, g0=0, b0=0)
        lower = add(
            Kind.line, from_node=middle, to_node=node[lv], from_status=1, to_status=lv_closed, r1=vkr / 2 * ohm,
            x1=math.sqrt(vk**2 - vkr**2) / 2 * ohm, c1=0, tan1=0, i_n=math.nan)
        transformers[item["id"]] = upper, lower

    three_windings = {}
    for item in grid.get("threeWindingTransformers", []):
        if not item["inService"]:
            continue
        assert circuit == "pi" and not item["tapAtStarPoint"] and not item.get("tapStepDegree"), "unsupported"
        sides = {"Hv": item["hvBus"], "Mv": item["mvBus"], "Lv": item["lvBus"]}
        volts = {side: item[f"vn{side}Kv"] * 1e3 for side in sides}
        va = {side: item[f"sn{side}Mva"] * 1e6 for side in sides}
        clocks = {"Hv": 0, "Mv": round(item["shiftMvDegree"] / 30), "Lv": round(item["shiftLvDegree"] / 30)}
        assert all(clocks[side] * 30 == item[f"shift{side}Degree"] for side in ("Mv", "Lv")), "unsupported phase shift"
        tap = item.get("tapSide", "hv").capitalize()
        kinds = windings_of(item, *clocks.values())
        if "vectorGroup" in item:
            three_windings[item["id"]] = star_of(equipment, item, {side: node[bus] for side, bus in sides.items()}, clocks, kinds)
            continue
        values = {}
        for number, (side, bus) in enumerate(sides.items(), 1):
            closed = ("t3", item["id"], bus) not in opened and in_service[bus]
            values.update({f"node_{number}": node[bus], f"status_{number}": closed, f"u{number}": volts[side],
                           f"sn_{number}": va[side], f"winding_{number}": kinds[number - 1]})
        for pair, side, ends_of_pair in [("12", "Hv", ("Hv", "Mv")), ("23", "Mv", ("Mv", "Lv")), ("13", "Lv", ("Hv", "Lv"))]:
            smaller = min(va[end] for end in ends_of_pair)
            values.update({f"uk_{pair}": item[f"vk{side}Percent"] / 100,
                           f"pk_{pair}": item[f"vkr{side}Percent"] / 100 * smaller})
        three_windings[item["id"]] = add(
            Kind.three_winding_transformer, **values, i0=item["i0Percent"] / 100, p0=item["pfeKw"] * 1e3,
            clock_12=clocks["Mv"] % 12, clock_13=clocks["Lv"] % 12, tap_min=-100, tap_max=100,
            tap_side={"Hv": Branch3Side.side_1, "Mv": Branch3Side.side_2, "Lv": Branch3Side.side_3}[tap],
            tap_nom=item.get("tapNeutral", 0), tap_pos=item.get("tapPos", 0),
            tap_size=item.get("tapStepPercent", 0) / 100 * volts[tap])

    def appliance(kind, item, **values):
        return add(kind, node=node[item["bus"]], status=item["inService"] and in_service[item["bus"]], **values)

    loads = {}
    for item in grid["loads"]:
        factor = item["scaling"] * 1e6
        p, q = item["pMw"] * factor, item["qMvar"] * factor
        pz, pi, qz, qi = (item.get(field, 0) / 100 for field in OUR_SHARES)
        parts = [(LoadGenType.const_power, 1 - pz - pi, 1 - qz - qi), (LoadGenType.const_impedance, pz, qz),
                 (LoadGenType.const_current, pi, qi)]
        loads[item["id"]] = [
            appliance(Kind.asym_load if "phase" in item else Kind.sym_load, item, type=kind,
                      p_specified=on_phase(item, p * of_p), q_specified=on_phase(item, q * of_q))
            for kind, of_p, of_q in parts if of_p or of_q]
    static_generators = {}
    for item in grid["staticGenerators"]:
        factor = item["scaling"] * 1e6
        static_generators[item["id"]] = [
            appliance(Kind.asym_gen if "phase" in item else Kind.sym_gen, item, type=LoadGenType.const_power,
                      p_specified=on_phase(item, item["pMw"] * factor), q_specified=on_phase(item, item["qMvar"] * factor))]
    for item in grid["generators"]:
        generator = appliance(Kind.sym_gen, item, type=LoadGenType.const_power,
                              p_specified=item["pMw"] * item["scaling"] * 1e6, q_specified=0)
        add(Kind.voltage_regulator, regulated_object=generator, status=item["inService"], u_ref=item["vmPu"])
    for item in grid["shunts"]:
        factor = item["step"] * 1e6 / (item["vnKv"] * 1e3) ** 2
        # Nothing connects them to a neutral.
        appliance(Kind.shunt, item, g1=item["pMw"] * factor, b1=-item["qMvar"] * factor, g0=0, b0=0)
    sources = {}
    for item in grid["externalGrids"]:
        sources[item["id"]] = appliance(Kind.source, item, u_ref=item["vmPu"], sk=math.inf,
                                        u_ref_angle=math.radians(item["vaDegree"]))

    return equipment, {"buses": node, "lines": lines, "transformers": transformers, "externalGrids": sources,
                       "threeWindingTransformers": three_windings, "loads": loads, "staticGenerators": static_generators}


def solve(grid, circuit):
    equipment, numbers = equipment_of(grid, circuit)
    transformers, three_windings = numbers["transformers"], numbers["threeWindingTransformers"]
    found = equipment.solve(grid["frequencyHz"])

    def ends(first, last, names):
        values = [found[first]["p_from"] / 1e6, found[first]["q_from"] / 1e6, found[last]["p_to"] / 1e6,
                  found[last]["q_to"] / 1e6, found[first]["i_from"] / 1e3, found[last]["i_to"] / 1e3]
        return dict(zip(names, values))

    def windings(item):
        if item["id"] not in three_windings:
            return dict.fromkeys(THREE_WINDINGS, 0)
        row = found[three_windings[item["id"]]]
        return {field: value for number, side in enumerate(("Hv", "Mv", "Lv"), 1) for field, value in [
            (f"p{side}Mw", row[f"p_{number}"] / 1e6), (f"q{side}Mvar", row[f"q_{number}"] / 1e6),
            (f"i{side}Ka", row[f"i_{number}"] / 1e3)]}

    results = {
        "buses": [{"id": bus, "vmPu": found[n]["u_pu"], "vaDegree": math.degrees(found[n]["u_angle"])}
                  if found[n]["energized"] else {"id": bus, "vmPu": None, "vaDegree": None}
                  for bus, n in numbers["buses"].items()],
        "lines": [{"id": line, **ends(n, n, LINE_ENDS), "loadingPercent": found[n]["loading"] * 100}
                  for line, n in numbers["lines"].items()],
        "transformers": [{"id": item["id"], **(ends(*transformers[item["id"]], TRANSFORMER_ENDS)
                                               if item["id"] in transformers else dict.fromkeys(TRANSFORMER_ENDS, 0))}
                         for item in grid["transformers"]],
        "externalGrids": [{"id": item, "pMw": found[n]["p"] / 1e6, "qMvar": found[n]["q"] / 1e6}
                          for item, n in numbers["externalGrids"].items()],
    }
    if "threeWindingTransformers" in grid:
        results["threeWindingTransformers"] = [
            {"id": item["id"], **windings(item)} for item in grid["threeWindingTransformers"]]
    if any(field in item for item in grid["loads"] for field in OUR_SHARES):
        results["loads"] = [{"id": item, "pMw": sum(found[n]["p"] for n in parts) / 1e6,
                             "qMvar": sum(found[n]["q"] for n in parts) / 1e6} for item, parts in numbers["loads"].items()]
    return results


def with_shares(grid):
    """The grid with loads that depend on the voltage, some of them split into two that do so in different ways."""
    pick = random.Random(f"loads {grid['name']}")
    grid = copy.deepcopy(grid)
    for load in [load for load in grid["loads"] if pick.random() < 0.3]:
        load.update(pMw=load["pMw"] / 2, qMvar=load["qMvar"] / 2)
        grid["loads"].append({**load, "id": 1000 + load["id"]})
    for load in grid["loads"]:
        first, second = sorted(pick.uniform(0, 100) for _ in range(2)), sorted(pick.uniform(0, 100) for _ in range(2))
        # Some that were measured do not stay between 0 and 100, and some depend on nothing.
        kinds = [[85, -112, 80, -90], [0, 0, 0, 0], [first[0], first[1] - first[0], second[0], second[1] - second[0]]]
        load.update(zip(OUR_SHARES, (round(share, 2) for share in pick.choices(kinds, [1, 2, 7])[0])))
    return grid


LINE_ENDS = ["pFromMw", "qFromMvar", "pToMw", "qToMvar", "iFromKa", "iToKa"]
TRANSFORMER_ENDS = ["pHvMw", "qHvMvar", "pLvMw", "qLvMvar", "iHvKa", "iLvKa"]
THREE_WINDINGS = [f"{field}{side}{unit}" for side in ("Hv", "Mv", "Lv")
                  for field, unit in [("p", "Mw"), ("q", "Mvar"), ("i", "Ka")]]


def rounded(value):
    """Twelve digits are plenty, and the same on every computer."""
    if value is None or isinstance(value, int):
        return value
    return float(f"{value:.12g}") if math.isfinite(value) else None


def main():
    results, with_other_loads = {}, {}
    for file in sorted(OUT.glob("*.json")):
        grid = json.loads(file.read_text())
        if grid["name"] in LEFT_OUT:
            continue
        # Without no-load losses and currents, both circuits are the same.
        no_load = [item["i0Percent"] for item in grid["transformers"] if item["i0Percent"] or item["pfeKw"]]
        circuits = ["t", "pi"] if no_load and min(no_load) >= 0 else ["t"]
        for circuit in ["pi"] if "threeWindingTransformers" in grid else circuits:
            found = solve(grid, circuit)
            results[f"{grid['name']} {circuit}"] = {
                kind: [{field: rounded(value) for field, value in row.items()} for row in rows]
                for kind, rows in found.items()}
            print(f"{grid['name']:36} {circuit}")
        if not grid["loads"]:
            continue
        grid = with_shares(grid)
        found = solve(grid, circuit)
        with_other_loads[f"{grid['name']} {circuit}"] = {
            "loads": grid["loads"], "expected": {
                kind: [{field: rounded(value) for field, value in row.items()} for row in found[kind]]
                for kind in ("buses", "loads", "externalGrids")}}
    (OUT.parent / "power-grid-model.json").write_text(text(results) + "\n")
    cases = ",\n".join(f"{json.dumps(name)}: {text(case)}" for name, case in with_other_loads.items())
    (OUT.parent / "power-grid-model-loads.json").write_text("{\n" + cases + "\n}\n")
    print(f"{len(with_other_loads)} grids with loads that depend on the voltage")


if __name__ == "__main__":
    main()
