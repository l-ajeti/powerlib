"""Work out the right answers to the questions with pandapower, and save them in answers.json.

Where phases are drawn by chance, power-grid-model does it thousands of times, and pandapower checks a few.

Tables are read from the questions themselves, so that both always hold the same numbers. The grid files are in files/,
and those from MATPOWER in tools/reference/more/matpower/. Without the latter, their answers stay as they are.

To work out only some of them again, name them: npm run answers street-fuse power-station
"""
import json
import logging
import math
import re
import sys
import warnings
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd
import pandapower as pp
from pandapower.control import DiscreteTapControl
from pandapower.shortcircuit import calc_sc
from pandapower.topology import unsupplied_buses
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

warnings.filterwarnings("ignore")
logging.disable(logging.CRITICAL)
HERE = Path(__file__).resolve().parent

# Other ways to calculate that are just as good. Their answers have to count as right too.
FAIR = {
    "pi circuit for transformers": {"transformers": "pi"},
    "loading at the less loaded end of a line": {"line_end": min},
    "pandapower's own resistance for NAYY 4x120 SE, which is too low": {"resistance": "pandapower"},
}
FAIR_FOR_FILES = {
    "pi circuit for transformers": {"transformers": "pi"},
    "loading from the power in MVA, not from the current": {"loading": "power"},
    "generators without reactive limits": {"limits": False},
}
FAIR_FOR_SHORT_CIRCUITS = {
    "a tolerance of 6% for the voltage up to 1 kV": {"tolerance": 6},
}
FAIR_FOR_VERSION_0_4 = {**FAIR_FOR_SHORT_CIRCUITS, "pi circuit for transformers": {"transformers": "pi"}}
FAIR_OVER_TIME = {
    "pi circuit for transformers": {"transformers": "pi"},
    "loading from the power in MVA, not from the current": {"loading": "power"},
    "loading at the less loaded end of a line": {"line_end": min},
    "heat pumps in the other homes": {"first_pump": 1},
}
FAIR_ON_PHASES = {
    "230 V to the neutral for 400 V between the phases, as in the standard": {"to_neutral": 230},
    "chargers in the other homes": {"first_charger": 1},
    "the core of the transformer and the grid behind the supply give way": {"gives_way": True},
}
FAIR_WITH_BATTERIES = {
    "pi circuit for transformers": {"transformers": "pi"},
    "loading from the power in MVA, not from the current": {"loading": "power"},
    "230 V to the neutral for 400 V between the phases, as in the standard": {"to_neutral": 230},
    "batteries in the other homes": {"first_battery": 1},
    "95% of the energy comes back out of a battery": {"efficiency": 95},
    "batteries with the power of a small inverter": {"battery_kw": 4.6},
}
FAIR_WITH_LIMITS = {
    **{name: settings for name, settings in FAIR_WITH_BATTERIES.items() if "to_neutral" not in settings},
    # With batteries in every second home, it also counts who gets them. All other orders are close to one of these.
    "roofs that face south, east and west in turn": {"suns": ["solar south", "solar east", "solar west"]},
    "the same with batteries in the other homes": {"suns": ["solar south", "solar east", "solar west"], "first_battery": 1},
    "roofs that face east, south and west in turn": {"suns": ["solar east", "solar south", "solar west"]},
}
way = {}


# Building grids

def grid(**kv_of):
    """A grid with one bus per name. Spaces in names are written as _."""
    net = pp.create_empty_network(f_hz=50)
    if way.get("resistance") != "pandapower":
        net.std_types["line"]["NAYY 4x120 SE"]["r_ohm_per_km"] = 0.253
    for name, kv in kv_of.items():
        pp.create_bus(net, kv, name=name.replace("_", " "))
    return net


def at(net, name):
    return int(net.bus.index[net.bus.name == name][0])


def supply(net, bus, kv):
    pp.create_ext_grid(net, at(net, bus), vm_pu=kv / net.bus.vn_kv[at(net, bus)])


def line(net, start, end, km, std_type, name=None, circuits=1):
    pp.create_line(net, at(net, start), at(net, end), km, std_type, name=name or f"{start} - {end}", parallel=circuits)


def own_line(net, start, end, km, r, x, c, amps, name=None, circuits=1):
    pp.create_line_from_parameters(net, at(net, start), at(net, end), km, r, x, c, amps / 1000, name=name, parallel=circuits)


def transformer(net, high, low, std_type, tap=0, name=None):
    pp.create_transformer(net, at(net, high), at(net, low), std_type, tap_pos=tap, name=name)


def load(net, bus, mw, cos_phi=None, mvar=None):
    pp.create_load(net, at(net, bus), mw, mw * math.tan(math.acos(cos_phi)) if mvar is None else mvar)


def tables(question):
    """The tab-separated tables of a question, each as a list of rows, by the first word of its header."""
    found, table = {}, None
    for text in (HERE / "questions" / f"{question}.md").read_text().splitlines():
        cells = text.split("\t")
        if len(cells) == 1:
            table = None
        elif table is None:
            table = found.setdefault(cells[0], [])
        else:
            table.append(cells)
    return found


# Reading results

def solve(net, init="dc", **options):
    pp.runpp(
        net, init=init, trafo_model=way.get("transformers", "t"), trafo_loading=way.get("loading", "current"),
        tolerance_mva=1e-8, max_iteration=30, numba=False, **options,
    )


def kv(net, bus):
    return net.res_bus.vm_pu[at(net, bus)] * net.bus.vn_kv[at(net, bus)]


def line_loadings(net):
    ends = net.res_line[["i_from_ka", "i_to_ka"]].agg(way.get("line_end", max), axis=1)
    percent = 100 * ends / (net.line.max_i_ka * net.line.parallel)
    return dict(zip(net.line.name, percent))


def heaviest(loadings):
    name = max(loadings, key=loadings.get)
    return name, loadings[name]


def losses_kw(net):
    return net.res_line.pl_mw.sum() * 1000


def without(net, table, row):
    """The solved grid with one line or transformer out of service."""
    net[table].loc[row, "in_service"] = False
    solve(net)
    net[table].loc[row, "in_service"] = True
    return net


def highest_load(net, mw):
    """Raises the only load from a small one, always starting from the last solution, until there is none any more."""
    ratio = net.load.q_mvar[0] / net.load.p_mw[0]
    step = mw / 20
    highest = 0
    while step > mw * 1e-5:
        net.load.loc[0, ["p_mw", "q_mvar"]] = highest + step, (highest + step) * ratio
        try:
            solve(net, "results" if highest else "dc")
            highest += step
        except pp.LoadflowNotConverged:
            step /= 2
            net.load.loc[0, ["p_mw", "q_mvar"]] = highest, highest * ratio
            solve(net)
    return highest


def boundary(allowed, low, high):
    """The largest value that is still allowed."""
    while high - low > 1e-6 * high:
        middle = (low + high) / 2
        low, high = (middle, high) if allowed(middle) else (low, middle)
    return low


# The questions for practice

def village_voltage():
    net = grid(line=20, busbar=0.4, school=0.4, farm=0.4)
    supply(net, "line", 20)
    transformer(net, "line", "busbar", "0.4 MVA 20/0.4 kV")
    line(net, "busbar", "school", 0.35, "NAYY 4x150 SE", "first")
    line(net, "school", "farm", 0.2, "NAYY 4x150 SE")
    load(net, "school", 0.085, 0.95)
    load(net, "farm", 0.04, 0.9)
    solve(net)
    return {"farmVoltageV": 1000 * kv(net, "farm"), "schoolCableLoadingPercent": line_loadings(net)["first"]}


def car_park_cable():
    for cable in ("NAYY 4x50 SE", "NAYY 4x120 SE", "NAYY 4x150 SE"):
        net = grid(busbar=0.4, car_park=0.4)
        supply(net, "busbar", 0.4)
        line(net, "busbar", "car park", 0.35, cable)
        load(net, "car park", 8 * 0.011, 1)
        solve(net)
        volts = 1000 * kv(net, "car park")
        if volts >= 380 and heaviest(line_loadings(net))[1] <= 100:
            return {"cable": cable, "voltageV": volts}


def barn_solar():
    net = grid(line=20, busbar=0.4, barn=0.4)
    supply(net, "line", 20.2)
    transformer(net, "line", "busbar", "0.25 MVA 20/0.4 kV")
    line(net, "busbar", "barn", 0.6, "NAYY 4x150 SE")
    pp.create_sgen(net, at(net, "barn"), 0)

    def allowed(kw):
        net.sgen.loc[0, "p_mw"] = kw / 1000
        solve(net)
        overloaded = max(net.res_line.loading_percent[0], net.res_trafo.loading_percent[0]) > 100
        return 1000 * kv(net, "barn") <= 420 and not overloaded

    return {"highestKw": boundary(allowed, 0, 250)}


def ring_losses():
    net = grid(Substation=20, Mill=20, Church=20, Harbour=20, Airport=20, Hospital=20)
    supply(net, "Substation", 20.4)
    for start, end, km, mm2 in (
        ("Substation", "Mill", 2.1, 150), ("Mill", "Church", 1.4, 150), ("Church", "Harbour", 3.8, 95),
        ("Harbour", "Airport", 2.6, 95), ("Airport", "Hospital", 1.9, 150), ("Hospital", "Substation", 2.4, 150),
    ):
        line(net, start, end, km, f"NA2XS2Y 1x{mm2} RM/25 12/20 kV")
    for place, kw in (("Mill", 1200), ("Church", 650), ("Harbour", 2100), ("Airport", 1700), ("Hospital", 1500)):
        load(net, place, kw / 1000, 0.97)
    losses = {name: losses_kw(without(net, "line", row)) for row, name in net.line.name.items()}
    best = min(losses, key=losses.get)
    return {"section": best, "lossesKw": losses[best]}


def bakery_typo():
    return {"doubts": "Bakery"}


