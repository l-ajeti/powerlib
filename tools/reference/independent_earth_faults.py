"""Faults to earth in the known grids from power-grid-model, a separate program with its own equations.

The data is that of earth_faults.py, except for transformers. For their impedance to earth, power-grid-model always takes the
usual one, or a tenth of it for a zigzag winding. No current flows through their cores.
"""
import json
import random

from generate import OUT, text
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


def main():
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
