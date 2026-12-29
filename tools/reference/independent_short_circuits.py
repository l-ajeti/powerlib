"""Short-circuit currents of the known grids from power-grid-model, a separate program with its own equations.

It leaves out the corrections of the standard, so they are part of what it gets here. It also applies the voltage factor
to the sources instead of the fault, which the voltage without a fault makes up for. It only calculates the current right
after the fault, and leaves out inverters. Generators and motors are sources with their own impedance.
"""
import json
import math
import re

import numpy as np
from power_grid_model import (
    CalculationMethod, ComponentType as Kind, DatasetType, FaultPhase, FaultType, PowerGridModel,
    ShortCircuitVoltageScaling, WindingType, initialize_array,
)

from generate import OUT, is_stand_in, text

LEFT_OUT = {
    # It splits the size of their impedances among the windings. That is only exact if R/X is the same in all of them.
    "small_three_windings_t", "small_three_windings_pi",
}
PAIRS = [("Hv", "Hv", "Mv"), ("Mv", "Mv", "Lv"), ("Lv", "Hv", "Lv")]
WINDINGS = {"yn": WindingType.wye_n, "y": WindingType.wye, "d": WindingType.delta, "zn": WindingType.zigzag_n}
FAULTS = {
    "3ph": (FaultType.three_phase, FaultPhase.abc),
    "2ph": (FaultType.two_phase, FaultPhase.bc),
    "2ph-earth": (FaultType.two_phase_to_ground, FaultPhase.bc),
    "1ph": (FaultType.single_phase_to_ground, FaultPhase.a),
}
# Generators and motors have no way to earth, so theirs gets this many times the usual impedance.
NO_WAY = 1e8


class Equipment:
    """Collects equipment as power-grid-model wants it: numbered in one row, and in V, A, W and ohm."""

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


def correction(vk, vkr, highest):
    """The factor K_T for the highest currents."""
    return 0.95 * highest / (1 + 0.6 * math.sqrt(vk**2 - vkr**2) / 100)


def unit_corrections(generator, transformer, hv, highest):
    """The factors for a generator and its own transformer: for both in general, and for a fault between them."""
    x, sine = generator["xdssPu"], math.sqrt(1 - generator["cosPhi"]**2)
    ratio = hv / generator["vnKv"] * transformer["vnLvKv"] / transformer["vnHvKv"]
    own, above = highest / (1 + x * sine), 1 + generator["pgPercent"] / 100
    if not transformer["oltc"]:
        return ratio / above * (1 - transformer["ptPercent"] / 100) * own, own / above
    xt = math.sqrt(transformer["vkPercent"]**2 - transformer["vkrPercent"]**2) / 100
    return ratio**2 * highest / (1 + abs(x - xt) * sine), own


def windings_in(group):
    """Splits "Dyn5" into how both windings are connected, and its number."""
    hv, lv, number = re.fullmatch(r"(yn|zn|y|d)(yn|zn|y|d)(\d+)", group.lower()).groups()
    return WINDINGS[hv], WINDINGS[lv], int(number)