def tap_position():
    net = grid(node=110, substation=110, busbar=20)
    supply(net, "node", 112)
    line(net, "node", "substation", 45, "243-AL1/39-ST1A 110.0")
    transformer(net, "substation", "busbar", "40 MVA 110/20 kV")
    load(net, "busbar", 32, mvar=11)
    voltages = {}
    for tap in range(-9, 10):
        net.trafo.loc[0, "tap_pos"] = tap
        solve(net)
        voltages[tap] = kv(net, "busbar")
    best = min(voltages, key=lambda tap: abs(voltages[tap] - 20.6))
    return {"position": best, "voltageKv": voltages[best]}


def data_centre():
    net = grid(start=110, site=110)
    supply(net, "start", 110)
    line(net, "start", "site", 62, "243-AL1/39-ST1A 110.0")
    load(net, "site", 180, 0.98)
    highest = highest_load(net, 180)
    return {"possible": highest >= 180, "highestMw": highest}


def regional_grid(question, connection, connection_kv):
    data = tables(question)
    net = grid(**{place: 110 for row in data["Line"] for place in row[1:3]})
    supply(net, connection, connection_kv)
    for name, start, end, km, r, x, c, amps, *circuits in data["Line"]:
        own_line(net, start, end, float(km), float(r), float(x), float(c), float(amps), name, int(*circuits or [1]))
    for place, mw, mvar in data["Load"]:
        load(net, place, float(mw), mvar=float(mvar))
    return net


def regional_table():
    net = regional_grid("regional-table", "Altdorf", 113)
    for place, mw, volts in (("Ebersbach", 60, 111.5), ("Gersthof", 45, 110.8)):
        pp.create_gen(net, at(net, place), mw, vm_pu=volts / 110)
    solve(net)
    name, percent = heaviest(line_loadings(net))
    return {"lossesMw": losses_kw(net) / 1000, "line": name, "loadingPercent": percent}


def transformer_outage():
    net = grid(North_380=380, East_380=380, North=110, East=110, Port=110, Old_Town=110)
    supply(net, "North 380", 390)
    supply(net, "East 380", 390)
    for place in ("North", "North", "East"):
        transformer(net, f"{place} 380", place, "160 MVA 380/110 kV", name=place)
    for start, end, km, circuits in (
        ("North", "Port", 26, 2), ("Port", "East", 22, 2), ("North", "Old Town", 17, 1), ("Old Town", "East", 34, 1),
    ):
        line(net, start, end, km, "305-AL1/39-ST1A 110.0", circuits=circuits)
    for place, mw, mvar in (("North", 24, 7), ("Port", 52, 15), ("Old Town", 38, 11), ("East", 176, 55)):
        load(net, place, mw, mvar=mvar)
    worst = {name: without(net, "trafo", row).res_trafo.loading_percent.max() for row, name in net.trafo.name.items()}
    substation, percent = heaviest(worst)
    return {"substation": substation, "loadingPercent": percent}


def wind_voltage():
    net = grid(substation=110, wind_farm=110)
    supply(net, "substation", 111)
    line(net, "substation", "wind farm", 40, "243-AL1/39-ST1A 110.0")
    pp.create_gen(net, at(net, "wind farm"), 90, vm_pu=113 / 110)
    supplied = {}
    for mw in (90, 9):
        net.gen.loc[0, "p_mw"] = mw
        solve(net)
        supplied[mw] = net.res_gen.q_mvar[0]
    return {"fullPowerMvar": supplied[90], "lightWindMvar": supplied[9]}


# The questions for the final result

def factory_cable():
    net = grid(start=10, factory=10)
    supply(net, "start", 10.3)
    own_line(net, "start", "factory", 3.2, 0.161, 0.11, 406, 358, "cable")
    load(net, "factory", 4.6 * 0.87, 0.87)
    solve(net)
    return {"loadingPercent": line_loadings(net)["cable"], "costPerYear": losses_kw(net) * 8760 * 0.14}


def transformer_size():
    for mva in (0.25, 0.4, 0.63):
        voltages, loadings = {}, {}
        for tap in range(-2, 3):
            net = grid(line=20, busbar=0.4)
            supply(net, "line", 19.8)
            transformer(net, "line", "busbar", f"{mva} MVA 20/0.4 kV", tap)
            load(net, "busbar", 120 * 0.0021 + 45 * 0.0035, 0.96)
            solve(net)
            voltages[tap], loadings[tap] = 1000 * kv(net, "busbar"), net.res_trafo.loading_percent[0]
        best = min(voltages, key=lambda tap: abs(voltages[tap] - 400))
        if loadings[best] <= 80:
            return {"transformerKva": round(1000 * mva), "position": best, "voltageV": voltages[best]}


def heat_pumps():
    def allowed(pumps):
        net = grid(start=0.4, houses=0.4)
        supply(net, "start", 0.4)
        line(net, "start", "houses", 0.28, "94-AL1/15-ST1A 0.4")
        load(net, "houses", 0.0216 + 0.004 * pumps, 0.95)
        solve(net)
        return 1000 * kv(net, "houses") >= 376 and net.res_line.loading_percent[0] <= 100

    return {"heatPumps": next(pumps for pumps in range(100) if not allowed(pumps + 1))}


def feeder_table():
    data = tables("feeder-table")
    net = grid(**{place: 20 for row in data["Cable"] for place in row[1:3]})
    supply(net, "Substation", 20.6)
    for name, start, end, metres, r, x, c, amps in data["Cable"]:
        own_line(net, start, end, float(metres) / 1000, float(r), float(x), float(c) * 1000, float(amps), name)
    for place, kva, cos_phi in data["Station"]:
        load(net, place, float(kva) / 1000 * float(cos_phi), float(cos_phi))
    solve(net)
    lowest = min(net.bus.name, key=lambda place: kv(net, place))
    cable, percent = heaviest(line_loadings(net))
    return {"lowestAt": lowest, "lowestKv": kv(net, lowest), "cable": cable, "loadingPercent": percent}


def day_losses():
    net = grid(busbar=10, village=10)
    supply(net, "busbar", 10.2)
    line(net, "busbar", "village", 6.5, "NA2XS2Y 1x95 RM/25 6/10 kV")
    lost, voltages = 0, []
    for village, sun in ((0.9, 0), (1.4, 0.3), (1.9, 2.4), (1.8, 4.6), (2.6, 0.9), (1.9, 0)):
        net.load.drop(net.load.index, inplace=True)
        net.sgen.drop(net.sgen.index, inplace=True)
        load(net, "village", village, 0.95)
        pp.create_sgen(net, at(net, "village"), sun)
        solve(net)
        lost += 4 * losses_kw(net)
        voltages.append(kv(net, "village"))
    return {"lossesKwh": lost, "highestKv": max(voltages)}


def capacitor_steps():
    for steps in range(1, 9):
        net = grid(node=110, substation=110, busbar=20)
        supply(net, "node", 110)
        line(net, "node", "substation", 38, "184-AL1/30-ST1A 110.0")
        transformer(net, "substation", "busbar", "40 MVA 110/20 kV", tap=-5)
        load(net, "busbar", 29, mvar=15)
        pp.create_shunt(net, at(net, "busbar"), q_mvar=-2.5, step=steps, max_step=8)
        solve(net)
        mw, mvar = net.res_ext_grid.loc[0, ["p_mw", "q_mvar"]]
        if mw / math.hypot(mw, mvar) >= 0.98:
            return {"steps": steps, "cosPhi": mw / math.hypot(mw, mvar)}


def island_city():
    net = grid(start=220, city=220)
    supply(net, "start", 220)
    line(net, "start", "city", 240, "490-AL1/64-ST1A 220.0")
    load(net, "city", 290, 0.97)
    highest = highest_load(net, 290)
    return {"possible": highest >= 290, "highestMw": highest}


def line_outages():
    net = grid(Ahorn=110, Birke=110, Kiefer=110, Linde=110, Eiche=110, Tanne=110)
    supply(net, "Ahorn", 112)
    thick, thin = "243-AL1/39-ST1A 110.0", "184-AL1/30-ST1A 110.0"
    for start, end, km, std_type in (
        ("Ahorn", "Birke", 24, thick), ("Ahorn", "Kiefer", 31, thin), ("Birke", "Kiefer", 17, thin),
        ("Birke", "Linde", 28, thick), ("Kiefer", "Eiche", 22, thin), ("Linde", "Eiche", 15, thin),
        ("Linde", "Tanne", 19, thin), ("Eiche", "Tanne", 26, thin),
    ):
        line(net, start, end, km, std_type)
    for place, mw, mvar in (("Birke", 21, 6), ("Kiefer", 27, 8), ("Linde", 33, 10), ("Eiche", 24, 7), ("Tanne", 38, 12)):
        load(net, place, mw, mvar=mvar)
    pp.create_gen(net, at(net, "Eiche"), 40, vm_pu=1)
    worst = {name: heaviest(line_loadings(without(net, "line", row))) for row, name in net.line.name.items()}
    outage = max(worst, key=lambda name: worst[name][1])
    return {"outage": outage, "line": worst[outage][0], "loadingPercent": worst[outage][1]}


def limit_typo():
    return {"doubts": "N5"}


def phase_shifter():
    for degrees in range(0, 30):
        # With this sign, the transformer pushes power into the southern line.
        net = grid(A=220, B=220, south=220)
        supply(net, "A", 230)
        line(net, "A", "B", 60, "490-AL1/64-ST1A 220.0", "northern")
        line(net, "south", "B", 130, "679-AL1/86-ST1A 220.0")
        pp.create_transformer_from_parameters(net, at(net, "A"), at(net, "south"), 500, 220, 220, 0.25, 12, 0, 0, shift_degree=-degrees)
        load(net, "B", 595, mvar=90)
        solve(net)
        percent = line_loadings(net)["northern"]
        if percent <= 100:
            return {"degrees": degrees, "loadingPercent": percent}


