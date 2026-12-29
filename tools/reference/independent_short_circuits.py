"""Short-circuit currents of the known grids from power-grid-model, a separate program with its own equations.

It leaves out the corrections of the standard, so they are part of what it gets here. It also applies the voltage factor
to the sources instead of the fault, which the voltage without a fault makes up for. It only calculates the current right
after the fault.
"""
import json
import math

import numpy as np
from power_grid_model import (
    CalculationMethod, ComponentType as Kind, DatasetType, FaultPhase, FaultType, PowerGridModel,
    ShortCircuitVoltageScaling, WindingType, initialize_array,
)

from generate import OUT, text

LEFT_OUT = {
    # It splits the size of their impedances among the windings. That is only exact if R/X is the same in all of them.
    "small_three_windings_t", "small_three_windings_pi",
}
PAIRS = [("Hv", "Hv", "Mv"), ("Mv", "Mv", "Lv"), ("Lv", "Hv", "Lv")]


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


def currents(grid, run):
    """The current right after a fault at each bus in kA, or None where nothing feeds it."""
    is_max = run["case"] == "max"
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
        add(Kind.line, from_node=start, to_node=stop, from_status=starts, to_status=stops, r1=r, x1=x, c1=0, tan1=0,
            r0=r, x0=x, c0=0, tan0=0, i_n=1000)

    for item in grid["transformers"]:
        hv, lv = item["hvBus"], item["lvBus"]
        (high, high_closed), (low, low_closed) = end("t", item, hv), end("t", item, lv)
        is_cut_off = any(not in_service[bus] and ("t", item["id"], bus) not in opened for bus in (hv, lv))
        if not item["inService"] or is_cut_off:
            continue
        vk, vkr = item["vkPercent"], item["vkrPercent"]
        k = correction(vk, vkr, factor(lv, "max")) if is_max else 1
        va = item["snMva"] * 1e6 * item["parallel"]
        add(Kind.transformer, from_node=high, from_status=high_closed, to_node=low, to_status=low_closed,
            u1=item["vnHvKv"] * 1e3, u2=item["vnLvKv"] * 1e3, sn=va, uk=k * vk / 100, pk=k * vkr / 100 * va, i0=0, p0=0,
            winding_from=WindingType.wye_n, winding_to=WindingType.wye_n, clock=0, tap_side=0, tap_pos=0, tap_min=0,
            tap_max=0, tap_nom=0, tap_size=0)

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

    for item in grid["externalGrids"]:
        if item["inService"] and in_service[item["bus"]]:
            add(Kind.source, node=node[find(item["bus"])], status=1, u_ref=1, sk=item[f"sSc{'Max' if is_max else 'Min'}Mva"] * 1e6,
                rx_ratio=item[f"rx{'Max' if is_max else 'Min'}"])

    has_two_phases = run["fault"] == "2ph"
    fault = add(Kind.fault, status=1, fault_object=0, r_f=0, x_f=0,
                fault_type=FaultType.two_phase if has_two_phases else FaultType.three_phase,
                fault_phase=FaultPhase.bc if has_two_phases else FaultPhase.abc)
    options = dict(calculation_method=CalculationMethod.iec60909,
                   short_circuit_voltage_scaling=getattr(ShortCircuitVoltageScaling, "maximum" if is_max else "minimum"))
    model = equipment.model(grid["frequencyHz"])
    places = list(node.values())
    each = initialize_array(DatasetType.update, Kind.fault, (len(places), 1))
    each["id"], each["status"], each["fault_object"] = fault, 1, np.array(places).reshape(-1, 1)
    found = model.calculate_short_circuit(update_data={Kind.fault: each}, **options)
    amps = dict(zip(places, found[Kind.fault]["i_f"][:, 0, :].max(axis=1)))
    # A fault through a huge resistance is none.
    equipment.rows[Kind.fault][0].update(
        r_f=1e15, fault_type=FaultType.three_phase, fault_phase=FaultPhase.abc)
    before = equipment.model(grid["frequencyHz"]).calculate_short_circuit(**options)[Kind.node]
    voltage = dict(zip(before["id"].tolist(), before["u_pu"][:, 0]))

    def current(bus):
        place = node[find(bus)]
        if not in_service[bus] or not voltage[place] > 0:
            return None
        return float(f"{amps[place] / 1e3 * factor(bus) / voltage[place]:.12g}")

    return [current(bus) for bus in volt]


def main():
    results = {}
    for name, added in json.loads((OUT.parent / "short-circuits.json").read_text()).items():
        if name in LEFT_OUT:
            continue
        grid = json.loads((OUT / f"{name}.json").read_text())
        for kind, rows in added["data"].items():
            by_id = {row["id"]: row for row in rows}
            grid[kind] = [{**item, **by_id.get(item["id"], {})} for item in grid[kind]]
        results[name] = [currents(grid, run) for run in added["runs"]]
        print(name)
    (OUT.parent / "power-grid-model-short-circuits.json").write_text(text(results) + "\n")


if __name__ == "__main__":
    main()
