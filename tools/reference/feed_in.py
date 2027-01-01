"""What limits on feed-in hold back over a year, worked out in another way than in powerlib, and what that means for a village.

    feed_in.py          made-up homes and the village, for the tests
    feed_in.py more     the 26 measured homes behind the built-in year, for npm run bench. It needs the same files as profiles.py

powerlib gives each roof the limit plus what its home draws. Here, the meter comes first: what flows out there beyond the limit gets
taken off the roofs. Batteries are those of batteries.py.

The village is the one of batteries.py, with limits on most of its roofs. pandapower knows no such limit, so a controller turns each
roof down until pandapower's own results say that the home feeds in no more than it may. It calculates every 97th quarter hour that
way. power-grid-model gets the power that is left from here, in all of them. The tests have the same formulas for what homes need and
make.
"""
import json
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pandapower as pp
from pandapower.control.basic_controller import Controller
from pandapower.control.run_control import ctrl_variables_default, run_control
from pandapower.pf.runpp_3ph import runpp_3ph

from batteries import (EVERY, HOURS, NEEDED_KW, YEAR, charge_all, in_power_grid_model, made_at, measured_homes, needed_at, rounded,
                       village_with_batteries)
from generate import OUT
from profiles import SOURCES
from random_grids import compact

MORE = SOURCES.parent / "feed-in"

# Made-up homes. A roof without a percentage has no limit, and one that is steady always makes the same. Without "needs", there is
# no load at the bus.
HOMES = [
    {"roofs": [{"kw": 4.6, "percent": 60}], "needs": True},
    {"roofs": [{"kw": 10, "percent": 50}], "needs": True},
    {"roofs": [{"kw": 10, "percent": 0}], "needs": True},
    {"roofs": [{"kw": 5, "percent": 100}], "needs": True},
    {"roofs": [{"kw": 100, "percent": 60}], "needs": False},
    {"roofs": [{"kw": 3, "percent": 50, "steady": True}], "needs": True},
    # Several share their limits, if they have one.
    {"roofs": [{"kw": 6, "percent": 60}, {"kw": 5, "percent": 40}], "needs": True},
    {"roofs": [{"kw": 6, "percent": 50}, {"kw": 4}], "needs": True},
    {"roofs": [{"kw": 7, "percent": 30}, {"kw": 1, "percent": 80, "steady": True}], "needs": True},
    # What a battery draws comes first too.
    {"roofs": [{"kw": 8, "percent": 70}], "needs": True, "batteries": [{"capacityMwh": 0.01}]},
    {"roofs": [{"kw": 10, "percent": 60}], "needs": True, "batteries": [{"capacityMwh": 0.01, "charging": "solar peak"}]},
    {"roofs": [{"kw": 10, "percent": 50}], "needs": True, "batteries": [{"capacityMwh": 0.0135, "charging": "12:15-13:00"}]},
    {"roofs": [{"kw": 15, "percent": 40}], "needs": True,
     "batteries": [{"capacityMwh": 0.005}, {"capacityMwh": 0.01, "charging": "solar peak"}]},
]


def hold_back(could, allowed, drawn):
    """What several roofs with a limit still feed in, given what each could, what may reach the grid, and what the home draws."""
    together = sum(could)
    too_much = np.clip(together - drawn - allowed, 0, together)
    return [each - too_much * np.divide(each, together, out=np.zeros_like(together), where=together > 0) for each in could]


def made_up_home(number):
    """How much each roof of a home cannot feed in on each day in kWh, for how many hours, and its power in a few quarter hours in kW."""
    home, steps = HOMES[number], np.arange(YEAR)
    drawn = NEEDED_KW * needed_at(steps, number) if home["needs"] else np.zeros(YEAR)
    # Each roof at a home has its own clouds.
    could = [roof["kw"] * (np.ones(YEAR) if roof.get("steady") else made_at(steps, number + 20 * n)) for n, roof in enumerate(home["roofs"])]
    batteries = home.get("batteries", [])
    drawn = drawn + sum((powers for _, powers in charge_all(drawn - sum(could), batteries)), np.zeros(YEAR))
    limited = [n for n, roof in enumerate(home["roofs"]) if "percent" in roof]
    allowed = sum(home["roofs"][n]["kw"] * home["roofs"][n]["percent"] / 100 for n in limited)
    makes = dict(zip(limited, hold_back([could[n] for n in limited], allowed, drawn)))
    expected = []
    for n in limited:
        lost = could[n] - makes[n]
        by_day = lost.reshape(-1, 96).sum(axis=1) * HOURS
        expected.append({"heldBack": rounded(by_day), "hours": float((lost > 1e-12).sum() * HOURS), "powers": rounded(makes[n][::EVERY])})
    return {**home, "batteries": batteries, "expected": expected}