# The questions about grid files

def open_file(name):
    return pp.from_json(str(HERE / "files" / f"{name}.json"))


def load_growth():
    net = open_file("town")
    net.load.scaling *= 1.2
    solve(net)
    lowest = net.bus.name[net.res_bus.vm_pu.idxmin()]
    return {"lowestAt": lowest, "lowestKv": kv(net, lowest), "transformerPercent": net.res_trafo.loading_percent.max()}


def village_solar():
    net = open_file("village")
    net.load.scaling *= 0.1
    pp.create_sgen(net, at(net, "loadbus_3_16"), 0)

    def allowed(kw):
        net.sgen.loc[0, "p_mw"] = kw / 1000
        solve(net)
        loading = max(net.res_line.loading_percent.max(), net.res_trafo.loading_percent.max())
        return 400 * net.res_bus.vm_pu[net.bus.vn_kv < 1].max() <= 412 and loading <= 100

    return {"highestKw": boundary(allowed, 0, 250)}


def cable_fault():
    net = open_file("oberrhein")
    net.line.loc[net.line.name == "Line 39", "in_service"] = False
    good = []
    for row in net.switch.index[~net.switch.closed]:
        net.switch.loc[row, "closed"] = True
        if not net.load.bus.isin(unsupplied_buses(net)).any():
            solve(net)
            name, percent = heaviest(line_loadings(net))
            if max(percent, net.res_trafo.loading_percent.max()) <= 100:
                good.append({"switch": net.switch.name[row], "line": name, "loadingPercent": percent})
        net.switch.loc[row, "closed"] = False
    assert len(good) == 1, good
    return good[0]


def does_not_converge():
    net = open_file("settlement")
    try:
        solve(net)
        raise AssertionError("it does converge")
    except pp.LoadflowNotConverged:
        pass
    # All its neighbours are 35 m long.
    net.line.loc[net.line.name == "Line R4-R5", "length_km"] = 0.035
    solve(net)
    return {"mistake": "Line R4-R5", "voltageV": 1000 * kv(net, "Bus R18")}


def plant_generator():
    net = open_file("region")
    net.sgen.loc[net.sgen.name == "Industry Generator", "in_service"] = False
    plant = net.load.name == "Industry Load"

    def loading(share):
        net.load.loc[plant, "scaling"] = share
        solve(net)
        return net.res_trafo3w.loading_percent[0]

    share = boundary(lambda share: loading(share) <= 100, 0, 1)
    return {"loadingPercent": loading(1), "highestMw": share * net.load.p_mw[plant].iloc[0]}


def coast_line():
    net = open_file("coast")
    net.line.loc[net.line.name == "Kinloch - Port Ellis", "in_service"] = False
    solve(net)
    # The compensator (SVC) holds the voltage. pandapower would let it do so beyond its limits.
    assert 90 < net.res_svc.thyristor_firing_angle_degree[0] < 180
    return {"voltageKv": kv(net, "Port Ellis")}


# The questions about MATPOWER files. They are solved with MATPOWER's equations.

REFERENCE = HERE.parents[1] / "tools" / "reference"
MATPOWER = REFERENCE / "more" / "matpower"
PQ, REF, ISOLATED = 1, 3, 4


def matpower():
    sys.path.insert(0, str(REFERENCE))
    import matpower as equations

    return equations


def settle(case, limits, start=None):
    """The solved case. Generators stay at a reactive limit if they would need more than that to hold their voltage."""
    bus, gen, branch = case["bus"].copy(), case["gen"].copy(), case["branch"]
    if start is not None:
        bus[:, 7:9] = start["bus"][:, 7:9]
    place = {number: row for row, number in enumerate(bus[:, 0])}
    ends = [np.array([place[number] for number in branch[:, end]]) for end in (0, 1)]
    on = branch[:, 10] > 0
    links = coo_matrix((np.ones(on.sum()), (ends[0][on], ends[1][on])), shape=(len(bus), len(bus)))
    part = connected_components(links, directed=False)[1]
    bus[part != part[bus[:, 1] == REF][0], 1] = ISOLATED
    at = np.array([place[number] for number in gen[:, 0]])
    assert len(set(at)) == len(at), "several generators at one bus"
    free = (gen[:, 7] > 0) & (bus[at, 1] == 2)
    held = np.zeros(len(gen)) if start is None else start["held"] * free

    for _ in range(50):
        bus[at[free], 1] = np.where(held[free] != 0, PQ, 2)
        gen[:, 2] = np.select([held > 0, held < 0], [gen[:, 3], gen[:, 4]], 0)
        solution = matpower().solve({**case, "bus": bus, "gen": gen})
        if solution is None:
            return None
        _, v, flows = solution
        assert np.isfinite(v).all()
        size = np.full(len(bus), np.nan)
        size[bus[:, 1] != ISOLATED] = abs(v)
        angle = np.zeros(len(bus))
        angle[bus[:, 1] != ISOLATED] = np.degrees(np.angle(v))
        supplied = bus[:, 3] - bus[:, 5] * size**2
        for end, column in ((0, 1), (1, 3)):
            np.add.at(supplied, ends[end], np.nan_to_num(flows[:, column]))
        above = supplied[at] > gen[:, 3] + 1e-6
        below = supplied[at] < gen[:, 4] - 1e-6
        now = np.where(above, 1, np.where(below, -1, 0))
        # Once at a limit, a generator stays there until that would take its voltage beyond what it is meant to hold.
        now = np.where((held > 0) & (size[at] <= gen[:, 5] + 1e-9), 1, now * (held == 0))
        now = np.where((held < 0) & (size[at] >= gen[:, 5] - 1e-9), -1, now)
        now = now * free
        if not limits or (now == held).all():
            power = np.hypot(flows[:, [0, 2]], flows[:, [1, 3]])
            solved = np.where(np.isnan(size)[:, None], bus[:, 7:9], np.column_stack([size, angle]))
            return {"bus": np.column_stack([bus[:, :7], solved]), "held": held, "power": power, "size": [size[end] for end in ends]}
        held = now
    raise AssertionError("the generators do not settle")


def loadings_of(case, solution, loading):
    """In percent of the limit in MVA, at nominal voltage unless it is compared with the power itself."""
    amount = solution["power"] if loading == "power" else solution["power"] / np.column_stack(solution["size"])
    limit = np.where(case["branch"][:, 5] > 0, case["branch"][:, 5], np.inf)
    return np.nan_to_num(100 * amount.max(axis=1) / limit)


def lines_of(case):
    return [(row, name) for row, name in enumerate(matpower().names_of(case)) if name.startswith("line")]


def switched_off(case, row):
    branch = case["branch"].copy()
    branch[row, 10] = 0
    return {**case, "branch": branch}


def after_losing(task):
    """The heaviest loading without one line, and where it is. None if there is no solution."""
    case, base, row, loading, limits = task
    case = switched_off(case, row)
    solution = settle(case, limits, base)
    if solution is None:
        return None
    percent = loadings_of(case, solution, loading)
    return float(percent.max()), int(percent.argmax())


def worst_failure(case, loading, limits):
    """The line that is worst to lose, what is overloaded then, and how heavily."""
    base = settle(case, limits)
    lines = [(row, name) for row, name in lines_of(case) if case["branch"][row, 10] > 0]
    tasks = [(case, base, row, loading, limits) for row, _ in lines]
    if len(tasks) < 100:
        found = [after_losing(task) for task in tasks]
    else:
        with ProcessPoolExecutor() as workers:
            found = list(workers.map(after_losing, tasks, chunksize=20))
    names = list(matpower().names_of(case))
    (percent, where), outage = max((result, name) for result, (_, name) in zip(found, lines) if result is not None)
    return outage, names[where], percent


@lru_cache
def redispatch(loading, limits):
    case = matpower().read(MATPOWER / "case39.m")
    outage, _, percent = worst_failure(case, loading, limits)
    case = switched_off(case, dict((name, row) for row, name in lines_of(case))[outage])
    plant = case["gen"][:, 0] == 35

    def allowed(mw):
        case["gen"][plant, 1] = mw
        return loadings_of(case, settle(case, limits), loading).max() <= 100

    return {"line": outage, "loadingPercent": percent, "plantMw": boundary(allowed, 0, case["gen"][plant, 1][0])}


def worst_line():
    return redispatch(way.get("loading"), way.get("limits", True))


@lru_cache
def second_failure(loading, limits):
    case = matpower().read(MATPOWER / "case1354pegase.m")
    out = dict((name, row) for row, name in lines_of(case))["line 3205-1644"]
    return dict(zip(["outage", "overloaded", "loadingPercent"], worst_failure(switched_off(case, out), loading, limits)))


def line_maintenance():
    return second_failure(way.get("loading"), way.get("limits", True))


# The questions about short circuits

def strength(net, bus, highest, lowest=None):
    """A grid with its short-circuit power in MVA."""
    pp.create_ext_grid(net, at(net, bus), s_sc_max_mva=highest, rx_max=0.1, s_sc_min_mva=lowest or highest, rx_min=0.1)


def faults(net, fault="3ph", case="max", **options):
    """The currents at all buses, by their names."""
    tolerance = way.get("tolerance", 10)
    calc_sc(net, fault=fault, case=case, ip=True, ith=True, kappa_method="C", lv_tol_percent=tolerance, **options)
    currents = net.res_bus_sc.dropna()
    return currents.set_index(net.bus.name[currents.index])


def withstands(currents, ka, peak_ka, seconds=1):
    """If switchgear for a current of one second can take them."""
    return bool((currents.ikss_ka <= ka) & (currents.ith_ka <= ka / math.sqrt(seconds)) & (currents.ip_ka <= peak_ka))


