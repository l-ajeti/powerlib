"""Work out the right answers to the questions with pandapower, and save them in answers.json.

Tables are read from the questions themselves, so that both always hold the same numbers. The grid files are in files/,
and those from MATPOWER in tools/reference/more/matpower/. Without the latter, their answers stay as they are.

All of them take about five minutes. To work out only some again, name them: npm run answers street-fuse power-station
"""
import json
import logging
import math
import sys
import warnings
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandapower as pp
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
    "faults to earth worked out by hand": {"to_earth": "by hand"},
    "both of these": {"tolerance": 6, "to_earth": "by hand"},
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

def solve(net, init="dc"):
    pp.runpp(
        net, init=init, trafo_model=way.get("transformers", "t"), trafo_loading=way.get("loading", "current"),
        tolerance_mva=1e-8, max_iteration=30, numba=False,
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


def street_fuse():
    net = grid(line=20, busbar=0.4, end=0.4)
    strength(net, "line", 400, 200)
    transformer(net, "line", "busbar", "0.4 MVA 20/0.4 kV")
    line(net, "busbar", "end", 0.32, "NAYY 4x150 SE")
    net.line["endtemp_degree"] = 80.0
    amps = 1000 * faults(net, "2ph", "min").ikss_ka["end"]
    # powerlib cannot tell about faults to earth. By hand: they flow back through a core that is as thick as the others.
    station, cable = net.trafo.iloc[0], net.line.iloc[0]
    reactance = math.sqrt(station.vk_percent**2 - station.vkr_percent**2)
    ohms = 0.4**2 / station.sn_mva / 100 * complex(station.vkr_percent, reactance)
    ohms += 2 * cable.length_km * complex(cable.r_ohm_per_km * (1 + 0.004 * (80 - 20)), cable.x_ohm_per_km)
    assert 400 / math.sqrt(3) / abs(ohms) < 1650 < amps
    return {"betweenPhasesA": amps, "inTime": False if way.get("to_earth") else None}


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
FAIR_FOR = [
    (QUESTIONS, FAIR), (QUESTIONS_ABOUT_FILES, FAIR_FOR_FILES), (QUESTIONS_ABOUT_SHORT_CIRCUITS, FAIR_FOR_SHORT_CIRCUITS),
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
