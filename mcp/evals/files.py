"""Make the files for the questions: five of pandapower's example grids, three of our own, and what meters recorded."""
import logging
import math
import random
import warnings
from pathlib import Path

import pandapower as pp
import pandapower.networks as networks

warnings.filterwarnings("ignore")
logging.disable(logging.CRITICAL)
FOLDER = Path(__file__).resolve().parent / "files"


def town():
    """Homes and shops have different scaling factors, so growth means multiplying them."""
    net = networks.create_cigre_network_mv(with_der="pv_wind")
    net.load["scaling"] = [0.6 if name.startswith("Load R") else 0.85 for name in net.load.name]
    return net


def village():
    # pandapower draws lots for the cable of each house.
    random.seed(1)
    return networks.create_kerber_dorfnetz()


def oberrhein():
    return networks.mv_oberrhein()


def settlement():
    """One cable is 3.5 km long instead of 35 m, so there is no solution."""
    net = networks.create_cigre_network_lv()
    net.line.loc[net.line.name == "Line R4-R5", "length_km"] = 3.5
    return net


def region():
    """With a transformer that has three windings."""
    return networks.example_multivoltage()


def coast():
    """With a static var compensator (SVC), which powerlib can calculate since version 0.4."""
    net = pp.create_empty_network(name="Coast")
    places = {name: pp.create_bus(net, 110, name=name) for name in ["Glenmore", "Kinloch", "Port Ellis", "Ardfern", "Dunbeg"]}
    pp.create_ext_grid(net, places["Glenmore"], vm_pu=1.02, name="National grid")
    for start, end, km in [
        ("Glenmore", "Kinloch", 41), ("Kinloch", "Port Ellis", 28), ("Port Ellis", "Ardfern", 35),
        ("Ardfern", "Dunbeg", 24), ("Dunbeg", "Glenmore", 52),
    ]:
        pp.create_line(net, places[start], places[end], km, "184-AL1/30-ST1A 110.0", name=f"{start} - {end}")
    for place, mw, mvar in [("Kinloch", 14, 4), ("Port Ellis", 32, 11), ("Ardfern", 9, 3), ("Dunbeg", 17, 5)]:
        pp.create_load(net, places[place], mw, mvar, name=place)
    pp.create_svc(
        net, places["Port Ellis"], x_l_ohm=350, x_cvar_ohm=-350, set_vm_pu=1.0, thyristor_firing_angle_degree=130,
        name="SVC Port Ellis",
    )
    return net


def cold_store():
    """What a cold store used and its solar panels produced in July, the way a German spreadsheet saves it. One night is missing."""
    pick = random.Random(3)
    rows = ["Zeitpunkt;Verbrauch Kühlhaus (kWh);Erzeugung PV (kWh)"]
    for day in range(31):
        # 1 July 2025 is a Tuesday. Hot days have fewer clouds.
        is_workday, heat = (day + 1) % 7 < 5, pick.random()
        for quarter in range(96):
            hour = quarter / 4
            cooling = 58 * heat * max(0, math.sin(math.pi * (hour - 8) / 15)) if hour > 8 else 0
            doors = 52 if is_workday and (5 <= hour < 8 or 17.5 <= hour < 21) else 0
            sun = max(0, math.sin(math.pi * (hour - 5) / 16.5)) ** 1.5 if hour > 5 else 0
            used = 78 + cooling + doors + pick.gauss(0, 5)
            made = 90 * sun * (1 - (1 - heat) * pick.uniform(0.3, 0.9))
            is_missing = day == 8 and 1 <= hour < 7
            values = ["", ""] if is_missing else [f"{kw / 4:.2f}".replace(".", ",") for kw in (used, made)]
            rows.append(f"{day + 1:02}.07.2025 {quarter // 4:02}:{quarter % 4 * 15:02};{';'.join(values)}")
    return "\n".join(rows) + "\n"

def hamlet():
    """With what every home drew on each phase. The home that gets a charger has the least on L1, but its neighbours have a lot there."""
    net = pp.create_empty_network(name="Hamlet")
    supply, station = pp.create_bus(net, 20, name="Supply"), pp.create_bus(net, 0.4, name="Station")
    pp.create_ext_grid(
        net, supply, vm_pu=1.01, name="Grid operator", s_sc_max_mva=200, rx_max=0.1, x0x_max=1, r0x0_max=0.1,
    )
    pp.create_transformer_from_parameters(
        net, supply, station, sn_mva=0.16, vn_hv_kv=20, vn_lv_kv=0.4, vk_percent=4, vkr_percent=1.5, pfe_kw=0.3, i0_percent=0.3,
        shift_degree=150, vector_group="Dyn", vk0_percent=4, vkr0_percent=1.5, mag0_percent=100, mag0_rx=0, si0_hv_partial=0.9,
        name="Transformer",
    )
    homes = [pp.create_bus(net, 0.4, name=f"Home {number}") for number in range(1, 10)]
    for start, end, metres, square in [
        (station, 1, 90, 150), (homes[0], 2, 35, 150), (homes[1], 3, 50, 150), (homes[2], 4, 60, 50), (homes[3], 5, 45, 50),
        (station, 6, 140, 50), (homes[5], 7, 40, 50), (homes[6], 8, 55, 50), (homes[7], 9, 70, 50),
    ]:
        pp.create_line(net, start, homes[end - 1], metres / 1000, f"NAYY 4x{square} SE", name=f"Cable {end}")
    # All four wires of these cables are equal.
    for field in ("r", "x"):
        net.line[f"{field}0_ohm_per_km"] = 4 * net.line[f"{field}_ohm_per_km"]
    net.line["c0_nf_per_km"] = net.line.c_nf_per_km
    for home, kw in zip(homes, [
        (0.6, 2.1, 0.4), (1.9, 0.3, 0.5), (0.4, 0.8, 2.6), (2.2, 0.5, 0.7), (0.5, 3.0, 0.6),
        (2.4, 0.4, 0.9), (0.3, 2.8, 0.5), (0.4, 0.9, 1.6), (3.1, 0.5, 0.6),
    ]):
        drawn = [round(size * each / 1000, 6) for size in (1, 0.2) for each in kw]
        pp.create_asymmetric_load(net, home, *drawn, name=net.bus.name[home])
    return net