class TurnsDown(Controller):
    """Turns the roof of a home down until pandapower finds no more than the limit at its bus, on all phases together."""

    def __init__(self, net, table, roof, most_mw):
        super().__init__(net)
        row = net[table].loc[roof]
        self.table, self.roof, self.most = table, roof, most_mw
        self.bus, self.mw = row.bus, sum(row[column] for column in row.index if column.startswith("p_") and column.endswith("mw"))
        self.results = "res_bus_3ph" if table.startswith("asymmetric") else "res_bus"

    def too_much(self, net):
        drawn = net[self.results].loc[self.bus]
        return -sum(drawn[column] for column in ("p_mw", "p_a_mw", "p_b_mw", "p_c_mw") if column in drawn.index) - self.most

    def is_converged(self, net):
        return self.too_much(net) < 1e-13 or net[self.table].at[self.roof, "scaling"] <= 0

    def control_step(self, net):
        net[self.table].at[self.roof, "scaling"] = max(0, net[self.table].at[self.roof, "scaling"] - self.too_much(net) / self.mw)


def limit_of(number):
    """Different ones at six of seven homes."""
    return [60, 50, None, 30, 70, 0, 40][number % 7]


def in_pandapower(net, shares, on_phases, roofs, limits):
    """What sums up each step: voltages, loadings, the power from the grid and lost, and how much of its power each roof still feeds in."""
    net.sn_mva = 0.001  # As in single_phase.py, for more precise results.
    for number, most_mw in limits.items():
        TurnsDown(net, roofs, number, most_mw)

    def solve(net, **_):
        if on_phases:
            runpp_3ph(net, tolerance_mva=1e-10, max_iteration=100, trafo_model="t")
        else:
            pp.runpp(net, tolerance_mva=1e-10, trafo_model="t", calculate_voltage_angles=True, numba=False)

    seen = {"vm": [], "transformers": [], "supplied": [], "lost": [], "shares": []}
    for step in range(len(shares[roofs])):
        for table, share in shares.items():
            net[table]["scaling"] = share[step]
        run_control(net, {**ctrl_variables_default(net), "run": solve})
        tables = [net[name + ("_3ph" if on_phases else "")] for name in ("res_line", "res_trafo", "res_ext_grid")]
        columns = ["a", "b", "c"] if on_phases else [""]
        lost = [found[[f"pl_{each}_mw".replace("__", "_") for each in columns]].to_numpy().sum() for found in tables[:2]]
        seen["vm"].append((net.res_bus_3ph[["vm_a_pu", "vm_b_pu", "vm_c_pu"]] if on_phases else net.res_bus[["vm_pu"]]).to_numpy())
        seen["supplied"].append(tables[2][[f"p_{each}_mw".replace("__", "_") for each in columns]].to_numpy().sum())
        seen["transformers"].append(tables[1].loading_percent.to_numpy())
        seen["lost"].append(sum(lost))
        seen["shares"].append(net[roofs].scaling.to_numpy().copy())
    return {key: np.array(rows) for key, rows in seen.items()}


