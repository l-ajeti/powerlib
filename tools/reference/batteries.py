"""What home batteries do over a year, worked out in another way than in powerlib, and what that means for a village.

    batteries.py          made-up homes and the village, for the tests
    batteries.py more     the 26 measured homes behind the built-in year, for npm run bench. It needs the same files as profiles.py

powerlib goes from step to step with the power of a battery. Here, its content comes first: it changes by what the home can spare
or needs, and is cut off where the battery would be empty or full. The power follows from that.

With "solar peak", a battery only takes what is above a level. Halving an interval finds the lowest one at which nothing gets cut
off. Then a linear program looks for something better on every day: any way to charge with a lower highest power into the grid.

The village has the homes, roofs and phases of single_phase.py, and batteries at two thirds of the homes. pandapower calculates
every 97th quarter hour with them, and power-grid-model all of them. The tests have the same formulas for what homes need and make.
"""
import json
import math
import sys
from concurrent.futures import ProcessPoolExecutor
from itertools import accumulate

import numpy as np
import pandapower as pp
from pandapower.pf.runpp_3ph import runpp_3ph
from power_grid_model import ComponentType as Kind, DatasetType, initialize_array
from scipy.optimize import linprog

from generate import OUT
from independent import equipment_of
from profiles import SOURCES
from random_grids import compact
from single_phase import PHASES, as_json, on_one_phase, village

YEAR, DAY, HOURS = 35_040, 96, 0.25
EVERY = 97
MORE = SOURCES.parent / "batteries"

# Made-up homes: the highest power of the roof, and the batteries. powerlib fills in what they do not say.
HOMES = [
    (4.6, [{"capacityMwh": 0.01}]),
    (10, [{"capacityMwh": 0.01, "charging": "solar peak"}]),
    (4.6, [{"capacityMwh": 0.01, "charging": "00:00-05:00"}]),
    (7, [{"capacityMwh": 0.0077, "snMva": 0.0037, "efficiencyPercent": 80, "charging": "solar peak"}]),
    (7, [{"capacityMwh": 0.0135, "snMva": 0.0046, "efficiencyPercent": 95, "charging": "22:30-06:00"}]),
    # One that only charges slowly, and one that hardly ever gets full.
    (12, [{"capacityMwh": 0.006, "snMva": 0.0008, "charging": "solar peak"}]),
    (5, [{"capacityMwh": 0.04, "snMva": 0.004, "efficiencyPercent": 100, "charging": "solar peak"}]),
    # Several at one home take turns, and equal ones share what is there.
    (15, [{"capacityMwh": 0.005}, {"capacityMwh": 0.01, "charging": "solar peak"}, {"capacityMwh": 0.003, "charging": "12:15-13:00"}]),
    (20, [{"capacityMwh": 0.01, "charging": "solar peak"}, {"capacityMwh": 0.004}, {"capacityMwh": 0.01, "charging": "solar peak"}]),
]
NEEDED_KW = 3


def needed_at(step, number):
    """What a home needs, as a share of its highest power: more in the evening, with quick changes."""
    evening = np.exp(-(((step % DAY * HOURS - 18 - number % 4) / 2) ** 2))
    return 0.15 + 0.55 * evening + 0.15 * (1 + np.sin(1 + number + step * (1.7 + number / 10)))


def made_at(step, number):
    """What a roof makes, as a share of its highest power: more in summer, with clouds."""
    day = step // DAY
    sun = 0.35 - 0.4 * np.cos(2 * math.pi * (day + 10) / 365) - np.cos(2 * math.pi * step / DAY)
    return np.maximum(0, sun) * (0.55 + 0.35 * np.sin(2.4 * day + number) + 0.1 * np.sin(step * (2.3 + number / 7))) / 1.75