def estate():
    """With a roof and a battery at every home. One battery has its size in kWh, although pandapower wants MWh."""
    net = pp.create_empty_network(name="Estate")
    supply, station = pp.create_bus(net, 20, name="Supply"), pp.create_bus(net, 0.4, name="Station")
    pp.create_ext_grid(net, supply, name="Grid operator")
    pp.create_transformer(net, supply, station, "0.25 MVA 20/0.4 kV", name="Transformer")
    before = station
    for number, (roof_kw, battery_kwh) in enumerate([
        (8, 10), (10, 12), (6, 7.5), (9, 10), (10, 12), (8, 10), (7, 7.5), (10, 12),
        (9, 10), (6, 7.5), (8, 10), (10, 12), (7, 7.5), (9, 10),
    ], start=1):
        # The second street starts with home 9.
        start = station if number == 9 else before
        home = pp.create_bus(net, 0.4, name=f"Home {number}")
        pp.create_line(net, start, home, 0.11 if start == station else 0.03, "NAYY 4x150 SE", name=f"Cable {number}")
        pp.create_load(net, home, 0.006, 0.0012, name=f"Home {number}")
        pp.create_sgen(net, home, roof_kw / 1000, name=f"Roof {number}", type="PV")
        pp.create_storage(net, home, 0, max_e_mwh=battery_kwh / (1 if number == 11 else 1000), name=f"Battery {number}")
        before = home
    return net


def holiday_park():
    """What a holiday park drew on each phase in August. The ovens of its restaurant are all on L1."""
    pick = random.Random(6)
    rows = ["Time,L1 (W),L2 (W),L3 (W)"]
    for day in range(31):
        # 1 August 2025 is a Friday, and the restaurant is fuller from Friday to Sunday.
        guests = pick.uniform(0.85, 1) if (day + 4) % 7 >= 4 else pick.uniform(0.45, 0.8)
        for quarter in range(96):
            hour = quarter / 4

            def around(middle, width):
                return guests * math.exp(-(((hour - middle) / width) ** 2))

            ovens = (9 * around(8.2, 1.1) + 7 * around(12.5, 1) + 16.5 * around(19, 1.5)) * pick.uniform(0.8, 1.1)
            cabins = 1 + 2.4 * around(7.8, 1.5) + 4.2 * around(20, 2.2)
            pool = 1.5 if 9 <= hour < 19 else 0
            kw = [1.1 + ovens, cabins * pick.uniform(0.7, 1.3), 0.8 * cabins * pick.uniform(0.7, 1.3) + pool]
            time = f"2025-08-{day + 1:02} {quarter // 4:02}:{quarter % 4 * 15:02}"
            rows.append(",".join([time, *(f"{1000 * each:.0f}" for each in kw)]))
    return "\n".join(rows) + "\n"


def sports_hall():
    """What a sports hall drew and its solar panels made in June. They have 99 kW, but never make that much."""
    pick = random.Random(8)
    rows = ["Time,Hall (kW),Panels (kW)"]
    for day in range(30):
        # 1 June 2026 is a Monday. Schools need the hall in the morning, and clubs in the evening.
        is_school_day, clouds = day % 7 < 5, pick.random() ** 1.4
        for quarter in range(96):
            hour = quarter / 4
            lights = 13 if is_school_day and 8 <= hour < 13 else 24 if 17 <= hour < 22 else 0
            sun = max(0, math.sin(math.pi * (hour - 5.25) / 16)) ** 1.8 if 5.25 < hour < 21.25 else 0
            drawn = 4 + lights * pick.uniform(0.8, 1.1)
            made = 86 * sun * (1 - clouds * pick.uniform(0.2, 1))
            time = f"2026-06-{day + 1:02} {quarter // 4:02}:{quarter % 4 * 15:02}"
            rows.append(f"{time},{drawn:.1f},{made:.1f}")
    return "\n".join(rows) + "\n"


if __name__ == "__main__":
    FOLDER.mkdir(exist_ok=True)
    (FOLDER / "cold-store.csv").write_text(cold_store())
    (FOLDER / "holiday-park.csv").write_text(holiday_park())
    (FOLDER / "sports-hall.csv").write_text(sports_hall())
    for make in [town, village, oberrhein, settlement, region, coast, hamlet, estate]:
        pp.to_json(make(), str(FOLDER / f"{make.__name__}.json"))