def calculate(program, on_phases):
    """What sums up the results of a program for the village. The first quarter hour of some stands for all of them."""
    net, shares, batteries = village_with_batteries(on_phases)
    roofs, every = ("asymmetric_sgen" if on_phases else "sgen"), EVERY if program == "pandapower" else 1
    shares = {table: share[::every] for table, share in shares.items()}

    def mw_of(table):
        rows = net[table]
        return rows.p_mw.to_numpy() if "p_mw" in rows else rows[["p_a_mw", "p_b_mw", "p_c_mw"]].sum(axis=1).to_numpy()

    size = mw_of(roofs)
    percents = [limit_of(n) for n in range(len(size))]
    most = {n: size[n] * percent / 100 for n, percent in enumerate(percents) if percent is not None}
    could = shares[roofs] * size
    if program == "pandapower":
        solve, options = in_pandapower, (roofs, most)
    else:
        # Here, all of it has to be known before.
        drawn = {bus: np.zeros(len(could)) for bus in net[roofs].bus}
        for table in set(shares) - {roofs}:
            for n, (bus, mw) in enumerate(zip(net[table].bus, mw_of(table))):
                drawn[bus] = drawn[bus] + mw * shares[table][:, n]
        left = np.column_stack([hold_back([could[:, n]], most[n], drawn[bus])[0] if n in most else could[:, n] for n, bus in enumerate(net[roofs].bus)])
        solve, options, shares = in_power_grid_model, (), {**shares, roofs: left / size}
    with ProcessPoolExecutor(8) as pool:
        parts = [{table: share[part] for table, share in shares.items()} for part in np.array_split(np.arange(len(could)), 24)]
        found = list(pool.map(solve, *zip(*[(net, part, on_phases, *options) for part in parts])))
    seen = {key: np.concatenate([part[key] for part in found]) for key in found[0]}
    left = seen["shares"] * size if "shares" in seen else left
    hours = np.minimum(every, YEAR - np.arange(0, YEAR, every)) * HOURS
    power = (shares["storage"] if "storage" in shares else shares["asymmetric_load"][:, -len(batteries):])
    flows = [np.maximum(seen["supplied"], 0), np.maximum(-seen["supplied"], 0), seen["lost"],
             np.maximum(power, 0).sum(axis=1), np.maximum(-power, 0).sum(axis=1), (could - left).sum(axis=1)]
    expected = {
        "buses": [list(row) for row in zip(seen["vm"].min(axis=(0, 2)).tolist(), seen["vm"].max(axis=(0, 2)).tolist())],
        **{key: seen[key].max(axis=0).tolist() for key in ("lines", "transformers") if key in seen},
        "energy": [float(each @ hours) for each in flows],
    }
    name = f"{program}, {'on phases' if on_phases else 'all phases the same'}"
    held = int(((could - left) > 1e-12).any(axis=1).sum())
    print(f"village in {name}: {len(could):,} quarter hours, {held:,} with a roof held back, {[round(each, 2) for each in expected['energy']]} MWh", flush=True)
    return {"name": name, "onPhases": on_phases, "every": every, "transformerModel": "t" if program == "pandapower" else "pi",
            "percents": percents, "batteries": batteries, "expected": compact(expected)}


def measured_home(home_kw, south, case):
    """What its roof still feeds in, in kW."""
    could = case["solarMw"] * 1000 * south
    drawn = home_kw + sum((powers for _, powers in charge_all(home_kw - could, case["batteries"])), np.zeros(YEAR))
    return hold_back([could], case["solarMw"] * 1000 * case["percent"] / 100, drawn)[0]


def save_more():
    """Writes what all homes need and what all their roofs still feed in, in every quarter hour, one after the other, as 8 bytes each."""
    MORE.mkdir(exist_ok=True)
    homes, south = measured_homes()
    cases = [{"home": n, "solarMw": [0.0046, 0.0073, 0.01][n % 3], "percent": percent, "batteries": batteries}
             for percent, batteries in ((60, []), (50, []), (60, [{"capacityMwh": 0.01}]), (60, [{"capacityMwh": 0.01, "charging": "solar peak"}]))
             for n in range(len(homes))]
    with ProcessPoolExecutor(14) as pool:
        found = list(pool.map(measured_home, [homes[case["home"]] for case in cases], [south] * len(cases), cases))
    homes.tofile(MORE / "homes.f64")
    south.tofile(MORE / "south.f64")
    np.array(found).tofile(MORE / "powers.f64")
    print(f"{len(homes)} measured homes, {len(cases)} cases")
    (MORE / "cases.json").write_text(json.dumps(cases))


def main(what):
    if what == ["more"]:
        return save_more()
    with ProcessPoolExecutor(8) as pool:
        homes = list(pool.map(made_up_home, range(len(HOMES))))
    print("held back at home:", [[round(sum(roof["heldBack"])) for roof in home["expected"]] for home in homes], "kWh")
    grids = [calculate(program, on_phases) for program in ("pandapower", "power-grid-model") for on_phases in (False, True)]
    parts = {"homes": homes, "villages": grids}
    lines = ",\n".join(f'"{name}": [\n' + ",\n".join(map(json.dumps, rows)) + "\n]" for name, rows in parts.items())
    (OUT.parent / "feed-in.json").write_text("{\n" + lines + "\n}\n")
    return None


if __name__ == "__main__":
    main(sys.argv[1:])