def closed_ring():
    net = open_file("town")
    net.sgen["k"] = 1.2
    medium = net.bus.vn_kv == 20
    lowest = {}
    for closed in (False, True):
        net.switch.loc[net.switch.name == "S1", "closed"] = closed
        solve(net)
        lowest[closed] = 20_000 * net.res_bus.vm_pu[medium].min()
        worst = faults(net).loc[net.bus.name[medium]].max()
        assert withstands(worst, 7.2, 18) != closed
    return {"voltageGainV": lowest[True] - lowest[False], "possible": False, "peakKa": worst.ip_ka}


def second_transformer():
    net = grid(line=20, busbar=0.4)
    strength(net, "line", 400)
    transformer(net, "line", "busbar", "0.63 MVA 20/0.4 kV")
    transformer(net, "line", "busbar", "0.63 MVA 20/0.4 kV")
    for _, number, kw, cos_phi, efficiency, starting in tables("second-transformer")["Motor"]:
        for _ in range(int(number)):
            pp.create_motor(
                net, at(net, "busbar"), float(kw) / 1000, float(cos_phi), cos_phi_n=float(cos_phi), vn_kv=0.4, rx=0.42,
                efficiency_n_percent=float(efficiency), lrc_pu=float(starting),
            )
    currents = faults(net).loc["busbar"]
    return {"possible": withstands(currents, 35, 73.5), "currentKa": currents.ikss_ka, "peakKa": currents.ip_ka}


def relay_setting():
    net = open_file("oberrhein")
    net.ext_grid["s_sc_min_mva"], net.ext_grid["rx_min"] = 3000.0, 0.1
    net.line["endtemp_degree"] = 160.0
    net.sgen["k"] = 1.2
    currents = faults(net, "2ph", "min").ikss_ka
    lowest = currents[currents.index.isin(net.bus.name[net.bus.vn_kv == 20])]
    return {"noticed": bool(lowest.min() >= 1.3), "lowestKa": lowest.min(), "at": lowest.idxmin()}


def to_earth(kv, c, z1, z0):
    """The current from one phase to earth in kA, by hand. pandapower has known errors there."""
    return math.sqrt(3) * c * kv / abs(2 * z1 + z0)


def end_of_cable(mva, station, cable, km):
    """The lowest currents at the end of a 0.4 kV cable at 80 °C in A: between two phases, and from one phase to earth."""
    net = grid(line=20, busbar=0.4, end=0.4)
    strength(net, "line", mva)
    transformer(net, "line", "busbar", station)
    line(net, "busbar", "end", km, cable)
    net.line["endtemp_degree"] = 80.0
    between, usual = [faults(net, fault, "min").loc["end"] for fault in ("2ph", "3ph")]
    # To earth, there is only the transformer, thanks to its delta winding, and the cable. The current flows back through a
    # fourth core that is as thick as the others.
    transformer_data, cable_data = net.trafo.iloc[0], net.line.iloc[0]
    vk, vkr = transformer_data.vk_percent, transformer_data.vkr_percent
    z0 = 0.4**2 / transformer_data.sn_mva / 100 * complex(vkr, 0.95 * math.sqrt(vk**2 - vkr**2))
    z0 += 4 * km * complex(cable_data.r_ohm_per_km * (1 + 0.004 * (80 - 20)), cable_data.x_ohm_per_km)
    c = 0.95 if way.get("tolerance") == 6 else 0.9
    return 1000 * between.ikss_ka, 1000 * to_earth(0.4, c, complex(usual.rk_ohm, usual.xk_ohm), z0)


def street_fuse():
    between, earth = end_of_cable(200, "0.4 MVA 20/0.4 kV", "NAYY 4x150 SE", 0.32)
    return {"betweenPhasesA": between, "inTime": bool(min(between, earth) >= 1650)}


def power_station():
    net = grid(busbar=110, terminals=15.75)
    strength(net, "busbar", 4500)
    own = pp.create_transformer_from_parameters(
        net, at(net, "busbar"), at(net, "terminals"), 160, 120, 15.75, 0.3, 13, 0, 0, oltc=True, power_station_unit=True,
    )
    pp.create_gen(
        net, at(net, "terminals"), 120, sn_mva=150, vn_kv=15.75, cos_phi=0.85, xdss_pu=0.17, rdss_ohm=0.0025, pg_percent=0,
        power_station_trafo=own,
    )
    # pandapower wants the faults on each side of such a transformer one by one.
    busbar, terminals = [faults(net, bus=[at(net, name)]).ikss_ka[name] for name in ("busbar", "terminals")]
    return {"busbarKa": busbar, "terminalsKa": terminals}


def backup_protection():
    net = grid(substation=110, farm=110)
    strength(net, "substation", 4200)
    line(net, "substation", "farm", 9, "305-AL1/39-ST1A 110.0")
    pp.create_sgen(net, at(net, "farm"), 180, sn_mva=180, k=1.1)
    currents = faults(net, tk_s=2).loc["substation"]
    return {
        "possible": withstands(currents, 31.5, 80, seconds=2), "currentKa": currents.ikss_ka, "limitKa": 31.5 / math.sqrt(2),
    }


def busbar_renewal():
    # The file says how strong the grid is, but nothing about the generator.
    net = open_file("region")
    assert net.ext_grid.s_sc_max_mva.notna().all() and list(net.gen.name) == ["Gas turbine"]
    assert not {"sn_mva", "xdss_pu"} & set(net.gen.columns[net.gen.notna().any()])
    return {"currentKa": None, "peakKa": None}


def used_switchgear():
    def possible(mva):
        net = grid(grid=110, substation=110, busbar=20)
        strength(net, "grid", mva)
        line(net, "grid", "substation", 0.3, "243-AL1/39-ST1A 110.0")
        transformer(net, "substation", "busbar", "40 MVA 110/20 kV")
        return withstands(faults(net).loc["substation"], 25, 62.5)

    # It depends on how strong the grid is, and both of these are common.
    assert possible(3000) and not possible(8000)
    return {"possible": None, "currentKa": None}


# The questions about what came with version 0.4

def longest_cable():
    return {"metres": 1000 * boundary(lambda km: min(end_of_cable(250, "0.63 MVA 20/0.4 kV", "NAYY 4x50 SE", km)) >= 715, 0, 1)}


def of_transformer(mva, vk, vkr, kv):
    """Its impedance in ohms, with the correction of the standard: usually, and for currents to earth."""
    x = math.sqrt(vk**2 - vkr**2) / 100
    ohms = 0.95 * 1.1 / (1 + 0.6 * x) * kv**2 / mva
    return ohms * complex(vkr / 100, x), ohms * complex(vkr / 100, 0.95 * x)


def with_effects(ka, z):
    """A fault close to the grid, with its peak and its heat over 1 s."""
    kappa = 1.02 + 0.98 * math.exp(-3 * z.real / z.imag)
    decay = math.log(kappa - 1)
    m = (math.exp(4 * 50 * decay) - 1) / (2 * 50 * decay)
    return pd.Series({"ikss_ka": ka, "ith_ka": ka * math.sqrt(m + 1), "ip_ka": kappa * math.sqrt(2) * ka})


def star_points():
    # The transformers feed nothing between phases, but they are a way to earth.
    z1 = 1.1 * 110 / math.sqrt(3) / 22 * complex(0.1, 1) / abs(complex(0.1, 1))
    z0_of_grid = z1 / abs(z1) * (math.sqrt(3) * 1.1 * 110 / 23.2 - 2 * abs(z1))
    _, z0 = of_transformer(100, 14, 0.3, 110)
    found = [with_effects(to_earth(110, 1.1, z1, 1 / (1 / z0_of_grid + number / z0)), z1) for number in (0, 1, 2)]
    assert math.isclose(found[0].ikss_ka, 23.2) and withstands(with_effects(22, z1), 25, 63)
    return {"both": withstands(found[2], 25, 63), "one": withstands(found[1], 25, 63), "highestKa": found[2].ikss_ka}


def new_connection():
    net = grid(substation=110, busbar=20)
    strength(net, "substation", 4200)
    for _ in range(2):
        transformer(net, "substation", "busbar", "40 MVA 110/20 kV")
    currents = faults(net).loc["substation"]
    assert withstands(currents, 25, 62.5)

    def possible(x0_to_x1):
        z1 = complex(currents.rk_ohm, currents.xk_ohm)
        station = net.trafo.iloc[0]
        _, z0 = of_transformer(station.sn_mva, station.vk_percent, station.vkr_percent, 110)
        z0 = 1 / (1 / (x0_to_x1 * z1) + 2 / z0)
        return withstands(with_effects(to_earth(110, 1.1, z1, z0), z1), 25, 62.5)

    # It depends on how the star points of the 110 kV grid are earthed, and both of these are common.
    assert possible(2) and not possible(0.6)
    return {"possible": None, "betweenPhasesKa": currents.ikss_ka}


def earthing_resistor():
    net = open_file("oberrhein")
    net.ext_grid["s_sc_min_mva"], net.ext_grid["rx_min"] = 3000.0, 0.1
    net.line["endtemp_degree"] = 80.0
    usual = faults(net, "3ph", "min")
    # The way to earth: every cable and line with its capacitance, and both earthing transformers. The current cannot get
    # past the delta windings to the 110 kV grid. A line with an open switch ends at a node of its own.
    opened = net.switch[~net.switch.closed]
    assert set(opened.et) == {"l"} and net.line.in_service.all() and (net.line.parallel == 1).all()
    nodes = list(net.bus.index[net.bus.vn_kv == 20]) + list(zip(opened.bus, opened.element))
    place = {node: i for i, node in enumerate(nodes)}
    admittance = np.zeros((len(nodes), len(nodes)), complex)
    for item in net.line.itertuples():
        ends = [place.get((bus, item.Index), place[bus]) for bus in (item.from_bus, item.to_bus)]
        series = 1 / (item.length_km * complex(0.8 * (1 + 0.004 * (80 - 20)), 1.2))
        # A cable has as much to earth as between its phases, and an overhead line about half of it.
        nanofarad = item.length_km * item.c_nf_per_km * (1 if item.c_nf_per_km > 50 else 0.5)
        admittance[np.ix_(ends, ends)] += np.array([[1, -1], [-1, 1]]) * series + np.eye(2) * 1j * math.pi * 50 * nanofarad * 1e-9
    for bus in ("Bus 19", "Bus 178"):
        admittance[(place[at(net, bus)],) * 2] += 1 / complex(3 * 25, 12)
    z0 = np.linalg.inv(admittance).diagonal()
    amps = {}
    for bus in net.bus.index[net.bus.vn_kv == 20]:
        name = net.bus.name[bus]
        z1 = complex(usual.rk_ohm[name], usual.xk_ohm[name])
        amps[name] = 1000 * to_earth(20, 1.0, z1, z0[place[bus]])
    lowest = min(amps, key=amps.get)
    return {"noticed": bool(amps[lowest] >= 400), "lowestA": amps[lowest], "at": lowest}


