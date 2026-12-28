"""Make the grid files for the questions about files: five of pandapower's example grids, and one of our own."""
import logging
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
    """powerlib cannot calculate its static var compensator (SVC), so it has to refuse this one."""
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


if __name__ == "__main__":
    FOLDER.mkdir(exist_ok=True)
    for make in [town, village, oberrhein, settlement, region, coast]:
        pp.to_json(make(), str(FOLDER / f"{make.__name__}.json"))
