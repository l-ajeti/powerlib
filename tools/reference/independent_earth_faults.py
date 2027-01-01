"""Faults to earth in the known grids from power-grid-model, a separate program with its own equations.

The data is that of earth_faults.py, except for transformers. For their impedance to earth, power-grid-model always takes the
usual one, or a tenth of it for a zigzag winding. No current flows through their cores.

Its short circuits leave out inverters, and pandapower adds too much for them. So for a 20 kV grid with 153 solar plants and no
earthed star point, this also connects one phase to earth in an ordinary power flow.
"""
import json
import math
import random

import numpy as np
from power_grid_model import ComponentType as Kind, DatasetType, LoadGenType, initialize_array

from generate import OUT, text
from independent import equipment_of
from independent_short_circuits import currents, with_data

# Transformers in a loop need the same number. In power-grid-model, currents would flow in circles without it.
MESHED = {"case14", "case39", "case57", "case118", "case300", "cigre_hv", "small_transformer_phase_shifters",
          "small_transformer_taps"}


def transformer_data(name, grid):
    pick = random.Random(f"power-grid-model {name}")
    stations = {item["powerStationTrafo"] for item in grid["generators"] if "powerStationTrafo" in item}
    data = []
    for item in grid["transformers"]:
        if name in MESHED:
            group = "Dd0" if item["id"] in stations else pick.choice(["YNyn0", "YNyn0", "Dd0", "YNy0", "Yyn0"])
        elif item["id"] in stations:  # The delta winding is at the generator.
            group = pick.choice(["YNd5", "Yd5"])
        else:
            group = "Dyn5" if item["vnLvKv"] < 1 else pick.choice(["Dyn5", "YNd5", "YNyn0", "YNyn0", "Dd0", "Yd5", "Yzn5"])
        share = 0.1 if "z" in group else 1
        row = {"id": item["id"], "vectorGroup": group, "vk0Percent": share * abs(item["vkPercent"]),
               "vkr0Percent": share * abs(item["vkrPercent"]), "mag0Percent": 1e12}
        for side, has_star_point in (("Hv", group.startswith("YN")), ("Lv", "yn" in group)):
            for r in ("r", "x"):
                if has_star_point and pick.random() < 0.4:
                    row[f"{r}n{side}Ohm"] = round(pick.uniform(0, 0.1) * item[f"vn{side}Kv"], 4)
        data.append(row)
    return data


def in_power_flow(grid, share):
    """The current from one phase to earth in kA, at each bus with 20 kV in turn, and None at the others.

    The solar plants feed in this share of their rated power, whatever the voltage is. Each has a transformer of its own.
    The current is that for 1.1 times the nominal voltage before the fault, as in the standard.
    """
    plants = [{**item, "bus": 1000 + item["id"], "scaling": share} for item in grid["staticGenerators"]]
    own = {"vnHvKv": 20, "vnLvKv": 0.4, "vkPercent": 6, "vkrPercent": 1.4, "pfeKw": 0, "i0Percent": 0, "shiftDegree": 150,
           "vectorGroup": "Dyn5", "parallel": 1, "inService": True}
    equipment, numbers = equipment_of({
        **grid, "loads": [], "staticGenerators": plants,
        "buses": grid["buses"] + [{"id": plant["bus"], "vnKv": 0.4, "inService": True} for plant in plants],
        "transformers": grid["transformers"] + [
            {**own, "id": plant["bus"], "hvBus": item["bus"], "lvBus": plant["bus"], "snMva": 1.25 * item["snMva"]}
            for plant, item in zip(plants, grid["staticGenerators"])],
    }, "pi")
    for row, item in zip(equipment.rows[Kind.source], grid["externalGrids"]):
        row.update(u_ref=1.1, sk=item["sScMaxMva"] * 1e6, rx_ratio=item["rxMax"], z01_ratio=item["x0xMax"])
    medium = [bus["id"] for bus in grid["buses"] if bus["vnKv"] == 20]
    # 0.1 ohm between the first phase and earth, which is next to nothing beside the way back.
    watt = (20e3 / math.sqrt(3)) ** 2 / 0.1
    faults = [equipment.add(Kind.asym_load, node=numbers["buses"][bus], status=0, type=LoadGenType.const_impedance,
                            p_specified=[watt, 0, 0], q_specified=[0, 0, 0]) for bus in medium]
    each = initialize_array(DatasetType.update, Kind.asym_load, (len(faults), 1))
    each["id"], each["status"] = np.array(faults).reshape(-1, 1), 1
    model = equipment.model(grid["frequencyHz"])
    options = {"symmetric": False, "error_tolerance": 1e-10, "max_iterations": 50}
    before = {row["id"]: row["u_pu"][0] for row in model.calculate_power_flow(**options)[Kind.node]}
    found = model.calculate_power_flow(update_data={Kind.asym_load: each}, **options)[Kind.asym_load]["i"]
    ka = {bus: found[i, i, 0] / 1e3 / before[numbers["buses"][bus]] * 1.1 for i, bus in enumerate(medium)}
    return [float(f"{ka[bus['id']]:.8g}") if bus["id"] in ka else None for bus in grid["buses"]]


def next_to_solar_plants():
    name = "mv_oberrhein"
    grid = json.loads((OUT / f"{name}.json").read_text())
    data = [json.loads((OUT.parent / file).read_text())[name]["data"] for file in ("short-circuits.json", "earth-faults.json")]
    transformers = [{"id": item["id"], "vectorGroup": "YNd5"} for item in grid["transformers"]]
    grid = with_data(grid, *data, {"transformers": transformers})
    return {"transformers": transformers, "without": in_power_flow(grid, 0), "with": in_power_flow(grid, 1)}


def main():
    (OUT.parent / "power-grid-model-solar-plants.json").write_text(text(next_to_solar_plants()) + "\n")
    sources = json.loads((OUT.parent / "short-circuits.json").read_text())
    results = {}
    for name, added in json.loads((OUT.parent / "earth-faults.json").read_text()).items():
        file = json.loads((OUT / f"{name}.json").read_text())
        if file.get("threeWindingTransformers"):
            continue
        grid = with_data(file, sources[name]["data"], {**added["data"], "transformers": []})
        transformers = transformer_data(name, grid)
        grid = with_data(grid, {"transformers": transformers})
        runs = []
        for run in added["runs"]:
            which = {"case": run["case"], "lv_tol_percent": run["lv_tol_percent"]}
            one, two = {**which, "fault": "1ph"}, {**which, "fault": "2ph-earth"}
            runs.append({**which, "one_line": list(currents(grid, one).values()),
                         "two_lines": list(currents(grid, two).values()),
                         "two_lines_in_earth": list(currents(grid, two, in_earth=True).values())})
        results[name] = {"transformers": transformers, "runs": runs}
        print(name)
    (OUT.parent / "power-grid-model-earth-faults.json").write_text(text(results) + "\n")


if __name__ == "__main__":
    main()