class Battery:
    """In kW and kWh."""

    def __init__(self, capacityMwh, snMva=None, efficiencyPercent=90, charging="own solar"):
        self.capacity, self.charging = capacityMwh * 1000, charging
        self.top = self.capacity / 2 if snMva is None else snMva * 1000
        # Half of the losses come up on the way in, and the other half on the way out.
        self.kept = math.sqrt(efficiencyPercent / 100)

    def powers(self, net):
        """What it draws in each quarter hour of a year, for what its home draws without it."""
        go = self.wait_for_peak if self.charging == "solar peak" else self.cut_off
        start = 0
        for _ in range(20):
            contents = go(start, net)
            if contents[-1] == start:
                return self.power_of(start, contents)
            # The year starts with what was left at its end.
            start = contents[-1]
        raise RuntimeError("the content at the end of the year keeps changing")

    def power_of(self, start, contents):
        change = np.diff(contents, prepend=start)
        return np.where(change > 0, change / self.kept, change * self.kept) / HOURS

    def change_of(self, wanted):
        """How much more it would hold after a quarter hour with this power."""
        return np.where(wanted > 0, wanted * self.kept, wanted / self.kept) * HOURS

    def cut_off(self, start, net):
        """The content after each quarter hour if it takes all it can get, in some hours also from the grid."""
        wanted = np.clip(-net, -self.top, self.top)
        if ":" in self.charging:
            first, last = (int(time[:2]) + int(time[3:]) / 60 for time in self.charging.split("-"))
            hour = np.arange(len(net)) % DAY * HOURS
            wanted[(hour >= first) & (hour < last) if first < last else (hour >= first) | (hour < last)] = self.top
        contents = accumulate(self.change_of(wanted).tolist(), lambda held, more: min(max(held + more, 0), self.capacity), initial=start)
        return np.array(list(contents)[1:])

    def wait_for_peak(self, start, net):
        """The same with only the highest part of the solar power of each day."""
        contents = []
        for day in np.split(net, len(net) // DAY):
            contents.append(self.in_a_day(start, day))
            start = contents[-1][-1]
        return np.concatenate(contents)

    def in_a_day(self, start, net):
        """What it holds on a day, or on the rest of one."""
        if len(net) == 0 or self.without_end(start, net, 0).max() <= self.capacity:
            return self.without_end(start, net, 0)
        low, high = 0, -net.min()
        for _ in range(60):
            level = (low + high) / 2
            if self.without_end(start, net, level).max() > self.capacity:
                low = level
            else:
                high = level
        contents = self.without_end(start, net, high)
        # After it was full for the last time, a lower level is enough.
        count = len(net) - contents[::-1].argmax()
        return np.r_[contents[:count], self.in_a_day(contents[count - 1], net[count:])]

    def without_end(self, start, net, level):
        """What it would hold if it took everything above a level and never got full. It gives back what there is."""
        wanted = np.where(net < 0, np.clip(-net - level, 0, self.top), -np.minimum(net, self.top))
        contents = start + np.cumsum(self.change_of(wanted))
        return contents - np.minimum(0, np.minimum.accumulate(contents)) if len(net) else contents

    def lowest_peak(self, start, net):
        """The lowest highest power into the grid on a day, among all ways to use this battery that only serve the home."""
        count = len(net)
        # Unknown are the power into the battery and out of it in each quarter hour, and the highest power into the grid.
        added = np.tril(np.ones((count, count))) * HOURS
        content = np.hstack([added * self.kept, -added / self.kept, np.zeros((count, 1))])
        above = np.hstack([-np.eye(count), np.zeros((count, count)), -np.ones((count, 1))])
        limits = np.r_[np.full(count, self.capacity - start), np.full(count, start), net]
        bounds = [(0, min(self.top, each)) for each in np.maximum(0, np.r_[-net, net])] + [(0, None)]
        return linprog(np.r_[np.zeros(2 * count), 1], np.vstack([content, -content, above]), limits, bounds=bounds).fun


def net_of(number, solar_kw):
    steps = np.arange(YEAR)
    return NEEDED_KW * needed_at(steps, number) - solar_kw * made_at(steps, number)


def charge_all(net, batteries):
    """What every battery of a home sees, and what it does. Equal ones share what is there. Others get what those before them leave over."""
    found = {}
    for battery in batteries:
        kind, count = json.dumps(battery), batteries.count(battery)
        if kind not in found:
            found[kind] = net / count, Battery(**battery).powers(net / count)
            net = net + count * found[kind][1]
    return [found[json.dumps(battery)] for battery in batteries]


def look_for_better(net, battery, powers):
    """How much lower the highest power into the grid could be on any day, in kW."""
    contents = np.cumsum(battery.change_of(powers))
    contents -= contents.min()
    peaks = np.maximum(0, -net - powers).reshape(-1, DAY).max(axis=1)
    return max(peak - battery.lowest_peak(contents[day * DAY - 1], net[day * DAY:(day + 1) * DAY]) for day, peak in enumerate(peaks))


def made_up_home(number):
    """The energy into and out of every battery on each day in kWh, and its power in a few quarter hours in kW."""
    solar_kw, batteries = HOMES[number]
    expected, better = [], []
    for battery, (seen, powers) in zip(batteries, charge_all(net_of(number, solar_kw), batteries)):
        by_day = powers.reshape(-1, DAY)
        expected.append({"charged": np.maximum(0, by_day).sum(axis=1) * HOURS, "discharged": np.maximum(0, -by_day).sum(axis=1) * HOURS,
                         "powers": powers[::EVERY]})
        if battery.get("charging") == "solar peak":
            better.append(look_for_better(seen, Battery(**battery), powers))
    return {"solarMw": solar_kw / 1000, "batteries": batteries, "expected": rounded(expected)}, better


def rounded(value, digits=9):
    if isinstance(value, dict):
        return {key: rounded(item, digits) for key, item in value.items()}
    if isinstance(value, list):
        return [rounded(item, digits) for item in value]
    return [round(number, digits) + 0.0 for number in value.tolist()]


def village_battery(number):
    """Different ones at two of three homes."""
    if number % 3 == 2:
        return None
    return {"capacityMwh": [0.005, 0.01, 0.0135][number % 5 % 3], "charging": ["own solar", "solar peak", "01:00-05:00"][number % 4 % 3]}


def village_with_batteries(on_phases):
    """The village, and the share of the usual power at each quarter hour of a year, for every row of its tables.

    Each battery is on the phase of the roof, as if they shared an inverter. Its usual power is 1 MW, so the share is its power.
    """
    net, steps = village(), np.arange(YEAR)
    net.asymmetric_sgen["scaling"], net.asymmetric_load["scaling"] = 1.0, 0.2
    kinds = {"load": needed_at, "asymmetric_load": needed_at, "asymmetric_sgen": made_at}
    shares = {table: np.stack([net[table].scaling.iloc[n] * share_at(steps, n % 7) for n in range(len(net[table]))], axis=1)
              for table, share_at in kinds.items()}
    at_home = {bus: np.zeros(YEAR) for bus in net.load.bus}
    for table, sign in (("load", 1000), ("asymmetric_load", 1000), ("asymmetric_sgen", -1000)):
        power = net[table].p_mw if table == "load" else net[table][["p_a_mw", "p_b_mw", "p_c_mw"]].sum(axis=1)
        for n, bus in enumerate(net[table].bus):
            at_home[bus] += sign * power.iloc[n] * shares[table][:, n]

    batteries = [(bus, village_battery(n)) for n, bus in enumerate(net.load.bus) if village_battery(n)]
    with ProcessPoolExecutor(8) as pool:
        powers = [powers / 1000 for [(_, powers)] in pool.map(charge_all, *zip(*((at_home[bus], [battery]) for bus, battery in batteries)))]
    phase_at = {row.bus: next(phase for phase, letter in PHASES.items() if row[f"p_{letter}_mw"]) for _, row in net.asymmetric_sgen.iterrows()}
    if on_phases:
        for bus, _ in batteries:
            on_one_phase(net, "load", bus, phase_at[bus], 1)
        shares["asymmetric_load"] = np.column_stack([shares["asymmetric_load"], *powers])
    else:
        for table, create in (("load", pp.create_load), ("sgen", pp.create_sgen)):
            rows = net[f"asymmetric_{table}"]
            for _, row in rows.iterrows():
                create(net, int(row.bus), row.p_a_mw + row.p_b_mw + row.p_c_mw)
            rows.drop(rows.index, inplace=True)
        for bus, battery in batteries:
            pp.create_storage(net, bus, 1, max_e_mwh=battery["capacityMwh"])
        shares = {"load": np.hstack([shares["load"], shares["asymmetric_load"]]), "sgen": shares["asymmetric_sgen"],
                  "storage": np.column_stack(powers)}
    return net, shares, [{"bus": int(bus), **battery} for bus, battery in batteries]


def in_pandapower(net, shares, on_phases):
    """Voltages in per unit, loadings in percent, and the power from the grid and lost in MW. Every array has one row for each step."""
    net.sn_mva = 0.001  # As in single_phase.py, for more precise results.
    seen = {"vm": [], "lines": [], "transformers": [], "supplied": [], "lost": []}
    for step in range(len(next(iter(shares.values())))):
        for table, share in shares.items():
            net[table]["scaling"] = share[step]
        if on_phases:
            runpp_3ph(net, tolerance_mva=1e-10, max_iteration=100, trafo_model="t")
            line, trafo = net.res_line_3ph, net.res_trafo_3ph
            # Its loading leaves out the neutral.
            ka = line[[f"i_{conductor}_{end}_ka" for conductor in "abcn" for end in ("from", "to")]].max(axis=1)
            seen["lines"].append((100 * ka / (net.line.max_i_ka * net.line.df * net.line.parallel)).to_numpy())
            seen["vm"].append(net.res_bus_3ph[["vm_a_pu", "vm_b_pu", "vm_c_pu"]].to_numpy())
            seen["supplied"].append(net.res_ext_grid_3ph[["p_a_mw", "p_b_mw", "p_c_mw"]].to_numpy().sum())
            lost = sum(found[["pl_a_mw", "pl_b_mw", "pl_c_mw"]].to_numpy().sum() for found in (line, trafo))
        else:
            pp.runpp(net, tolerance_mva=1e-10, trafo_model="t", calculate_voltage_angles=True, numba=False)
            line, trafo = net.res_line, net.res_trafo
            seen["lines"].append(line.loading_percent.to_numpy())
            seen["vm"].append(net.res_bus.vm_pu.to_numpy()[:, None])
            seen["supplied"].append(net.res_ext_grid.p_mw.sum())
            lost = line.pl_mw.sum() + trafo.pl_mw.sum()
        seen["transformers"].append(trafo.loading_percent.to_numpy())
        seen["lost"].append(lost)
    return {key: np.array(rows) for key, rows in seen.items()}


def in_power_grid_model(net, shares, on_phases):
    """The same with many steps at once. It counts the loading of a transformer in another way, so that is left out."""
    grid = as_json("village", net)
    if not on_phases:
        grid["loads"] += [{"id": 20_000 + n, "bus": int(bus), "pMw": 1, "qMvar": 0, "scaling": 1, "inService": True}
                          for n, bus in enumerate(net.storage.bus)]
    for item in grid["loads"] + grid["staticGenerators"]:
        item["scaling"] = 1
    share_of = {"loads": [share for table in ("load", "asymmetric_load", "storage") if table in shares for share in shares[table].T],
                "staticGenerators": [share for table in ("sgen", "asymmetric_sgen") if table in shares for share in shares[table].T]}
    equipment, numbers = equipment_of(grid, "pi")
    update = {}
    for table, kinds in (("loads", (Kind.sym_load, Kind.asym_load)), ("staticGenerators", (Kind.sym_gen, Kind.asym_gen))):
        assert len(share_of[table]) == len(numbers[table])
        share = {number: share_of[table][n] for n, item in enumerate(numbers[table].values()) for number in item}
        for kind in kinds:
            rows = equipment.rows.get(kind, [])
            if not rows:
                continue
            values = np.stack([share[row["id"]] for row in rows], axis=1)
            update[kind] = initialize_array(DatasetType.update, kind, values.shape)
            update[kind]["id"] = [row["id"] for row in rows]
            for field in ("p_specified", "q_specified"):
                given = np.array([row[field] for row in rows], dtype=float)
                update[kind][field] = values * given if given.ndim == 1 else values[..., None] * given
    wanted = {Kind.node: ["u_pu"], Kind.source: ["p"], Kind.line: ["loading", "p_from", "p_to"], Kind.transformer: ["p_from", "p_to"]}
    found = equipment.model(grid["frequencyHz"]).calculate_power_flow(
        update_data=update, symmetric=not on_phases, error_tolerance=1e-10, max_iterations=50, output_component_types=wanted)
    nodes, steps = {row["id"]: n for n, row in enumerate(equipment.rows[Kind.node])}, len(share_of["loads"][0])
    lost = sum((found[kind]["p_from"] + found[kind]["p_to"]).reshape(steps, -1).sum(axis=1) for kind in (Kind.line, Kind.transformer))
    vm = found[Kind.node]["u_pu"][:, [nodes[number] for number in numbers["buses"].values()]]
    return {"vm": vm.reshape(steps, len(nodes), -1), "supplied": found[Kind.source]["p"].reshape(steps, -1).sum(axis=1) / 1e6, "lost": lost / 1e6,
            # Without the neutral, which has the highest current on some lines.
            **({} if on_phases else {"lines": found[Kind.line]["loading"] * 100})}


def calculate(program, on_phases):
    """What sums up the results of a program for the village. The first quarter hour of some stands for all of them."""
    solve, every = (in_pandapower, EVERY) if program == "pandapower" else (in_power_grid_model, 1)
    net, shares, batteries = village_with_batteries(on_phases)
    power = shares["storage"] if "storage" in shares else shares["asymmetric_load"][:, -len(batteries):]
    with ProcessPoolExecutor(8) as pool:
        parts = [({table: share[::every][part] for table, share in shares.items()}) for part in
                 np.array_split(np.arange(len(power[::every])), 24)]
        found = list(pool.map(solve, [net] * len(parts), parts, [on_phases] * len(parts)))
    seen = {key: np.concatenate([part[key] for part in found]) for key in found[0]}
    hours = np.minimum(every, YEAR - np.arange(0, YEAR, every)) * HOURS
    power = power[::every]
    flows = [np.maximum(seen["supplied"], 0), np.maximum(-seen["supplied"], 0), seen["lost"],
             np.maximum(power, 0).sum(axis=1), np.maximum(-power, 0).sum(axis=1)]
    expected = {
        "buses": [list(row) for row in zip(seen["vm"].min(axis=(0, 2)).tolist(), seen["vm"].max(axis=(0, 2)).tolist())],
        **{key: seen[key].max(axis=0).tolist() for key in ("lines", "transformers") if key in seen},
        "energy": [float(each @ hours) for each in flows],
    }
    name = f"{program}, {'on phases' if on_phases else 'all phases the same'}"
    print(f"village in {name}: {len(power):,} quarter hours, {[round(each, 2) for each in expected['energy']]} MWh", flush=True)
    return {"name": name, "onPhases": on_phases, "every": every, "transformerModel": "t" if program == "pandapower" else "pi",
            "batteries": batteries, "expected": compact(expected)}


def measured_homes():
    """The homes and a roof facing south from the measurements, in kW by the clock. The roof has one of 1 kW."""
    import profiles
    homes, _, solar = profiles.measured()
    homes = profiles.normal_homes(homes)
    south = profiles.from_utc(solar["SOUTH"] / profiles.PANELS_KW["SOUTH"]).to_numpy()
    return np.array([profiles.from_utc(homes[name]).to_numpy() for name in homes]), np.maximum(0, south)


BATTERIES = [
    {"capacityMwh": 0.01}, {"capacityMwh": 0.01, "charging": "solar peak"}, {"capacityMwh": 0.01, "charging": "00:00-05:00"},
    {"capacityMwh": 0.0077, "snMva": 0.0037, "efficiencyPercent": 85, "charging": "solar peak"},
]


def measured_home(net, battery):
    powers = Battery(**battery).powers(net)
    return powers, [look_for_better(net, Battery(**battery), powers)] if battery.get("charging") == "solar peak" else []


def save_more():
    """Writes what all homes need and what all their batteries do in every quarter hour, one after the other, as 8 bytes each."""
    MORE.mkdir(exist_ok=True)
    homes, south = measured_homes()
    cases = [{"home": n, "solarMw": [0.0046, 0.0073, 0.01][n % 3], "battery": battery} for battery in BATTERIES for n in range(len(homes))]
    with ProcessPoolExecutor(14) as pool:
        nets = [homes[case["home"]] - 1000 * case["solarMw"] * south for case in cases]
        found = list(pool.map(measured_home, nets, [case["battery"] for case in cases]))
    homes.tofile(MORE / "homes.f64")
    south.tofile(MORE / "south.f64")
    np.array([powers for powers, _ in found]).tofile(MORE / "powers.f64")
    better = [each for _, some in found for each in some]
    print(f"{len(homes)} measured homes. {describe(better)}")
    (MORE / "cases.json").write_text(json.dumps({"cases": cases, "better": better}))


def describe(better):
    return (f"On {len(better) * YEAR // DAY:,} days with solar peak, the linear program finds a highest power into the grid that is "
            f"lower by at most {max(better) * 1000:.1g} W.")


def main(what):
    if what == ["more"]:
        return save_more()
    with ProcessPoolExecutor(8) as pool:
        homes, better = zip(*pool.map(made_up_home, range(len(HOMES))))
    better = [each for some in better for each in some]
    print(describe(better))
    assert max(better) < 1e-5, "the linear program has found something better"
    grids = [calculate(program, on_phases) for program in ("pandapower", "power-grid-model") for on_phases in (False, True)]
    parts = {"homes": homes, "villages": grids}
    lines = ",\n".join(f'"{name}": [\n' + ",\n".join(map(json.dumps, rows)) + "\n]" for name, rows in parts.items())
    (OUT.parent / "batteries.json").write_text("{\n" + lines + "\n}\n")
    return None


if __name__ == "__main__":
    main(sys.argv[1:])