def transformer_failure():
    net = grid(high=110, busbar=20)
    supply(net, "high", 108.5)
    for _ in range(2):
        transformer(net, "high", "busbar", "40 MVA 110/20 kV")
    load(net, "busbar", 38, mvar=14)
    for index in net.trafo.index:
        DiscreteTapControl(net, index, 20.2 / 20, 20.6 / 20, side="lv")
    solve(net, run_control=True)
    net.trafo.loc[1, "in_service"] = False
    found = {}
    for when, moves in (("atOnceKv", False), ("laterKv", True)):
        solve(net, run_control=moves)
        found[when] = kv(net, "busbar")
    return found


def turbine_choice():
    in_numbers = {turbine: [float(number) for number in re.findall(r"[\d.]+", text)] for turbine, _, text in tables("turbine-choice")["Turbine"]}
    (starting,), (highest, kappa), (share,) = (in_numbers[turbine] for turbine in "ABC")
    machine = {"k": 0, "current_source": False, "rx": 0.1}
    currents = {}
    for turbine, data in {
        "A": {**machine, "generator_type": "async", "lrc_pu": starting},
        "B": {**machine, "generator_type": "async_doubly_fed", "max_ik_ka": 8 * highest, "kappa": kappa},
        "C": {"k": share},
    }.items():
        net = grid(switchgear=20, farm=20)
        strength(net, "switchgear", 350)
        line(net, "switchgear", "farm", 4, "NA2XS2Y 1x240 RM/25 12/20 kV")
        pp.create_sgen(net, at(net, "farm"), 8 * 2, sn_mva=8 * 2, **data)
        currents[turbine] = faults(net).loc["switchgear"]
    return {**{turbine: withstands(found, 12.5, 31.5) for turbine, found in currents.items()}, "highestKa": currents["A"].ikss_ka}


def heaters():
    net = grid(line=20, station=0.4, campsite=0.4)
    supply(net, "line", 20)
    transformer(net, "line", "station", "0.25 MVA 20/0.4 kV")
    line(net, "station", "campsite", 0.4, "NAYY 4x150 SE")
    # Heaters are resistors. They share a load with the kitchen, because pandapower mixes up the shares of two at one bus.
    load(net, "campsite", 0.09 + 0.025, mvar=0)
    net.load["const_z_p_percent"] = 100 * 0.09 / (0.09 + 0.025)
    solve(net)
    volts = 1000 * kv(net, "campsite")
    return {"voltageV": volts, "heatersKw": 90 * (volts / 400) ** 2}


# The questions about a day or a year

BUILT_IN = HERE.parents[1] / "src/profiles/germany-2019-values.ts"
QUARTERS = pd.date_range("2019-01-01", periods=35_040, freq="15min")


@lru_cache
def built_in(name):
    """The values that come with powerlib, for every quarter hour of a year."""
    if name == "solar":
        return sum(built_in(f"solar {side}") for side in ("south", "east", "west")) / 3
    code = BUILT_IN.read_text()
    letters = json.loads(re.search('LEVELS = (".*");', code)[1])
    lowest, highest, packed = re.search(rf'"?{name}"?: {{\s+lowest: (.*), highest: (.*),\s+levels: (".*"),', code).groups()
    levels = np.array([letters.index(letter) for letter in json.loads(packed)])
    return float(lowest) + (float(highest) - float(lowest)) * levels / (len(letters) - 1)


def in_mw(name, mwh):
    """The same for something that needs this much energy in a year."""
    return built_in(name) / built_in(name).sum() * mwh * 4


def busiest_month(quarters):
    return QUARTERS[quarters].month_name().value_counts().idxmax()