def currents(grid, run, inside=None, in_earth=False):
    """The current right after a fault at each bus in kA, or None where nothing feeds it.

    With the generator of a power station as inside, it only holds for faults between that one and its transformer. With
    two lines to earth, it is that of the line with more, or what flows into the earth.
    """
    is_max, is_to_earth = run["case"] == "max", run["fault"] in ("1ph", "2ph-earth")
    volt = {bus["id"]: bus["vnKv"] * 1e3 for bus in grid["buses"]}
    in_service = {bus["id"]: bus["inService"] for bus in grid["buses"]}
    opened = {(item["et"], item["element"], item["bus"]) for item in grid["switches"] if not item["closed"]}

    def factor(bus, extreme=run["case"]):
        """The voltage factor c."""
        low, narrow = volt[bus] <= 1000, run["lv_tol_percent"] == 6
        if extreme == "max":
            return 1.05 if low and narrow else 1.1
        return (0.95 if narrow else 0.9) if low else 1

    # Buses that closed switches join become one node.
    first = {bus: bus for bus in volt}

    def find(bus):
        return bus if first[bus] == bus else find(first[bus])

    for item in grid["switches"]:
        if item["et"] == "b" and item["closed"] and in_service[item["bus"]] and in_service[item["element"]]:
            first[find(item["bus"])] = find(item["element"])

    transformers = {item["id"]: item for item in grid["transformers"]}
    generators = [item for item in grid["generators"] if item["inService"] and in_service[item["bus"]]]
    units = {}
    for item in generators:
        if "powerStationTrafo" in item:
            transformer = transformers[item["powerStationTrafo"]]
            hv = volt[transformer["hvBus"]] / 1e3
            general, own = unit_corrections(item, transformer, hv, factor(item["bus"], "max"))
            units[transformer["id"]] = (1, own) if item is inside else (general, general)

    equipment = Equipment()
    add = equipment.add
    node = {bus: add(Kind.node, u_rated=volt[bus]) for bus in volt if find(bus) == bus}

    def end(kind, item, bus):
        return node[find(bus)], in_service[bus] and (kind, item["id"], bus) not in opened

    for line in grid["lines"]:
        if not line["inService"]:
            continue
        warmer = 1 if is_max else 1 + 0.004 * (line["endtempDegree"] - 20)
        km = line["lengthKm"] / line["parallel"]
        r, x = line["rOhmPerKm"] * km * warmer, line["xOhmPerKm"] * km
        (start, starts), (stop, stops) = end("l", line, line["fromBus"]), end("l", line, line["toBus"])
        # The values with 0 at the end belong to faults to earth. It asks for them in faults between two phases as well.
        r0, x0, c0 = r, x, 0
        if is_to_earth:
            r0, x0 = line["r0OhmPerKm"] * km * warmer, line["x0OhmPerKm"] * km
            c0 = line["c0NfPerKm"] * 1e-9 * line["lengthKm"] * line["parallel"]
        add(Kind.line, from_node=start, to_node=stop, from_status=starts, to_status=stops, r1=r, x1=x, c1=0, tan1=0,
            r0=r0, x0=x0, c0=c0, tan0=0, i_n=1000)

    for item in grid["transformers"]:
        hv, lv = item["hvBus"], item["lvBus"]
        (high, high_closed), (low, low_closed) = end("t", item, hv), end("t", item, lv)
        is_cut_off = any(not in_service[bus] and ("t", item["id"], bus) not in opened for bus in (hv, lv))
        if not item["inService"] or is_cut_off:
            continue
        vk, vkr = item["vkPercent"], item["vkrPercent"]
        k = correction(vk, vkr, factor(lv, "max")) if is_max and not is_stand_in(item["snMva"]) else 1
        k = units.get(item["id"], [k])[0]
        va = item["snMva"] * 1e6 * item["parallel"]
        of_hv, of_lv, clock = windings_in(item["vectorGroup"] if is_to_earth else "YNyn0")
        earthing = {f"{r}_grounding_{end}": item.get(f"{r}n{side}Ohm", 0) / item["parallel"]
                    for r in ("r", "x") for end, side in (("from", "Hv"), ("to", "Lv"))}
        add(Kind.transformer, from_node=high, from_status=high_closed, to_node=low, to_status=low_closed,
            u1=item["vnHvKv"] * 1e3, u2=item["vnLvKv"] * 1e3, sn=va, uk=k * vk / 100, pk=k * vkr / 100 * va, i0=0, p0=0,
            winding_from=of_hv, winding_to=of_lv, clock=clock, tap_side=0, tap_pos=0, tap_min=0, tap_max=0, tap_nom=0,
            tap_size=0, **earthing)

    for item in grid.get("threeWindingTransformers", []):
        if not item["inService"]:
            continue
        values = {}
        for number, side in enumerate(("Hv", "Mv", "Lv"), 1):
            place, closed = end("t3", item, item[f"{side.lower()}Bus"])
            values.update({f"node_{number}": place, f"status_{number}": closed, f"u{number}": item[f"vn{side}Kv"] * 1e3,
                           f"sn_{number}": item[f"sn{side}Mva"] * 1e6, f"winding_{number}": WindingType.wye_n})
        for number, (pair, one, other) in zip(("12", "23", "13"), PAIRS):
            vk, vkr = item[f"vk{pair}Percent"], item[f"vkr{pair}Percent"]
            k = correction(vk, vkr, factor(item[f"{other.lower()}Bus"], "max")) if is_max else 1
            va = min(item[f"sn{one}Mva"], item[f"sn{other}Mva"]) * 1e6
            values.update({f"uk_{number}": k * vk / 100, f"pk_{number}": k * vkr / 100 * va})
        add(Kind.three_winding_transformer, **values, clock_12=0, clock_13=0, i0=0, p0=0, tap_side=0, tap_pos=0,
            tap_min=0, tap_max=0, tap_nom=0, tap_size=0)

    def add_source(bus, ohm, rx, x0x=NO_WAY, r0x0=1):
        """It gets a power instead of the impedance, and calculates that with a voltage factor of its own."""
        its_factor = 1.1 if is_max else 0.95 if volt[bus] <= 1000 else 1
        place = node[find(bus)]
        if not is_to_earth:
            add(Kind.source, node=place, status=1, u_ref=1, sk=its_factor * volt[bus]**2 / ohm, rx_ratio=rx)
            return
        # Faults to earth right at a source come out wrong if its impedance for them is another one. So each source gets a
        # node of its own, and a line for its impedance. See https://github.com/PowerGridModel/power-grid-model/issues/1753.
        x = ohm / math.hypot(1, rx)
        behind = add(Kind.node, u_rated=volt[bus])
        add(Kind.source, node=behind, status=1, u_ref=1, sk=1e9 * volt[bus]**2 / ohm, rx_ratio=0.1)
        add(Kind.line, from_node=behind, to_node=place, from_status=1, to_status=1, r1=rx * x, x1=x, c1=0, tan1=0,
            r0=r0x0 * x0x * x, x0=x0x * x, c0=0, tan0=0, i_n=1000)

    for item in grid["externalGrids"]:
        if item["inService"] and in_service[item["bus"]]:
            bus, which = item["bus"], "Max" if is_max else "Min"
            to_earth = [item[f"x0x{which}"], item[f"r0x0{which}"]] if is_to_earth else []
            add_source(bus, factor(bus) * volt[bus]**2 / (item[f"sSc{which}Mva"] * 1e6), item[f"rx{which}"], *to_earth)
    for item in generators:
        bus, kv = item["bus"], item["vnKv"]
        r, x = item["rdssOhm"], item["xdssPu"] * kv**2 / item["snMva"]
        if "powerStationTrafo" in item:
            k = units[item["powerStationTrafo"]][1]
        else:
            load = 1 + item["xdssPu"] * math.sqrt(1 - item["cosPhi"]**2)
            k = volt[bus] / 1e3 / kv / (1 + item["pgPercent"] / 100) * factor(bus, "max") / load
        add_source(bus, k * math.hypot(r, x), r / x)

    # A fault through a huge resistance is none.
    fault = add(Kind.fault, status=1, fault_object=0, r_f=1e15, x_f=0, fault_type=FaultType.three_phase,
                fault_phase=FaultPhase.abc)
    options = dict(calculation_method=CalculationMethod.iec60909,
                   short_circuit_voltage_scaling=getattr(ShortCircuitVoltageScaling, "maximum" if is_max else "minimum"))

    def voltages():
        """The voltage at each node without a fault."""
        found = equipment.model(grid["frequencyHz"]).calculate_short_circuit(**options)[Kind.node]
        return dict(zip(found["id"].tolist(), found["u_pu"][:, 0]))

    # Motors only feed a fault where something else keeps them running.
    is_fed = {place: value > 0 for place, value in voltages().items()}
    for item in grid["motors"] if is_max else []:
        rated_mva = item["pnMechMw"] / (item["efficiencyNPercent"] / 100 * item["cosPhiN"])
        add_source(item["bus"], item["vnKv"]**2 / (item["lrcPu"] * rated_mva), item["rx"])
    voltage = voltages()

    fault_type, fault_phase = FAULTS[run["fault"]]
    equipment.rows[Kind.fault][0].update(r_f=0, fault_type=fault_type, fault_phase=fault_phase)
    model = equipment.model(grid["frequencyHz"])
    places = list(node.values())
    each = initialize_array(DatasetType.update, Kind.fault, (len(places), 1))
    each["id"], each["status"], each["fault_object"] = fault, 1, np.array(places).reshape(-1, 1)
    found = model.calculate_short_circuit(update_data={Kind.fault: each}, **options)[Kind.fault]
    size, angle = found["i_f"][:, 0, :], found["i_f_angle"][:, 0, :]
    amps = dict(zip(places, np.abs((size * np.exp(1j * angle)).sum(axis=1)) if in_earth else size.max(axis=1)))

    # The rated voltage of a generator drives a fault between it and its transformer.
    above = 1 if inside is None else inside["vnKv"] * 1e3 / volt[inside["bus"]]

    def current(bus):
        place = node[find(bus)]
        if not in_service[bus] or not is_fed[place]:
            return None
        return float(f"{amps[place] / 1e3 * factor(bus) / voltage[place] * above:.12g}")

    found = {bus: current(bus) for bus in volt}
    if inside is not None:
        return {bus: value for bus, value in found.items() if find(bus) == find(inside["bus"]) and in_service[bus]}
    for item in generators:
        if "powerStationTrafo" in item and not is_to_earth:
            found.update(currents(grid, run, item))
    return found


def with_data(grid, *added):
    """The grid with more values for its equipment. Motors are new."""
    grid = {"generators": [], "transformers": [], "motors": [], **grid}
    for data in added:
        for kind, rows in data.items():
            if kind == "motors":
                grid["motors"] = rows
                continue
            by_id = {row["id"]: row for row in rows}
            grid[kind] = [{**item, **by_id.get(item["id"], {})} for item in grid[kind]]
    return grid


def main():
    results = {}
    for name, added in json.loads((OUT.parent / "short-circuits.json").read_text()).items():
        if name in LEFT_OUT:
            continue
        grid = with_data(json.loads((OUT / f"{name}.json").read_text()), added["data"])
        results[name] = [list(currents(grid, run).values()) for run in added["runs"]]
        print(name)
    (OUT.parent / "power-grid-model-short-circuits.json").write_text(text(results) + "\n")


if __name__ == "__main__":
    main()
