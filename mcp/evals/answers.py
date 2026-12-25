"""Work out the right answers to the questions with pandapower, and save them in answers.json.

Tables are read from the questions themselves, so that both always hold the same numbers.
"""
import json
import logging
import math
import warnings
from pathlib import Path

import pandapower as pp

warnings.filterwarnings("ignore")
logging.disable(logging.CRITICAL)
HERE = Path(__file__).resolve().parent

# Other ways to calculate that are just as good. Their answers have to count as right too.
FAIR = {
    "pi circuit for transformers": {"transformers": "pi"},
    "loading at the less loaded end of a line": {"line_end": min},
    "pandapower's own resistance for NAYY 4x120 SE, which is too low": {"resistance": "pandapower"},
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
    pp.runpp(net, init=init, trafo_model=way.get("transformers", "t"), tolerance_mva=1e-8, max_iteration=30, numba=False)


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


QUESTIONS = [
    village_voltage, car_park_cable, barn_solar, ring_losses, bakery_typo,
    tap_position, data_centre, regional_table, transformer_outage, wind_voltage,
    factory_cable, transformer_size, heat_pumps, feeder_table, day_losses,
    capacitor_steps, island_city, line_outages, limit_typo, phase_shifter,
]


def tidy(answer):
    return {key: float(f"{value:.5g}") if isinstance(value, float) else value for key, value in answer.items()}


def main():
    answers = {}
    for question in QUESTIONS:
        way.clear()
        right = tidy(question())
        others = {}
        for name, settings in FAIR.items():
            way.clear()
            way.update(settings)
            other = tidy(question())
            if other != right:
                others[name] = other
        answers[question.__name__.replace("_", "-")] = {"right": right, **({"alsoFair": others} if others else {})}
    (HERE / "answers.json").write_text(json.dumps(answers, indent=2) + "\n")


if __name__ == "__main__":
    main()
