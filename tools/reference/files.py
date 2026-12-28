"""Save grids the way pandapower does, with its results, to test reading them.

    files.py          one small grid for each kind of equipment, into tests/files/pandapower/
    files.py more     all of pandapower's example grids, and what it makes of files from older versions, for
                      `npm run bench`. They go to tools/reference/more/files/, because they are too large for git.
"""
import inspect
import json
import sys
import warnings
from pathlib import Path

import pandapower as pp
import pandapower.networks as pn
import pandas as pd

import generate  # corrects the sign of i0_percent in pandapower
from small_grids import CABLE, OVERHEAD, buses

HERE = Path(__file__).resolve().parent
SMALL = HERE.parents[1] / "tests" / "files" / "pandapower"
MORE = HERE / "more" / "files"
OLDER = HERE / "more" / "older"


def feeder(count=4, kv=20):
    """A grid connection with a line from each bus to the next one."""
    net = pp.create_empty_network()
    places = buses(net, count, kv)
    pp.create_ext_grid(net, places[0], vm_pu=1.02)
    for a, b in zip(places, places[1:]):
        pp.create_line_from_parameters(net, a, b, length_km=4, **CABLE)
    pp.create_load(net, places[-1], p_mw=0.8, q_mvar=0.2)
    return net, places


def loads():
    net, (a, b, c, d, e, f, _) = feeder(7)
    pp.create_storage(net, b, p_mw=0.6, max_e_mwh=2, q_mvar=0.1, scaling=0.9)
    pp.create_storage(net, c, p_mw=-0.3, max_e_mwh=2, name="Battery")
    pp.create_motor(net, c, pn_mech_mw=0.5, cos_phi=0.85, efficiency_percent=92, loading_percent=70, scaling=0.8)
    pp.create_asymmetric_load(net, b, p_a_mw=0.1, p_b_mw=0.2, p_c_mw=0.05, q_a_mvar=0.02, q_c_mvar=0.03, scaling=1.1)
    pp.create_asymmetric_sgen(net, d, p_a_mw=0.1, p_b_mw=0.15, q_b_mvar=-0.02)
    # At buses of their own, because pandapower applies the shares of such a load to everything at the bus.
    pp.create_load(net, e, p_mw=0.5, q_mvar=0.2, const_z_p_percent=100, const_z_q_percent=100, scaling=0.7)
    pp.create_load(net, f, p_mw=0.5, q_mvar=0.2, const_z_p_percent=40, const_z_q_percent=70)
    pp.create_load(net, a, p_mw=0.5, q_mvar=0.2, const_i_p_percent=100, const_i_q_percent=100, in_service=False)
    return net


def wards():
    net, (_, b, c, d) = feeder()
    pp.create_ward(net, b, ps_mw=0.4, qs_mvar=0.1, pz_mw=0.3, qz_mvar=0.2)
    pp.create_ward(net, c, ps_mw=5, qs_mvar=5, pz_mw=5, qz_mvar=5, in_service=False)
    pp.create_xward(net, d, ps_mw=0.2, qs_mvar=-0.1, pz_mw=0.1, qz_mvar=0.05, r_ohm=2, x_ohm=14, vm_pu=1.01, name="North")
    pp.create_xward(net, c, ps_mw=0.1, qs_mvar=0, pz_mw=0, qz_mvar=0, r_ohm=1, x_ohm=9, vm_pu=0.99)
    pp.create_xward(net, b, ps_mw=9, qs_mvar=9, pz_mw=9, qz_mvar=9, r_ohm=1, x_ohm=1, vm_pu=0.9, in_service=False)
    return net


def impedances():
    net = pp.create_empty_network()
    a, b, c = buses(net, 3, 110)
    d, e = buses(net, 2, 20)
    pp.create_ext_grid(net, a, vm_pu=1.03)
    pp.create_impedance(net, a, b, rft_pu=0.01, xft_pu=0.06, sn_mva=80, gf_pu=0.002, bf_pu=0.03, gt_pu=0.001, bt_pu=-0.01)
    pp.create_impedance(net, b, c, rft_pu=0, xft_pu=-0.02, sn_mva=50, name="Series capacitor")
    pp.create_impedance(net, a, c, rft_pu=0.02, xft_pu=0.1, sn_mva=100)
    pp.create_impedance(net, c, d, rft_pu=0.004, xft_pu=0.09, sn_mva=40)
    pp.create_impedance(net, e, b, rft_pu=0.004, xft_pu=0.09, sn_mva=40, bf_pu=0.01, bt_pu=0.02)
    pp.create_impedance(net, a, b, rft_pu=0.01, xft_pu=0.06, sn_mva=80, rtf_pu=0.5, in_service=False)
    pp.create_line_from_parameters(net, d, e, length_km=3, **CABLE)
    pp.create_load(net, d, p_mw=12, q_mvar=3)
    pp.create_load(net, e, p_mw=7, q_mvar=2)
    return net


