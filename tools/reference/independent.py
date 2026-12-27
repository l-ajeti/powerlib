"""Solves the reference grids again with power-grid-model, a separate program with its own equations.

It only knows the pi circuit for transformers. For the T circuit, a transformer becomes two halves with the magnetising
branch between them. Reactive limits are left out, because it can leave a generator at one that no longer applies.
"""
import json
import math

from power_grid_model import (
    BranchSide, ComponentType as Kind, DatasetType, LoadGenType, PowerGridModel, WindingType, initialize_array,
)

from generate import OUT, text

LEFT_OUT = {
    "case1354pegase", "small_transformer_phase_shifters",  # It shifts phases in steps of 30 degrees only.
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

    def solve(self, frequency):
        """The result of each piece of equipment, by its number."""
        data = {}
        for kind, rows in self.rows.items():
            data[kind] = initialize_array(DatasetType.input, kind, len(rows))
            for field in rows[0]:
                data[kind][field] = [row[field] for row in rows]
        model = PowerGridModel(data, system_frequency=frequency)
        result = model.calculate_power_flow(error_tolerance=1e-12, max_iterations=50)
        return {int(row["id"]): row for rows in result.values() for row in rows}


def solve(grid, circuit):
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
            i_n=line.get("maxIKa", math.nan) * 1e3 * line["df"] * count)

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

        def unit(to_node, to_status, share, **magnetising):
            return add(
                Kind.transformer, from_node=node[hv], from_status=hv_closed, to_node=to_node, to_status=to_status,
                u1=rated["hv"], u2=rated["lv"], sn=va, uk=vk * share, pk=vkr * share * va, **magnetising,
                winding_from=WindingType.delta if clock % 2 else WindingType.wye_n, winding_to=WindingType.wye_n,
                clock=clock % 12, tap_side=BranchSide.from_side if side == "hv" else BranchSide.to_side, tap_min=-100,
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
        add(Kind.shunt, node=middle, status=1, g1=iron / va / ohm, b1=-math.copysign(magnetising, i0) / ohm)
        lower = add(
            Kind.line, from_node=middle, to_node=node[lv], from_status=1, to_status=lv_closed, r1=vkr / 2 * ohm,
            x1=math.sqrt(vk**2 - vkr**2) / 2 * ohm, c1=0, tan1=0, i_n=math.nan)
        transformers[item["id"]] = upper, lower

    def appliance(kind, item, **values):
        return add(kind, node=node[item["bus"]], status=item["inService"] and in_service[item["bus"]], **values)

    for item in grid["loads"] + grid["staticGenerators"]:
        kind = Kind.sym_load if item in grid["loads"] else Kind.sym_gen
        factor = item["scaling"] * 1e6
        appliance(kind, item, type=LoadGenType.const_power, p_specified=item["pMw"] * factor,
                  q_specified=item["qMvar"] * factor)
    for item in grid["generators"]:
        generator = appliance(Kind.sym_gen, item, type=LoadGenType.const_power,
                              p_specified=item["pMw"] * item["scaling"] * 1e6, q_specified=0)
        add(Kind.voltage_regulator, regulated_object=generator, status=item["inService"], u_ref=item["vmPu"])
    for item in grid["shunts"]:
        factor = item["step"] * 1e6 / (item["vnKv"] * 1e3) ** 2
        appliance(Kind.shunt, item, g1=item["pMw"] * factor, b1=-item["qMvar"] * factor)
    sources = {}
    for item in grid["externalGrids"]:
        sources[item["id"]] = appliance(Kind.source, item, u_ref=item["vmPu"], sk=math.inf,
                                        u_ref_angle=math.radians(item["vaDegree"]))

    found = equipment.solve(grid["frequencyHz"])

    def ends(first, last, names):
        values = [found[first]["p_from"] / 1e6, found[first]["q_from"] / 1e6, found[last]["p_to"] / 1e6,
                  found[last]["q_to"] / 1e6, found[first]["i_from"] / 1e3, found[last]["i_to"] / 1e3]
        return dict(zip(names, values))

    return {
        "buses": [{"id": bus, "vmPu": found[n]["u_pu"], "vaDegree": math.degrees(found[n]["u_angle"])}
                  if found[n]["energized"] else {"id": bus, "vmPu": None, "vaDegree": None} for bus, n in node.items()],
        "lines": [{"id": line, **ends(n, n, LINE_ENDS), "loadingPercent": found[n]["loading"] * 100}
                  for line, n in lines.items()],
        "transformers": [{"id": item["id"], **(ends(*transformers[item["id"]], TRANSFORMER_ENDS)
                                               if item["id"] in transformers else dict.fromkeys(TRANSFORMER_ENDS, 0))}
                         for item in grid["transformers"]],
        "externalGrids": [{"id": item, "pMw": found[n]["p"] / 1e6, "qMvar": found[n]["q"] / 1e6}
                          for item, n in sources.items()],
    }


LINE_ENDS = ["pFromMw", "qFromMvar", "pToMw", "qToMvar", "iFromKa", "iToKa"]
TRANSFORMER_ENDS = ["pHvMw", "qHvMvar", "pLvMw", "qLvMvar", "iHvKa", "iLvKa"]


def rounded(value):
    """Twelve digits are plenty, and the same on every computer."""
    if value is None or isinstance(value, int):
        return value
    return float(f"{value:.12g}") if math.isfinite(value) else None


def main():
    results = {}
    for file in sorted(OUT.glob("*.json")):
        grid = json.loads(file.read_text())
        if grid["name"] in LEFT_OUT:
            continue
        # Without no-load losses and currents, both circuits are the same.
        no_load = [item["i0Percent"] for item in grid["transformers"] if item["i0Percent"] or item["pfeKw"]]
        for circuit in ["t", "pi"] if no_load and min(no_load) >= 0 else ["t"]:
            found = solve(grid, circuit)
            results[f"{grid['name']} {circuit}"] = {
                kind: [{field: rounded(value) for field, value in row.items()} for row in rows]
                for kind, rows in found.items()}
            print(f"{grid['name']:36} {circuit}")
    (OUT.parent / "power-grid-model.json").write_text(text(results) + "\n")


if __name__ == "__main__":
    main()