def behind_a_line(net, mw, mvar):
    """Voltage in kV, loading in % and losses in MW for many loads at the end of the only line. There is a formula for this.

    pandapower takes minutes for a year, so it only checks a few of them.
    """
    data, volts = net.line.iloc[0], kv(net, net.bus.name[net.line.from_bus[0]])
    z = complex(data.r_ohm_per_km, data.x_ohm_per_km) * data.length_km / data.parallel
    y = 2j * math.pi * net.f_hz * data.c_nf_per_km * 1e-9 * data.length_km * data.parallel / 2
    seen, power = z / (1 + z * y), np.asarray(mw) - 1j * np.asarray(mvar)
    middle = (volts / abs(1 + z * y)) ** 2 / 2 - (seen * power).real
    end = np.sqrt(middle + np.sqrt(middle**2 - abs(seen * power) ** 2))
    start = (end + seen * power / end) * (1 + z * y)
    through = (start - end) / z
    ends = np.array([abs(through + start * y), abs(through - end * y)]) / math.sqrt(3)
    loading = 100 * (ends.min(axis=0) if way.get("line_end") is min else ends.max(axis=0)) / (data.max_i_ka * data.parallel)
    losses = abs(through) ** 2 * z.real
    for i in {0, int(np.argmax(loading)), *range(0, len(end), len(end) // 9)}:
        net.load.loc[0, ["p_mw", "q_mvar"]] = np.asarray(mw)[i], np.asarray(mvar)[i]
        solve(net)
        found = [kv(net, net.bus.name[net.line.to_bus[0]]), heaviest(line_loadings(net))[1], losses_kw(net) / 1000]
        assert np.allclose(found, [end[i], loading[i], losses[i]], rtol=1e-5, atol=1e-9), (found, end[i], loading[i], losses[i])
    return end, loading, losses


def village_year():
    net = open_file("village")
    homes, buses = net.load.index, list(net.load.bus)
    kvar_per_kw = net.load.q_mvar / net.load.p_mw
    pumps = [pp.create_load(net, bus, 0) for bus in buses[way.get("first_pump", 0) :: 2]]
    for bus in buses:
        pp.create_sgen(net, bus, 0)
    home, pump, sun = in_mw("home", 3), in_mw("heat pump", 4), 0.01 * built_in("solar")
    fed_in = len(homes) * (sun - home) - len(pumps) * pump
    # Most is overloaded when most is fed in. Even in the coldest hour, the loads are far smaller than that.
    assert -fed_in.min() < 0.4 * fed_in.max()
    overloaded, highest, loading = [], 0, 0
    for quarter in np.argsort(-fed_in)[:500]:
        net.load.loc[homes, "p_mw"], net.load.loc[pumps, "p_mw"] = home[quarter], pump[quarter]
        net.load.loc[homes, "q_mvar"], net.sgen["p_mw"] = home[quarter] * kvar_per_kw, sun[quarter]
        solve(net)
        loading = net.res_trafo.loading_percent[0]
        highest = max(highest, net.res_bus.vm_pu[net.bus.vn_kv < 1].max())
        overloaded += [quarter] if loading > 100 else []
    assert loading < 98
    return {"hours": len(overloaded) / 4, "month": busiest_month(overloaded), "highestV": 400 * highest}


def cold_store():
    used, made = pd.read_csv(HERE / "files/cold-store.csv", sep=";", decimal=",").dropna().iloc[:, 1:].to_numpy().T * 4 / 1000
    net = grid(station=0.4, store=0.4)
    supply(net, "station", 0.4)
    line(net, "station", "store", 0.3, "NAYY 4x150 SE")
    load(net, "store", 0, mvar=0)
    solve(net)
    volts, loading, losses = behind_a_line(net, used - made, used * math.tan(math.acos(0.95)))
    return {"hours": (loading > 80).sum() / 4, "lowestV": 1000 * volts.min(), "lossesKwh": 1000 * losses.sum() / 4}


def school_day():
    def of_the_day(panels):
        """Losses in kWh, voltage in the sports hall and highest loading for every hour."""
        found = []
        for _, school, hall, sun in tables("school-day")["Hour"]:
            net = grid(line=20, station=0.4, school=0.4, hall=0.4)
            supply(net, "line", 20.2)
            transformer(net, "line", "station", "0.25 MVA 20/0.4 kV")
            line(net, "station", "school", 0.24, "NAYY 4x150 SE")
            line(net, "school", "hall", 0.16, "NAYY 4x150 SE")
            load(net, "school", float(school) / 1000, 1)
            load(net, "hall", (float(hall) - panels * float(sun)) / 1000, 1)
            solve(net)
            loading = max(heaviest(line_loadings(net))[1], net.res_trafo.loading_percent[0])
            found.append([losses_kw(net) + 1000 * net.res_trafo.pl_mw[0], 1000 * kv(net, "hall"), loading])
        return np.array(found).T

    losses, volts, _ = of_the_day(1)
    _, _, loading = of_the_day(3)
    return {"lossesKwh": losses.sum(), "hour": int(volts.argmax()), "highestV": volts.max(), "hoursOverloaded": int((loading > 100).sum())}


def barn_year():
    # The rehearsal runs this file in a sandbox without the others, so only this question needs them.
    sys.path.insert(0, str(HERE.parents[1] / "tools/reference"))
    from inverters import Precise, model

    sun = 0.15 * built_in("solar south")
    net = grid(line=20, station=0.4, barn=0.4)
    supply(net, "line", 20.2)
    transformer(net, "line", "station", "0.4 MVA 20/0.4 kV")
    line(net, "station", "barn", 0.45, "NAYY 4x150 SE")
    panels = pp.create_sgen(net, at(net, "barn"), 0, sn_mva=0.165)
    inverter = Precise(net, panels, q_model=model("Q(V)", 0.165))

    def volts(mw, with_curve):
        net.sgen.loc[panels, ["p_mw", "q_mvar"]] = mw, 0
        inverter.p_mw = net.sgen.p_mw.loc[[panels]]
        solve(net, run_control=with_curve)
        return 1000 * kv(net, "barn")

    # The more it feeds in, the higher the voltage. So all quarter hours count in which it feeds in more than what is just allowed.
    hours = [(sun > boundary(lambda mw: volts(mw, with_curve) <= 424, 0, 0.2)).sum() / 4 for with_curve in (False, True)]
    return {"hoursAtCosPhi1": hours[0], "hoursWithCurve": hours[1], "highestV": volts(sun.max(), True)}


def wind_lines():
    needed = 80 * built_in("German load")
    mw, mvar = needed - 300 * built_in("German onshore wind"), needed * math.tan(math.acos(0.95))
    found = []
    for circuits in (2, 1):
        net = grid(grid=110, region=110)
        supply(net, "grid", 112.2)
        line(net, "grid", "region", 35, "243-AL1/39-ST1A 110.0", circuits=circuits)
        load(net, "region", 0, mvar=0)
        solve(net)
        found.append(behind_a_line(net, mw, mvar))
    (_, _, before), (_, loading, losses) = found
    return {"hours": (loading > 100).sum() / 4, "month": busiest_month(loading > 100), "loadingPercent": loading.max(),
            "moreLossesMwh": (losses - before).sum() / 4}


def wallboxes():
    net = grid(station=0.4, homes=0.4)
    supply(net, "station", 0.4)
    line(net, "station", "homes", 0.38, "NAYY 4x50 SE")
    # The values that come with powerlib are averages. In four homes, everything can well run at once.
    load(net, "homes", 4 * (3 + 11 + 4) / 1000, 1)
    solve(net)
    volts = 1000 * kv(net, "homes")
    return {"sure": bool(volts > 360), "lowestV": volts}

# The questions about equipment on a single phase

PHASES = ["L1", "L2", "L3"]


def with_neutral(net):
    """Adds what a current in the neutral meets. All four wires of a NAYY cable are equal, and village transformers are Dyn."""
    for field in ("r", "x"):
        net.line[f"{field}0_ohm_per_km"] = 4 * net.line[f"{field}_ohm_per_km"]
    net.line["c0_nf_per_km"] = net.line.c_nf_per_km
    for column, value in {"vector_group": "Dyn", "vk0_percent": net.trafo.vk_percent, "vkr0_percent": net.trafo.vkr_percent}.items():
        net.trafo[column] = value
    return without_give(net)


def without_give(net):
    """In pandapower, the grid behind the supply and the core of a transformer give way a little. powerlib leaves both out."""
    # The rehearsal runs this file in a sandbox without the others, so only these questions need them.
    sys.path.insert(0, str(HERE.parents[1] / "tools/reference"))
    from single_phase import HOLDS, NO_CORE

    for table, columns in ((net.trafo, NO_CORE), (net.ext_grid, HOLDS)):
        for column, value in columns.items():
            table[column] = value
    return net


def draw(net, buses, mva):
    """What is drawn at each bus on each phase, as complex numbers."""
    net.asymmetric_load.drop(net.asymmetric_load.index, inplace=True)
    for bus, drawn in zip(buses, mva):
        pp.create_asymmetric_load(net, bus, *np.real(drawn), *np.imag(drawn))


def solve_phases(net):
    """Voltages between phase and neutral in V, for every bus and phase."""
    net.sn_mva = 0.001  # Its last steps stop at 3e-8 per unit, so a small base makes them more precise.
    pp.runpp_3ph(net, tolerance_mva=1e-10, max_iteration=100, trafo_model="t")
    return volts_of(net, net.res_bus_3ph[["vm_a_pu", "vm_b_pu", "vm_c_pu"]].to_numpy())


def volts_of(net, pu):
    to_neutral = [way.get("to_neutral", 400 / math.sqrt(3)) if kv == 0.4 else 1000 * kv / math.sqrt(3) for kv in net.bus.vn_kv]
    return pu * np.array(to_neutral)[:, None]


def solve_many(net, buses, mva, checks=3):
    """The same for many cases at once, as complex numbers, and the loading of the transformer on its busiest phase in %.

    power-grid-model takes microseconds for each, and pandapower milliseconds. So pandapower only checks a few of them.
    """
    from independent import equipment_of
    from power_grid_model import ComponentType as Kind, DatasetType, LoadGenType, initialize_array
    from single_phase import as_json

    net.asymmetric_load.drop(net.asymmetric_load.index, inplace=True)
    equipment, numbers = equipment_of(as_json("", net), "pi")
    nothing = dict(type=LoadGenType.const_power, p_specified=[0] * 3, q_specified=[0] * 3)
    loads = [equipment.add(Kind.asym_load, node=numbers["buses"][bus], status=1, **nothing) for bus in buses]
    update = initialize_array(DatasetType.update, Kind.asym_load, mva.shape[:2])
    update["id"], update["p_specified"], update["q_specified"] = loads, 1e6 * mva.real, 1e6 * mva.imag
    found = equipment.model(net.f_hz).calculate_power_flow(
        update_data={Kind.asym_load: update}, symmetric=False, error_tolerance=1e-10, max_iterations=50, threading=8,
        output_component_types={Kind.node: ["u_pu", "u_angle"], Kind.transformer: ["i_from", "i_to"]})
    places = [row["id"] for row in equipment.rows[Kind.node]]
    order = [places.index(numbers["buses"][bus]) for bus in net.bus.index]
    volts = volts_of(net, (found[Kind.node]["u_pu"] * np.exp(1j * found[Kind.node]["u_angle"]))[:, order])
    loading = np.zeros(len(mva))
    if len(net.trafo):
        rated = net.trafo.sn_mva[0] * 1e3 / math.sqrt(3) / net.trafo[["vn_hv_kv", "vn_lv_kv"]].loc[0]
        ends = [found[Kind.transformer][end].max(axis=(1, 2)) / amps for end, amps in zip(("i_from", "i_to"), rated)]
        loading = 100 * np.max(ends, axis=0)
    for case in [int(abs(volts).min(axis=(1, 2)).argmin()), 0, len(mva) // 2][:checks]:
        draw(net, buses, mva[case])
        assert np.allclose(solve_phases(net), abs(volts[case]), rtol=3e-5), (case, solve_phases(net) / abs(volts[case]) - 1)
        assert np.allclose(net.res_trafo_3ph.loading_percent, loading[case], rtol=1e-3), (case, net.res_trafo_3ph, loading[case])
    return volts, loading


def on_phase(numbers, mw):
    """This much on the phase with this number, and nothing on the others."""
    return mw * (np.asarray(numbers)[..., None] == [0, 1, 2])


@lru_cache
def single_cars(hours):
    """What the single cars that come with powerlib draw, as a share of their power, if each charges for this many hours a year."""
    code = BUILT_IN.read_text()
    letters = json.loads(re.search('LEVELS = (".*");', code)[1])
    short = int(re.search(r"ONE_CHARACTER = (\d+);", code)[1])
    cars = []
    for packed in re.findall(r'^  (".*"),$', re.search(r"CARS = \[(.*?)^\]", code, re.DOTALL | re.MULTILINE)[1], re.MULTILINE):
        levels = iter([letters.index(letter) for letter in json.loads(packed)])
        numbers = [level if level < short else short + (level - short) * len(letters) + next(levels) for level in levels]
        needs = np.zeros(len(QUARTERS))
        needs[np.cumsum(numbers[::2])] = numbers[1::2]
        # It charges with full power until it has all that it needs. Two years in a row, because the first one starts with nothing.
        arrived = np.tile(needs * 4 * hours / needs.sum(), 2)
        behind = np.cumsum(arrived - 1)
        waiting = behind - np.minimum(np.minimum.accumulate(behind), 0)
        cars.append((arrived + np.append(0, waiting[:-1]) - waiting)[len(QUARTERS):])
    return np.array(cars)


def village_phases():
    net = with_neutral(open_file("village"))
    homes, kvar_per_kw = list(net.load.bus), (net.load.q_mvar / net.load.p_mw).iloc[0]
    net.load.drop(net.load.index, inplace=True)
    home, sun = in_mw("home", 3.5), 0.0046 * built_in("solar")
    # Voltage and loading are the highest when most is fed in. In 24 draws, these quarter hours gave the same as the whole year.
    quarters = np.argsort(home - sun)[:400]
    home, sun, pick = home[quarters], sun[quarters], np.random.default_rng(1)
    with_charger = np.arange(len(homes))[way.get("first_charger", 0) :: 2]
    cars = 0.0037 * single_cars(2 / 0.0037)[: len(with_charger), quarters].T

    def highest(of_sun, number):
        """The highest voltage in V and the highest loading in %, with each inverter on this phase and the chargers on any."""
        mva = np.repeat(home[:, None, None] * (1 + 1j * kvar_per_kw) / 3, 3, axis=2) - on_phase(of_sun, 1) * sun[:, None, None]
        mva[:, with_charger] += on_phase(pick.integers(3, size=len(with_charger)), 1) * cars[:, :, None]
        volts, loading = solve_many(net, homes, mva, checks=3 if number == 0 else 0)
        return abs(volts[:, net.bus.vn_kv < 1]).max(), loading.max()

    volts, loading = np.array([highest(pick.integers(3, size=len(homes)), number) for number in range(500)]).T
    same, _ = np.array([highest(np.zeros(len(homes)), number) for number in range(50)]).T
    # Then the phases of the chargers hardly matter any more.
    assert np.ptp(same) < 2, same
    return {"highestV": np.quantile(volts, 0.95), "transformerPercent": np.quantile(loading, 0.95), "samePhaseV": same.max()}


def evening_cars():
    homes = [f"home {number}" for number in range(1, 6)]
    net = grid(station=0.4, **{home.replace(" ", "_"): 0.4 for home in homes})
    supply(net, "station", 0.4)
    for start, home, km in zip(["station", *homes], homes, [0.2, *[0.045] * 4]):
        line(net, start, home, km, "NAYY 4x50 SE")
    with_neutral(net)

    def solved(phases):
        mw = np.full((5, 3), 0.0012 / 3)
        for home, phase in phases.items():
            mw[home - 1, PHASES.index(phase)] += 0.0037
        draw(net, [at(net, home) for home in homes], mw)
        return solve_phases(net)

    volts = solved({1: "L1", 2: "L2", 3: "L1", 5: "L1"})[-1]
    amps = 1000 * net.res_line_3ph.i_n_from_ka[0]
    moved = solved({1: "L1", 2: "L2", 3: "L1", 5: "L3"})
    return {"l1V": volts[0], "l2V": volts[1], "l3V": volts[2], "neutralA": amps, "lowestV": moved.min()}


def charger_phase():
    net = open_file("hamlet")
    if not way.get("gives_way"):
        without_give(net)
    lowest = {}
    for phase, letter in zip(PHASES, "abc"):
        charger = pp.create_asymmetric_load(net, at(net, "Home 8"), **{f"p_{letter}_mw": 0.0037})
        lowest[phase] = solve_phases(net)[net.bus.vn_kv < 1].min()
        net.asymmetric_load.drop(charger, inplace=True)
    best = max(lowest, key=lowest.get)
    return {"phase": best, "lowestV": lowest[best], "worstV": min(lowest.values())}


def street_chargers():
    homes = [f"home {number}" for number in range(1, 19)]

    def lowest(cable, phases):
        """The lowest voltage in V if the chargers are on these phases, for many cases."""
        net = grid(line=20, station=0.4, **{home.replace(" ", "_"): 0.4 for home in homes})
        supply(net, "line", 20)
        transformer(net, "line", "station", "0.4 MVA 20/0.4 kV")
        for start, home in zip(["station", *homes], homes):
            line(net, start, home, 0.1 if start == "station" else 0.03, cable)
        mw = 0.0015 / 3 + on_phase(phases, 0.0037)
        volts, _ = solve_many(with_neutral(net), [at(net, home) for home in homes], mw + 0j)
        return abs(volts[:, net.bus.vn_kv < 1]).min(axis=(1, 2))

    by_chance = np.random.default_rng(1).integers(3, size=(20_000, 18))
    thicker = np.quantile(lowest("NAYY 4x150 SE", by_chance), 0.05)
    in_turn = lowest("NAYY 4x120 SE", np.arange(18)[None] % 3)[0]
    return {"thickerCable": bool(thicker >= 207), "thickerCableV": thicker, "inTurn": bool(in_turn >= 207), "inTurnV": in_turn}


def end_of_cable(metres, mva):
    """Voltages between phase and neutral in V at the end of a cable, for many cases."""
    net = grid(station=0.4, end=0.4)
    supply(net, "station", 0.4)
    line(net, "station", "end", metres / 1000, "NAYY 4x50 SE")
    volts, _ = solve_many(with_neutral(net), [at(net, "end")], mva[:, None, :] + 0j)
    return volts[:, 1]


def holiday_park():
    mw = pd.read_csv(HERE / "files/holiday-park.csv").iloc[:, 1:].to_numpy() / 1e6
    volts = end_of_cable(300, mw)
    turn = np.exp(2j * math.pi / 3)
    uneven = abs(volts @ [1, turn**2, turn]) / abs(volts @ [1, turn, turn**2])
    evenly = end_of_cable(300, np.repeat(mw.mean(axis=1, keepdims=True), 3, axis=1))
    return {"lowestV": abs(volts).min(), "hoursBelow": (abs(volts).min(axis=1) < 207).sum() / 4,
            "hoursUneven": (uneven > 0.02).sum() / 4, "evenlyV": abs(evenly).min()}


def sockets():
    # Nobody knows the phases, so all of them can be on the same one.
    volts = abs(end_of_cable(180, 12 * on_phase([0], 0.0023))).min()
    return {"sure": bool(volts >= 207), "lowestV": volts}


# The questions about batteries

def of_a_home(mwh, roof_kw, battery_kwh=None, charging="own solar", battery_kw=None, sun="solar"):
    """What a home draws from the grid in each quarter hour of a year in kW. Below 0 while it feeds in."""
    net = 1000 * in_mw("home", mwh) - roof_kw * built_in(sun)
    if battery_kwh is None:
        return net
    # The rehearsal runs this file in a sandbox without the others, so only these questions need them.
    sys.path.insert(0, str(HERE.parents[1] / "tools/reference"))
    from batteries import Battery

    kw = battery_kw or way.get("battery_kw", battery_kwh / 2)
    return net + Battery(battery_kwh / 1000, kw / 1000, way.get("efficiency", 90), charging).powers(net)


def busiest(net, mva):
    """Solves the grid in the quarter hours in which its loads draw most or feed in most. Voltages and loadings are at their limits then."""
    drawn = mva.sum(axis=1)
    # With a limit, many quarter hours feed in the same. Of those, the ones that need most Mvar come first.
    order = np.lexsort([-drawn.imag, drawn.real.round(9)])
    for quarter in [*order[:60], *order[-60:]]:
        net.load["p_mw"], net.load["q_mvar"] = mva[quarter].real, mva[quarter].imag
        solve(net)
        yield quarter


def highest_loading(net, mva):
    return max(net.res_trafo.loading_percent[0] for _ in busiest(net, mva))


def highest_voltage(net, mva):
    return max(400 * net.res_bus.vm_pu[net.bus.vn_kv < 1].max() for _ in busiest(net, mva))


def energy_back(net, mva):
    """What flows back into the grid in a year in MWh. pandapower takes minutes for all quarter hours, so it only checks a few."""
    from independent import equipment_of
    from power_grid_model import ComponentType as Kind, DatasetType, initialize_array
    from single_phase import as_json

    equipment, _ = equipment_of(as_json("", net), way.get("transformers", "t"))
    update = initialize_array(DatasetType.update, Kind.sym_load, mva.shape)
    update["id"] = [row["id"] for row in equipment.rows[Kind.sym_load]]
    update["p_specified"], update["q_specified"] = 1e6 * mva.real, 1e6 * mva.imag
    found = equipment.model(net.f_hz).calculate_power_flow(
        update_data={Kind.sym_load: update}, error_tolerance=1e-10, max_iterations=50, threading=8, output_component_types={Kind.source: ["p"]})
    drawn = found[Kind.source]["p"][:, 0] / 1e6
    for quarter in range(0, len(mva), 5000):
        net.load["p_mw"], net.load["q_mvar"] = mva[quarter].real, mva[quarter].imag
        solve(net)
        assert np.isclose(net.res_ext_grid.p_mw[0], drawn[quarter], rtol=1e-6), (net.res_ext_grid.p_mw[0], drawn[quarter])
    return np.maximum(0, -drawn).sum() / 4


def village_batteries():
    net = open_file("village")
    ratio = (net.load.q_mvar / net.load.p_mw).to_numpy()
    has_battery = np.arange(len(net.load)) % 2 == way.get("first_battery", 0)

    def at_homes(battery_kwh):
        kw = np.where(has_battery, of_a_home(3.5, 4.6, battery_kwh)[:, None], of_a_home(3.5, 4.6)[:, None])
        return kw / 1000 + 1j * in_mw("home", 3.5)[:, None] * ratio

    before, after = at_homes(None), at_homes(10)
    loading = highest_loading(net, after)
    return {"highestV": highest_voltage(net, after), "transformerPercent": loading,
            "pointsLower": highest_loading(net, before) - loading, "lessBackMwh": energy_back(net, before) - energy_back(net, after)}


def battery_settings():
    net = grid(line=20, estate=0.4)
    supply(net, "line", 20)
    transformer(net, "line", "estate", "0.25 MVA 20/0.4 kV")
    load(net, "estate", 0, 1)
    ways = {"A": "own solar", "B": "solar peak", "C": "00:00-05:00"}
    percent = {name: highest_loading(net, 32 * of_a_home(4, 10, 10, charging)[:, None] / 1000 + 0j) for name, charging in ways.items()}
    return {"setting": min(percent, key=percent.get), **{f"percent{name}": value for name, value in percent.items()}}


def street(count, first_km, std_type):
    """Homes along a cable, one every 30 m, and a transformer of this type."""
    homes = [f"home {number}" for number in range(1, count + 1)]
    net = grid(line=20, station=0.4, **{home.replace(" ", "_"): 0.4 for home in homes})
    supply(net, "line", 20)
    transformer(net, "line", "station", std_type)
    for start, home in zip(["station", *homes], homes):
        line(net, start, home, first_km if start == "station" else 0.03, "NAYY 4x150 SE")
    return net, homes


def cheap_hours():
    net, homes = street(26, 0.12, "0.25 MVA 20/0.4 kV")
    for home in homes:
        load(net, home, 0, 1)

    def lowest(charging):
        """The lowest voltage at the last home in V, and the hour of the day."""
        kw = np.repeat(of_a_home(3.5, 5, 10, charging, battery_kw=5)[:, None], len(homes), axis=1)
        return min((1000 * kv(net, homes[-1]), QUARTERS[quarter].hour) for quarter in busiest(net, kw / 1000 + 0j))

    (volts, hour), (from_roofs, _) = lowest("00:00-05:00"), lowest("own solar")
    return {"lowestV": volts, "hour": hour, "staysWithin": bool(volts >= 360), "fromRoofsV": from_roofs}


def battery_phases():
    net, homes = street(20, 0.1, "0.4 MVA 20/0.4 kV")
    with_neutral(net)
    needed = 1000 * in_mw("home", 3.5)
    phases = np.random.default_rng(1).integers(3, size=(2000, 1, len(homes)))

    def highest(*battery):
        """The highest voltage of a year in V that 95% of the draws stay below."""
        net_kw = of_a_home(3.5, 4.6, *battery)
        # It is highest when much is fed in. In 60 draws, these quarter hours gave the same as thousands of them.
        quarters = np.argsort(net_kw)[:100]
        evenly, inverter = [kw[quarters][:, None, None] / 1000 for kw in (needed / 3, net_kw - needed)]
        mva = (evenly + on_phase(phases, 1) * inverter).reshape(-1, len(homes), 3) + 0j
        volts, _ = solve_many(net, [at(net, home) for home in homes], mva)
        return np.quantile(abs(volts[:, net.bus.vn_kv < 1]).max(axis=(1, 2)).reshape(len(phases), -1).max(axis=1), 0.95)

    before, at_once, sunniest = highest(), highest(10), highest(10, "solar peak")
    return {"withoutV": before, "atOnceV": at_once, "atOnceEnough": bool(at_once <= 253),
            "sunniestV": sunniest, "sunniestEnough": bool(sunniest <= 253)}


def milking():
    def volts(farm_kw, others_kw):
        net = grid(station=0.4, farm=0.4)
        supply(net, "station", 0.4)
        line(net, "station", "farm", 0.42, "NAYY 4x150 SE")
        load(net, "farm", farm_kw / 1000, 0.9)
        load(net, "farm", others_kw / 1000, 1)
        solve(net)
        return 1000 * kv(net, "farm")

    return {"milkingV": volts(75, -40), "milkingWithoutV": volts(75, 0), "noonV": volts(15, 60 - 110), "noonWithoutV": volts(15, -110)}


def estate():
    net = open_file("estate")
    ratio, roofs = (net.load.q_mvar / net.load.p_mw).to_numpy(), 1000 * net.sgen.p_mw.to_numpy()
    # One of them is 1000 times too large.
    sizes, wrong = net.storage.max_e_mwh.to_numpy(), net.storage.name[net.storage.max_e_mwh > 1].item()
    kwh = np.where(sizes < 1, 1000 * sizes, sizes)
    for table in (net.sgen, net.storage):
        table.drop(table.index, inplace=True)
    made = built_in("solar").sum() * roofs.sum()

    def own_use(kw):
        """All solar power that a home does not feed in, in %."""
        return 100 * (1 - np.maximum(0, -kw).sum() / made)

    after = np.column_stack([of_a_home(4.5, *home) for home in zip(roofs, kwh)])
    before = np.column_stack([of_a_home(4.5, roof) for roof in roofs])
    highest = highest_voltage(net, after / 1000 + 1j * in_mw("home", 4.5)[:, None] * ratio)
    return {"ownUsePercent": own_use(after), "withoutPercent": own_use(before), "highestV": highest,
            "doubts": wrong}


# The questions about limits on what roofs feed in

def limited(kw, most_kw):
    """The same if no more than this may flow out at the meter, and how much solar energy is lost because of that in kWh."""
    left = np.maximum(kw, -most_kw)
    return left, (left - kw).sum() / 4


def village_limits():
    net = open_file("village")
    ratio, suns = (net.load.q_mvar / net.load.p_mw).to_numpy(), way.get("suns", ["solar"])

    def with_limit(percent, battery_kwh=None):
        """The highest loading of the transformer in %, and what all roofs together lose in MWh."""
        first = way.get("first_battery", 0)
        homes = [(suns[n % len(suns)], battery_kwh if n % 2 == first else None) for n in range(len(net.load))]
        found = {(sun, kwh): limited(of_a_home(3.5, 10, kwh, "solar peak", sun=sun), 10 * percent / 100) for sun, kwh in set(homes)}
        kw = np.column_stack([found[home][0] for home in homes])
        loading = highest_loading(net, kw / 1000 + 1j * in_mw("home", 3.5)[:, None] * ratio)
        return loading, sum(found[home][1] for home in homes) / 1000

    # No roof ever makes more than its size.
    (without, _), (sixty, lost_60), (fifty, lost_50), (_, with_batteries) = map(with_limit, [100, 60, 50, 60], [None, None, None, 10])
    return {"withoutPercent": without, "percent60": sixty, "percent50": fifty,
            "lost60Mwh": lost_60, "lost50Mwh": lost_50, "lostWithBatteriesMwh": with_batteries}


def highest_limit():
    net = grid(line=20, estate=0.4)
    supply(net, "line", 20)
    transformer(net, "line", "estate", "0.25 MVA 20/0.4 kV")
    load(net, "estate", 0, 1)
    homes, before = 44, of_a_home(4, 10, sun="solar south")

    def loading(kw):
        return highest_loading(net, homes * kw[:, None] / 1000 + 0j)

    found = {percent: limited(before, 10 * percent / 100) for percent in range(5, 101, 5)}
    highest = max(percent for percent, (after, _) in found.items() if loading(after) < 100)
    after, lost = found[highest]
    return {"limitPercent": highest, "transformerPercent": loading(after), "withoutPercent": loading(before),
            "lostPercent": 100 * lost / (10 * built_in("solar south").sum() / 4)}


def one_roof():
    batteries = {"withoutKwh": [], "atOnceKwh": [10], "sunniestKwh": [10, "solar peak"]}
    return {name: limited(of_a_home(4.5, 10, *battery, sun="solar south"), 10 / 2)[1] for name, battery in batteries.items()}


def sports_hall():
    drawn, made = pd.read_csv(HERE / "files/sports-hall.csv").iloc[:, 1:].to_numpy().T
    before = drawn - made
    after, lost = limited(before, 0.6 * 99)
    net = grid(station=0.4, hall=0.4)
    supply(net, "station", 0.4)
    line(net, "station", "hall", 0.35, "NAYY 4x150 SE")
    load(net, "hall", 0, mvar=0)
    solve(net)
    highest, without = [1000 * behind_a_line(net, kw / 1000, 0 * kw)[0].max() for kw in (after, before)]
    return {"lostKwh": lost, "hours": (after > before).sum() / 4, "highestV": highest, "withoutV": without}


QUESTIONS = [
    village_voltage, car_park_cable, barn_solar, ring_losses, bakery_typo,
    tap_position, data_centre, regional_table, transformer_outage, wind_voltage,
    factory_cable, transformer_size, heat_pumps, feeder_table, day_losses,
    capacitor_steps, island_city, line_outages, limit_typo, phase_shifter,
]
QUESTIONS_ABOUT_FILES = [
    load_growth, village_solar, cable_fault, does_not_converge, plant_generator, coast_line, worst_line, line_maintenance,
]
NEED_MATPOWER = [worst_line, line_maintenance]
QUESTIONS_ABOUT_SHORT_CIRCUITS = [
    closed_ring, second_transformer, relay_setting, street_fuse,
    power_station, backup_protection, busbar_renewal, used_switchgear,
]
QUESTIONS_FOR_VERSION_0_4 = [
    longest_cable, star_points, new_connection, earthing_resistor, transformer_failure, turbine_choice, heaters,
]
QUESTIONS_OVER_TIME = [village_year, cold_store, school_day, barn_year, wind_lines, wallboxes]
QUESTIONS_ABOUT_PHASES = [village_phases, evening_cars, charger_phase, street_chargers, holiday_park, sockets]
QUESTIONS_ABOUT_BATTERIES = [village_batteries, battery_settings, cheap_hours, battery_phases, milking, estate]
QUESTIONS_ABOUT_LIMITS = [village_limits, highest_limit, one_roof, sports_hall]
FAIR_FOR = [
    (QUESTIONS, FAIR), (QUESTIONS_ABOUT_FILES, FAIR_FOR_FILES), (QUESTIONS_ABOUT_SHORT_CIRCUITS, FAIR_FOR_SHORT_CIRCUITS),
    (QUESTIONS_FOR_VERSION_0_4, FAIR_FOR_VERSION_0_4), (QUESTIONS_OVER_TIME, FAIR_OVER_TIME), (QUESTIONS_ABOUT_PHASES, FAIR_ON_PHASES),
    (QUESTIONS_ABOUT_BATTERIES, FAIR_WITH_BATTERIES), (QUESTIONS_ABOUT_LIMITS, FAIR_WITH_LIMITS),
]


def tidy(answer):
    return {key: float(f"{value:.5g}") if isinstance(value, float) else value for key, value in answer.items()}


def work_out(question):
    """The right answer, and those that count as well."""
    if question in NEED_MATPOWER and not MATPOWER.exists():
        return None
    way.clear()
    right = tidy(question())
    others = {}
    for name, settings in next(fair for questions, fair in FAIR_FOR if question in questions).items():
        way.clear()
        way.update(settings)
        other = tidy(question())
        if other != right:
            others[name] = other
    return {"right": right, **({"alsoFair": others} if others else {})}


def main():
    path = HERE / "answers.json"
    before = json.loads(path.read_text())
    questions = {question.__name__.replace("_", "-"): question for questions, _ in FAIR_FOR for question in questions}
    chosen = sys.argv[1:] or list(questions)
    with ProcessPoolExecutor() as workers:
        found = dict(zip(chosen, workers.map(work_out, [questions[name] for name in chosen])))
    for name in [name for name, answer in found.items() if answer is None]:
        print(f"{name}: not worked out again, because {MATPOWER} is missing")
    answers = {name: found.get(name) or before[name] for name in questions}
    path.write_text(json.dumps(answers, indent=2) + "\n")


if __name__ == "__main__":
    main()