def dc_lines():
    net = pp.create_empty_network()
    a, b, c, d = buses(net, 4, 110)
    pp.create_ext_grid(net, a, vm_pu=1.02)
    for f, t, km in ((a, b, 30), (b, c, 40), (c, d, 25), (d, a, 50)):
        pp.create_line_from_parameters(net, f, t, length_km=km, **OVERHEAD)
    pp.create_load(net, b, p_mw=30, q_mvar=8)
    pp.create_load(net, d, p_mw=20, q_mvar=5)
    pp.create_dcline(net, b, d, p_mw=15, loss_percent=1.5, loss_mw=0.2, vm_from_pu=1.01, vm_to_pu=1.0, name="Link",
                     min_q_from_mvar=-50, max_q_from_mvar=50, min_q_to_mvar=-60, max_q_to_mvar=60)
    pp.create_dcline(net, a, c, p_mw=-12, loss_percent=2, loss_mw=0.1, vm_from_pu=1.02, vm_to_pu=1.005)
    pp.create_dcline(net, a, d, p_mw=70, loss_percent=2, loss_mw=0.1, vm_from_pu=1.02, vm_to_pu=1.1, in_service=False)
    return net


def switches():
    net = pp.create_empty_network()
    a, a2 = buses(net, 2, 110)
    b, b2, c, d = buses(net, 4, 20)
    e = pp.create_bus(net, vn_kv=10)
    pp.create_ext_grid(net, a)
    pp.create_switch(net, a, a2, et="b")
    pp.create_transformer(net, a2, b, std_type="25 MVA 110/20 kV")
    pp.create_transformer(net, a2, b, std_type="25 MVA 110/20 kV")
    pp.create_transformer3w(net, a2, c, e, std_type="63/25/38 MVA 110/20/10 kV")
    pp.create_switch(net, b, b2, et="b", z_ohm=0.4, name="Coupler")
    pp.create_switch(net, b, c, et="b", closed=False, z_ohm=0.4)
    for f, t in ((b2, c), (b2, d), (c, d)):
        pp.create_line_from_parameters(net, f, t, length_km=3, **CABLE)
    pp.create_switch(net, d, 2, et="l", closed=False)
    pp.create_switch(net, b2, 1, et="l")
    pp.create_switch(net, b, 1, et="t", closed=False)
    pp.create_switch(net, c, 0, et="t3", closed=False)
    for bus in (c, d, e):
        pp.create_load(net, bus, p_mw=2, q_mvar=0.6)
    return net


def slack_generator():
    net, (a, b, c, _) = feeder()
    net.ext_grid = net.ext_grid.drop(net.ext_grid.index)
    pp.create_gen(net, c, p_mw=0.4, vm_pu=1.0)
    pp.create_gen(net, a, p_mw=0, vm_pu=1.015, slack=True, name="Power station")
    return net


def tap_changers():
    """Every kind of tap changer that powerlib has no field for, and those that it has under another name."""
    net = pp.create_empty_network()
    source = pp.create_bus(net, vn_kv=110)
    pp.create_ext_grid(net, source, vm_pu=1.01)
    net.trafo_characteristic_table = pd.DataFrame(
        {"id_characteristic": [0, 0, 1, 1, 2, 2], "step": [-2, 3, 1, 2, -1, 4],
         "voltage_ratio": [0.97, 1.046, 1, 1.02, 0.98, 1.03], "angle_deg": [1.5, -2.5, 0, 0.8, 0, 1.2],
         "vk_percent": [11.5, 12.6, 12, 12.2, None, None], "vkr_percent": [0.5, 0.44, 0.41, 0.42, None, None],
         "vk_hv_percent": [None, None, None, None, 10.2, 10.9], "vkr_hv_percent": [None, None, None, None, 0.31, 0.29],
         "vk_mv_percent": [None, None, None, None, 11.1, 10.7], "vkr_mv_percent": [None, None, None, None, 0.32, 0.31],
         "vk_lv_percent": [None, None, None, None, 9.9, 10.4], "vkr_lv_percent": [None, None, None, None, 0.33, 0.3]})
    settings = [
        dict(tap_changer_type="Symmetrical", tap_side="hv", tap_step_percent=1.2, tap_step_degree=90, tap_pos=3),
        dict(tap_changer_type="Ideal", tap_side="hv", tap_step_percent=1.7, tap_pos=4),
        dict(tap_changer_type="Ideal", tap_side="lv", tap_step_degree=0.6, tap_pos=-3),
        dict(tap_changer_type=None, tap_side="hv", tap_step_percent=1.5, tap_pos=5),
        dict(tap_changer_type="Ratio", tap_side="hv", tap_step_percent=1.5, tap_pos=2,
             tap2_changer_type="Ratio", tap2_side="lv", tap2_step_percent=1.1, tap2_step_degree=60, tap2_pos=-2),
        dict(tap_changer_type="Ratio", tap_side="lv", tap_step_percent=1.5, tap_pos=1,
             tap2_changer_type="Ideal", tap2_side="hv", tap2_step_degree=0.7, tap2_pos=2),
        dict(tap_changer_type="Ratio", tap_side="hv", tap_step_percent=1.5, tap_step_degree=30, tap_pos=0,
             tap2_changer_type="Symmetrical", tap2_side="hv", tap2_step_percent=0.9, tap2_step_degree=90, tap2_pos=4),
        dict(tap2_changer_type="Ratio", tap2_side="lv", tap2_step_percent=1.2, tap2_pos=2),
        dict(tap_side="hv", tap_pos=3, id_characteristic_table=0, tap_dependency_table=True, tap_changer_type="Tabular"),
        dict(tap_side="lv", tap_pos=1, id_characteristic_table=1, tap_dependency_table=True, tap_changer_type="Tabular"),
        dict(tap_changer_type="Ratio", tap_side="hv", tap_step_percent=1.5, tap_pos=1.5),
    ]
    for number, setting in enumerate(settings):
        bus = pp.create_bus(net, vn_kv=20)
        taps = {"tap_neutral": 0, "tap_min": -9, "tap_max": 9, **setting}
        if "tap2_pos" in taps:
            taps.update(tap2_neutral=0, tap2_min=-5, tap2_max=5)
        pp.create_transformer_from_parameters(net, source, bus, sn_mva=25, vn_hv_kv=110, vn_lv_kv=20, vk_percent=12,
                                              vkr_percent=0.4, pfe_kw=14, i0_percent=0.07, shift_degree=150, **taps)
        pp.create_load(net, bus, p_mw=10 + number, q_mvar=3)
    for star, position in ((False, -1), (True, 4)):
        mv, lv = pp.create_bus(net, vn_kv=20), pp.create_bus(net, vn_kv=10)
        pp.create_transformer3w_from_parameters(
            net, source, mv, lv, vn_hv_kv=110, vn_mv_kv=20, vn_lv_kv=10, sn_hv_mva=40, sn_mv_mva=25, sn_lv_mva=15,
            vk_hv_percent=10.5, vk_mv_percent=10.9, vk_lv_percent=10.1, vkr_hv_percent=0.3, vkr_mv_percent=0.31,
            vkr_lv_percent=0.32, pfe_kw=30, i0_percent=0.1, shift_lv_degree=30, tap_side="hv", tap_neutral=0, tap_min=-9,
            tap_max=9, tap_pos=position, tap_at_star_point=star, tap_changer_type="Tabular", id_characteristic_table=2,
            tap_dependency_table=True)
        pp.create_load(net, mv, p_mw=9, q_mvar=3)
        pp.create_load(net, lv, p_mw=5, q_mvar=1)
    # pandapower takes the values of the last position for every transformer with the same table.
    net.trafo_characteristic_table = pd.concat([net.trafo_characteristic_table, net.trafo_characteristic_table[4:].assign(id_characteristic=3)])
    net.trafo3w.loc[1, "id_characteristic_table"] = 3
    return net


def shunt_steps():
    net, (_, b, c, _) = feeder()
    net.shunt_characteristic_table = pd.DataFrame(
        {"id_characteristic": [0, 0, 0], "step": [1, 2, 3], "q_mvar": [-0.2, -0.5, -0.6], "p_mw": [0, 0.01, 0.02]})
    pp.create_shunt(net, b, q_mvar=-9, p_mw=9, step=2, max_step=3, step_dependency_table=True, id_characteristic_table=0)
    pp.create_shunt(net, c, q_mvar=0.1, p_mw=0.02, step=3, max_step=3, vn_kv=21)
    return net


def names():
    """Names that are missing, used twice, too long or on two lines, and numbers with gaps in any order."""
    net = pp.create_empty_network(name="Names\nand numbers", f_hz=60)
    given = {12: "Main", 3: "Main", 7: None, 40: "bus 7", 5: "x" * 150, 9: " Two\nlines\t", 21: "", 22: 22}
    for number, name in given.items():
        pp.create_bus(net, vn_kv=20, index=number, name=name)
    pp.create_ext_grid(net, 12, index=4)
    order = list(given)
    for number, (a, b) in zip((8, 2, 31, 11, 0, 5, 6), zip(order, order[1:])):
        name = "Cable" if number % 2 else None
        pp.create_line_from_parameters(net, a, b, length_km=1 + number / 10, index=number, name=name, **CABLE)
    for number, bus in enumerate(order):
        pp.create_load(net, bus, p_mw=0.1 * number, q_mvar=0.03, index=20 - number)
    return net


def not_possible_but_off():
    """What powerlib cannot calculate does not matter while it is out of service."""
    net, (_, b, c, _) = feeder()
    pp.create_svc(net, b, x_l_ohm=1, x_cvar_ohm=-10, set_vm_pu=1, thyristor_firing_angle_degree=90, in_service=False)
    pp.create_ssc(net, c, r_ohm=0, x_ohm=5, set_vm_pu=1, in_service=False)
    pp.create_tcsc(net, b, c, x_l_ohm=1, x_cvar_ohm=-10, set_p_to_mw=1, thyristor_firing_angle_degree=140, in_service=False)
    return net


def pi_circuit():
    net = pp.create_empty_network()
    a, b = pp.create_bus(net, vn_kv=110), pp.create_bus(net, vn_kv=20)
    pp.create_ext_grid(net, a)
    # Large iron losses and magnetising current, so that the circuit makes a difference.
    pp.create_transformer_from_parameters(net, a, b, sn_mva=25, vn_hv_kv=110, vn_lv_kv=20, vk_percent=12, vkr_percent=0.4,
                                          pfe_kw=400, i0_percent=8)
    pp.create_load(net, b, p_mw=15, q_mvar=5)
    pp.set_user_pf_options(net, trafo_model="pi")
    return net


SMALL_FILES = [loads, wards, impedances, dc_lines, switches, slack_generator, tap_changers, shunt_steps, names,
               not_possible_but_off, pi_circuit]


def solved(net):
    pp.runpp(net, calculate_voltage_angles=True, init="dc", tolerance_mva=1e-9, max_iteration=50, numba=False)
    return net


def without_empty_tables(content):
    """pandapower writes all of its tables and standard types, which takes 100 kB in an empty grid."""
    file = json.loads(content)
    tables = file["_object"]
    for name, value in list(tables.items()):
        is_empty = isinstance(value, dict) and value.get("_class") == "DataFrame" and not json.loads(value["_object"])["data"]
        if name == "std_types" or is_empty:
            del tables[name]
    return json.dumps(file, indent=1) + "\n"


def example_grids():
    """The functions of pandapower.networks that need no input."""
    for name, function in inspect.getmembers(pn, inspect.isfunction):
        needs_input = any(p.default is p.empty and p.kind not in (p.VAR_POSITIONAL, p.VAR_KEYWORD)
                          for p in inspect.signature(function).parameters.values())
        if not function.__module__.startswith("pandapower.networks") or name.startswith("_") or needs_input:
            continue
        built = function()
        nets = built if isinstance(built, (list, tuple)) else [built]
        nets = [net for net in nets if isinstance(net, pp.pandapowerNet)]
        if nets:
            yield name, nets[0]


def main(what):
    if what == []:
        SMALL.mkdir(parents=True, exist_ok=True)
        for build in SMALL_FILES:
            (SMALL / f"{build.__name__}.json").write_text(without_empty_tables(pp.to_json(solved(build()))))
        return
    MORE.mkdir(parents=True, exist_ok=True)
    for name, net in example_grids():
        try:
            solved(net)
        except pp.LoadflowNotConverged:
            print(f"{name}: no solution")
            pp.reset_results(net)
        pp.to_json(net, MORE / f"{name}.json")
    for file in sorted(OLDER.glob("*.json")):
        pp.to_json(solved(pp.from_json(file)), MORE / f"{file.stem}.results.json")


if __name__ == "__main__":
    warnings.filterwarnings("ignore")
    main(sys.argv[1:])
