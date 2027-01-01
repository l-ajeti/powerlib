"""Save grids the way pandapower does, with its results, to test reading them.

    files.py          one small grid for each kind of equipment, into tests/files/pandapower/
    files.py more     all of pandapower's example grids, and what it makes of files from older versions, for
                      `npm run bench`. They go to tools/reference/more/files/, because they are too large for git.
                      Those in more/short-circuits/ and more/earth-faults/ have made-up data for short circuits, and
                      pandapower's currents.
    files.py times    how long pandapower takes for the short circuits in these files, one after the other
"""
import copy
import inspect
import json
import math
import random
import statistics
import sys
import time
import warnings
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import pandapower as pp
import pandapower.networks as pn
import pandas as pd
from pandapower.control import ConstControl, DiscreteTapControl
from pandapower.shortcircuit import impedance
from pandapower.timeseries import DFData, OutputWriter, run_timeseries
from scipy.sparse.linalg import splu

import generate  # also corrects the sign of i0_percent in pandapower
import earth_faults  # and faults to earth
import short_circuits as sc  # and short circuits
from single_phase import HOLDS, NO_CORE
from small_grids import CABLE, OVERHEAD, buses

HERE = Path(__file__).resolve().parent
SMALL = HERE.parents[1] / "tests" / "files" / "pandapower"
MORE = HERE / "more" / "files"
MORE_CURRENTS = HERE / "more" / "short-circuits"
MORE_EARTH_FAULTS = HERE / "more" / "earth-faults"
TIMES = "times.json"
OLDER = HERE / "more" / "older"


MEDIUM = dict(s_sc_max_mva=500, s_sc_min_mva=320, rx_max=0.12, rx_min=0.2)
HIGH = dict(s_sc_max_mva=4000, s_sc_min_mva=2500, rx_max=0.1, rx_min=0.1)


def feeder(count=4, kv=20):
    """A grid connection with a line from each bus to the next one."""
    net = pp.create_empty_network()
    places = buses(net, count, kv)
    pp.create_ext_grid(net, places[0], vm_pu=1.02, **MEDIUM)
    for a, b in zip(places, places[1:]):
        pp.create_line_from_parameters(net, a, b, length_km=4, endtemp_degree=160, **CABLE)
    pp.create_load(net, places[-1], p_mw=0.8, q_mvar=0.2)
    return net, places


def loads():
    net, (a, b, c, d, e, f, g, _) = feeder(8)
    pp.create_storage(net, b, p_mw=0.6, max_e_mwh=2, q_mvar=0.1, scaling=0.9)
    pp.create_storage(net, c, p_mw=-0.3, max_e_mwh=2, name="Battery")
    pp.create_motor(net, c, pn_mech_mw=0.5, cos_phi=0.85, efficiency_percent=92, loading_percent=70, scaling=0.8,
                    cos_phi_n=0.88, efficiency_n_percent=94, vn_kv=20, lrc_pu=5.5, rx=0.12)
    pp.create_asymmetric_load(net, b, p_a_mw=0.1, p_b_mw=0.2, p_c_mw=0.05, q_a_mvar=0.02, q_c_mvar=0.03, scaling=1.1)
    pp.create_asymmetric_sgen(net, d, p_a_mw=0.1, p_b_mw=0.15, q_b_mvar=-0.02)
    # At buses of their own, because pandapower applies the shares of such a load to everything at the bus.
    pp.create_load(net, e, p_mw=0.5, q_mvar=0.2, const_z_p_percent=100, const_z_q_percent=100, scaling=0.7)
    pp.create_load(net, f, p_mw=0.5, q_mvar=0.2, const_z_p_percent=40, const_z_q_percent=70, const_i_p_percent=25)
    pp.create_load(net, g, p_mw=0.5, q_mvar=0.2, const_i_p_percent=100, const_i_q_percent=100)
    pp.create_load(net, a, p_mw=9, q_mvar=9, const_i_p_percent=50, const_i_q_percent=50, in_service=False)
    return net


def svc_and_statcom():
    """Both can hold the voltage at their bus, or stay as they are."""
    net, (_, b, c, d, e) = feeder(5)
    pp.create_svc(net, b, x_l_ohm=20, x_cvar_ohm=-40, set_vm_pu=1.015, thyristor_firing_angle_degree=130, name="North")
    pp.create_svc(net, c, x_l_ohm=200, x_cvar_ohm=-500, set_vm_pu=1, thyristor_firing_angle_degree=115, controllable=False)
    # powerlib leaves out the losses of one that holds the voltage, so it gets no resistance.
    pp.create_ssc(net, d, r_ohm=0, x_ohm=3, set_vm_pu=1.01)
    pp.create_ssc(net, e, r_ohm=0.5, x_ohm=20, set_vm_pu=1, vm_internal_pu=1.03, controllable=False, name="South")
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
    pp.create_ext_grid(net, a, vm_pu=1.03, **HIGH)
    pp.create_impedance(net, a, b, rft_pu=0.01, xft_pu=0.06, sn_mva=80, gf_pu=0.002, bf_pu=0.03, gt_pu=0.001, bt_pu=-0.01)
    pp.create_impedance(net, b, c, rft_pu=0, xft_pu=-0.02, sn_mva=50, name="Series capacitor")
    pp.create_impedance(net, a, c, rft_pu=0.02, xft_pu=0.1, sn_mva=100)
    pp.create_impedance(net, c, d, rft_pu=0.004, xft_pu=0.09, sn_mva=40)
    pp.create_impedance(net, e, b, rft_pu=0.004, xft_pu=0.09, sn_mva=40, bf_pu=0.01, bt_pu=0.02)
    pp.create_impedance(net, a, b, rft_pu=0.01, xft_pu=0.06, sn_mva=80, rtf_pu=0.5, in_service=False)
    pp.create_line_from_parameters(net, d, e, length_km=3, endtemp_degree=250, **CABLE)
    pp.create_load(net, d, p_mw=12, q_mvar=3)
    pp.create_load(net, e, p_mw=7, q_mvar=2)
    return net


def dc_lines():
    net = pp.create_empty_network()
    a, b, c, d = buses(net, 4, 110)
    pp.create_ext_grid(net, a, vm_pu=1.02, **HIGH)
    for f, t, km in ((a, b, 30), (b, c, 40), (c, d, 25), (d, a, 50)):
        pp.create_line_from_parameters(net, f, t, length_km=km, endtemp_degree=80, **OVERHEAD)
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
    pp.create_ext_grid(net, a, **HIGH)
    pp.create_switch(net, a, a2, et="b")
    pp.create_transformer(net, a2, b, std_type="25 MVA 110/20 kV")
    pp.create_transformer(net, a2, b, std_type="25 MVA 110/20 kV")
    pp.create_transformer3w(net, a2, c, e, std_type="63/25/38 MVA 110/20/10 kV")
    pp.create_switch(net, b, b2, et="b", z_ohm=0.4, name="Coupler")
    pp.create_switch(net, b, c, et="b", closed=False, z_ohm=0.4)
    for f, t in ((b2, c), (b2, d), (c, d)):
        pp.create_line_from_parameters(net, f, t, length_km=3, endtemp_degree=160, **CABLE)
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
    pp.create_gen(net, c, p_mw=0.4, vm_pu=1.0, sn_mva=0.6, vn_kv=20, xdss_pu=0.18, rdss_ohm=8, cos_phi=0.85)
    pp.create_gen(net, a, p_mw=0, vm_pu=1.015, slack=True, name="Power station", sn_mva=12, vn_kv=21, xdss_pu=0.15,
                  rdss_ohm=0.4, cos_phi=0.8, pg_percent=5)
    return net


def short_circuits():
    """Everything that feeds a short circuit. Each kind has a bus of its own, because pandapower mixes them up."""
    net = pp.create_empty_network(f_hz=60)
    a = pp.create_bus(net, vn_kv=110)
    b, c, d, e, f = buses(net, 5, 20)
    g, h = pp.create_bus(net, vn_kv=10.5), pp.create_bus(net, vn_kv=6.3)
    i, j = buses(net, 2, 0.4)
    k, l = buses(net, 2, 20)
    pp.create_ext_grid(net, a, **HIGH)
    pp.create_transformer(net, a, b, std_type="40 MVA 110/20 kV")
    for start, stop, km, degrees in ((b, c, 3, 160), (c, d, 5, 200), (d, e, 2, 90), (e, f, 4, 250), (b, f, 6, 80),
                                       (f, k, 3, 160), (c, l, 7, 160)):
        pp.create_line_from_parameters(net, start, stop, length_km=km, endtemp_degree=degrees, **CABLE)
    pp.create_transformer(net, d, i, std_type="0.63 MVA 20/0.4 kV")
    pp.create_transformer(net, e, j, std_type="0.4 MVA 20/0.4 kV")

    # Two power stations. The second one has no tap changer that works under load, but it is off the middle for good.
    step_up = dict(vn_hv_kv=112, vkr_percent=0.4, pfe_kw=20, i0_percent=0.1, shift_degree=150, tap_side="hv", tap_neutral=0,
                   tap_min=-8, tap_max=8, tap_step_percent=1.25, tap_pos=2, tap_changer_type="Ratio", power_station_unit=True)
    first = pp.create_transformer_from_parameters(net, a, g, sn_mva=50, vn_lv_kv=10.5, vk_percent=13, oltc=True, name="GT 1",
                                                  **step_up)
    second = pp.create_transformer_from_parameters(net, a, h, sn_mva=30, vn_lv_kv=6.3, vk_percent=11, oltc=False,
                                                   pt_percent=8, **step_up)
    # Another one comes before them, so that numbers and places in the table differ.
    net.trafo.index = [7, 5, 9, 2, 4]
    first, second = net.trafo.index[first], net.trafo.index[second]
    pp.create_gen(net, g, p_mw=35, vm_pu=1.01, sn_mva=50, vn_kv=10.5, xdss_pu=0.2, rdss_ohm=0.004, cos_phi=0.8,
                  pg_percent=0, power_station_trafo=first, name="Unit 1")
    pp.create_gen(net, h, p_mw=20, vm_pu=1.0, sn_mva=28, vn_kv=6.3, xdss_pu=0.14, rdss_ohm=0.01, cos_phi=0.85,
                  pg_percent=5, power_station_trafo=second, name="Unit 2")
    pp.create_gen(net, c, p_mw=2, vm_pu=1.0, sn_mva=3, vn_kv=21, xdss_pu=0.17, rdss_ohm=0.9, cos_phi=0.9, pg_percent=7.5)

    pp.create_sgen(net, f, p_mw=1.5, q_mvar=0.2, sn_mva=2, k=1.3, name="Solar park")
    pp.create_sgen(net, i, p_mw=0.1, sn_mva=0.12, k=1.1)
    pp.create_sgen(net, i, p_mw=0.1, sn_mva=0.12, k=1.1, current_source=False)
    # Wind turbines without an inverter, and with one for a part of their power.
    wind = dict(current_source=False, k=0)
    pp.create_sgen(net, k, p_mw=1.8, q_mvar=-0.3, sn_mva=2, generator_type="async", lrc_pu=6, rx=0.12, name="Old wind", **wind)
    pp.create_sgen(net, l, p_mw=2.5, sn_mva=3, generator_type="async_doubly_fed", max_ik_ka=0.52, kappa=1.65, rx=0.08, **wind)
    motor = dict(cos_phi=0.8, efficiency_percent=90, cos_phi_n=0.86, efficiency_n_percent=93)
    pp.create_motor(net, e, pn_mech_mw=1.2, vn_kv=20, lrc_pu=5.5, rx=0.1, loading_percent=60, **motor)
    pp.create_motor(net, j, pn_mech_mw=0.09, vn_kv=0.4, lrc_pu=7, rx=0.42, **motor)
    pp.create_load(net, i, p_mw=0.2, q_mvar=0.05)
    pp.create_load(net, b, p_mw=8, q_mvar=2)
    return net


def faults_to_earth():
    """Everything that a file can say for faults to earth, and star points that are earthed in every way."""
    net = pp.create_empty_network()
    a, b = buses(net, 2, 110)
    c, d, e, f, g, h, i = buses(net, 7, 20)
    j, k = buses(net, 2, 10)
    l, m, n, o = buses(net, 4, 0.4)
    p = pp.create_bus(net, vn_kv=10)
    q = pp.create_bus(net, vn_kv=0.4)
    pp.create_ext_grid(net, a, **HIGH)
    net.ext_grid[["x0x_max", "r0x0_max", "x0x_min", "r0x0_min"]] = [1.8, 0.15, 2.1, 0.25]
    pp.create_line_from_parameters(net, a, b, length_km=12, endtemp_degree=80, r0_ohm_per_km=0.24, x0_ohm_per_km=1.25,
                                   c0_nf_per_km=5.2, **OVERHEAD)

    # Isolated at 20 kV, and with an impedance between earth and the star points at 110 kV, which two transformers share.
    isolated = pp.create_transformer(net, b, c, std_type="40 MVA 110/20 kV", parallel=2)
    pp.create_line_from_parameters(net, c, d, length_km=5, endtemp_degree=160, r0_ohm_per_km=0.7, x0_ohm_per_km=0.35,
                                   c0_nf_per_km=210, **CABLE)
    street = pp.create_transformer(net, d, l, std_type="0.4 MVA 20/0.4 kV")
    # This cable has its values from a standard type, and the line behind it has its own.
    pp.create_std_type(net, {**pp.load_std_type(net, "NAYY 4x150 SE", "line"), "r0_ohm_per_km": 0.79, "x0_ohm_per_km": 0.29,
                             "c0_nf_per_km": 240, "endtemp_degree": 70}, "Street cable", "line")
    cable = pp.create_line(net, l, m, length_km=0.2, std_type="Street cable")
    net.line.loc[cable, "endtemp_degree"] = 70  # pandapower leaves this one out.
    pp.create_line_from_parameters(net, m, n, length_km=0.1, r_ohm_per_km=0.3, x_ohm_per_km=0.29, c_nf_per_km=13, max_i_ka=0.3,
                                   endtemp_degree=80, r0_ohm_per_km=0.62, x0_ohm_per_km=0.9, c0_nf_per_km=6)

    rating = dict(vn_hv_kv=110, vkr_percent=0.4, pfe_kw=14, i0_percent=0.07)
    # Through a resistor. The core matters here, because no other winding lets such a current through.
    resistor = pp.create_transformer_from_parameters(
        net, b, e, sn_mva=25, vn_lv_kv=20, vk_percent=11, vector_group="Yyn", vk0_percent=9.5, vkr0_percent=0.5, mag0_percent=450,
        mag0_rx=0.2, si0_hv_partial=0.4, rn_ohm=6, **rating)
    pp.create_impedance(net, e, f, rft_pu=0.01, xft_pu=0.05, sn_mva=30, rft0_pu=0.03, xft0_pu=0.12, gf0_pu=0, bf0_pu=0.0004)
    pp.create_switch(net, e, g, et="b", z_ohm=0.4)
    # All that this one says about currents to earth is in its standard type.
    small = {**pp.load_std_type(net, "0.25 MVA 20/0.4 kV", "trafo"), "vector_group": "Dyn", "vk0_percent": 5.2, "vkr0_percent": 1.3,
             "mag0_percent": 1000, "mag0_rx": 0, "si0_hv_partial": 0.5}
    pp.create_std_type(net, small, "Small", "trafo")
    typed = pp.create_transformer(net, g, o, std_type="Small")

    # Directly, on both sides or with three windings.
    pp.create_transformer_from_parameters(
        net, b, j, sn_mva=16, vn_lv_kv=10, vk_percent=10, vector_group="YNyn", vk0_percent=8.8, vkr0_percent=0.45, mag0_percent=700,
        mag0_rx=0.1, si0_hv_partial=0.6, **rating)
    pp.create_transformer3w_from_parameters(
        net, b, h, k, vn_hv_kv=110, vn_mv_kv=20, vn_lv_kv=10, sn_hv_mva=40, sn_mv_mva=25, sn_lv_mva=15, vk_hv_percent=10.5,
        vk_mv_percent=10.9, vk_lv_percent=10.1, vkr_hv_percent=0.3, vkr_mv_percent=0.31, vkr_lv_percent=0.32, pfe_kw=30,
        i0_percent=0.1, vector_group="YNynd", vk0_hv_percent=9.4, vk0_mv_percent=9.9, vk0_lv_percent=9.7, vkr0_hv_percent=0.33,
        vkr0_mv_percent=0.35, vkr0_lv_percent=0.36)
    pp.create_line_from_parameters(net, h, i, length_km=3, endtemp_degree=160, r0_ohm_per_km=0.9, x0_ohm_per_km=0.4,
                                   c0_nf_per_km=190, **CABLE)

    # Through a transformer that is there for earthing, with a resistor. It also supplies the substation itself.
    delta = pp.create_transformer(net, b, p, std_type="25 MVA 110/10 kV")
    pp.create_transformer_from_parameters(
        net, p, q, sn_mva=0.16, vn_hv_kv=10, vn_lv_kv=0.4, vk_percent=5, vkr_percent=1.8, pfe_kw=0.4, i0_percent=0.4,
        vector_group="ZNyn", vk0_percent=1.4, vkr0_percent=0.6, mag0_percent=2000, mag0_rx=0.1, si0_hv_partial=0.7, rn_ohm=8,
        xn_ohm=1)

    known = ["vk0_percent", "vkr0_percent", "mag0_percent", "mag0_rx", "si0_hv_partial"]
    net.trafo.loc[delta, [*known, "vector_group"]] = [11.5, 0.4, 5000, 0, 0.5, "YNd"]
    net.trafo.loc[isolated, [*known, "vector_group", "rn_ohm", "xn_ohm"]] = [11.2, 0.4, 5000, 0, 0.5, "YNd", 4, 11]
    net.trafo.loc[street, [*known, "vector_group"]] = [3.8, 1.3, 900, 0.3, 0.45, "Dyn"]
    for bus in (d, f, i, j, k):
        pp.create_load(net, bus, p_mw=2, q_mvar=0.5)
    for bus in (n, o):
        pp.create_load(net, bus, p_mw=0.05, q_mvar=0.01)

    def as_from_types(net):
        """What pandapower writes if somebody has only used standard types. It has to be changed before it can calculate."""
        net.trafo.loc[[isolated, street, resistor], "vector_group"] = ["YNd5", "Dyn5", "Yyn0"]
        net.trafo.loc[typed, [*known, "vector_group"]] = None
        net.line.loc[cable, ["r0_ohm_per_km", "x0_ohm_per_km", "c0_nf_per_km", "endtemp_degree"]] = math.nan

    return net, as_from_types


def tap_changers():
    """Every kind of tap changer that powerlib has no field for, and those that it has under another name."""
    net = pp.create_empty_network()
    source = pp.create_bus(net, vn_kv=110)
    pp.create_ext_grid(net, source, vm_pu=1.01, **HIGH)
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


def tap_controllers():
    """Taps that move by themselves, with every way to say so. Saved from before they move, with the results afterwards."""
    net = pp.create_empty_network()
    source = pp.create_bus(net, vn_kv=110)
    pp.create_ext_grid(net, source, vm_pu=1.01, **HIGH)
    settings = [
        dict(tap_side="hv", tap_step_percent=1.5, tap_pos=6), dict(tap_side="hv", tap_step_percent=1.5, tap_pos=-5),
        dict(tap_side="lv", tap_step_percent=1.2, tap_pos=0), dict(tap_side="hv", tap_step_percent=-1.5, tap_pos=0),
        dict(tap_side="hv", tap_step_percent=1.5, tap_pos=3), dict(tap_side="hv", tap_step_percent=1.5, tap_pos=2),
    ]
    for number, setting in enumerate(settings):
        bus = pp.create_bus(net, vn_kv=20)
        pp.create_transformer_from_parameters(
            net, source, bus, sn_mva=25, vn_hv_kv=110, vn_lv_kv=20, vk_percent=12, vkr_percent=0.4, pfe_kw=14, i0_percent=0.07,
            shift_degree=150, tap_changer_type="Ratio", tap_neutral=0, tap_min=-9, tap_max=9, index=20 - number, **setting)
        pp.create_load(net, bus, p_mw=8 + 3 * number, q_mvar=4)
    DiscreteTapControl(net, 20, 1.0, 1.02)
    DiscreteTapControl(net, [19, 18], [1.02, 0.99], [1.04, 1.01])
    DiscreteTapControl.from_tap_step_percent(net, 17, 1.03, name="Set point")
    # This one cannot reach its band, and the last one is off.
    DiscreteTapControl(net, 16, 1.2, 1.25)
    DiscreteTapControl(net, 15, 1.1, 1.12, in_service=False)
    for side in ("mv", "lv"):
        mv, lv = pp.create_bus(net, vn_kv=20), pp.create_bus(net, vn_kv=10)
        three = pp.create_transformer3w_from_parameters(
            net, source, mv, lv, vn_hv_kv=110, vn_mv_kv=20, vn_lv_kv=10, sn_hv_mva=40, sn_mv_mva=25, sn_lv_mva=15,
            vk_hv_percent=10.5, vk_mv_percent=10.9, vk_lv_percent=10.1, vkr_hv_percent=0.3, vkr_mv_percent=0.31,
            vkr_lv_percent=0.32, pfe_kw=30, i0_percent=0.1, tap_side="hv", tap_neutral=0, tap_min=-9, tap_max=9, tap_pos=0,
            tap_step_percent=1.25, tap_changer_type="Ratio")
        pp.create_load(net, mv, p_mw=16, q_mvar=6)
        pp.create_load(net, lv, p_mw=4, q_mvar=1)
        DiscreteTapControl(net, three, 1.01, 1.03, side=side, element="trafo3w")
    start = {table: net[table].tap_pos.copy() for table in ("trafo", "trafo3w")}

    def before(net):
        for table, positions in start.items():
            net[table]["tap_pos"] = positions

    return net, before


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
    pp.create_ext_grid(net, 12, index=4, **MEDIUM)
    order = list(given)
    for number, (a, b) in zip((8, 2, 31, 11, 0, 5, 6), zip(order, order[1:])):
        name = "Cable" if number % 2 else None
        pp.create_line_from_parameters(net, a, b, length_km=1 + number / 10, index=number, name=name,
                                       endtemp_degree=80 + number, **CABLE)
    for number, bus in enumerate(order):
        pp.create_load(net, bus, p_mw=0.1 * number, q_mvar=0.03, index=20 - number)
    return net


def not_possible_but_off():
    """What powerlib cannot calculate does not matter while it is out of service."""
    net, (_, b, c, _) = feeder()
    pp.create_tcsc(net, b, c, x_l_ohm=1, x_cvar_ohm=-10, set_p_to_mw=1, thyristor_firing_angle_degree=140, in_service=False)
    pp.create_vsc(net, b, pp.create_bus_dc(net, 40, in_service=False), r_ohm=0.1, x_ohm=5, r_dc_ohm=0.1, in_service=False)
    return net


def pi_circuit():
    net = pp.create_empty_network()
    a, b = pp.create_bus(net, vn_kv=110), pp.create_bus(net, vn_kv=20)
    pp.create_ext_grid(net, a, **HIGH)
    # Large iron losses and magnetising current, so that the circuit makes a difference.
    pp.create_transformer_from_parameters(net, a, b, sn_mva=25, vn_hv_kv=110, vn_lv_kv=20, vk_percent=12, vkr_percent=0.4,
                                          pfe_kw=400, i0_percent=8)
    pp.create_load(net, b, p_mw=15, q_mvar=5)
    pp.set_user_pf_options(net, trafo_model="pi")
    return net


def single_phases():
    """A street with another power on each phase, in every way that a file can say it."""
    net = pp.create_empty_network()
    a, b = buses(net, 2, 20)
    c, d, e, f, g = buses(net, 5, 0.4)
    pp.create_ext_grid(net, a, vm_pu=1.01, **MEDIUM)
    pp.create_line_from_parameters(net, a, b, length_km=2, endtemp_degree=160, r0_ohm_per_km=0.7, x0_ohm_per_km=0.35,
                                   c0_nf_per_km=210, **CABLE)
    pp.create_transformer_from_parameters(
        net, b, c, sn_mva=0.25, vn_hv_kv=20, vn_lv_kv=0.4, vk_percent=4, vkr_percent=1.3, pfe_kw=0.6, i0_percent=0.5,
        shift_degree=150, vector_group="Dyn", vk0_percent=3.9, vkr0_percent=1.25, mag0_percent=900, mag0_rx=0.3, si0_hv_partial=0.5)
    for first, second, km in ((c, d, 0.15), (d, e, 0.1), (d, f, 0.2), (c, g, 0.3)):
        pp.create_line_from_parameters(net, first, second, length_km=km, r_ohm_per_km=0.206, x_ohm_per_km=0.08, c_nf_per_km=260,
                                       max_i_ka=0.27, endtemp_degree=70, r0_ohm_per_km=0.82, x0_ohm_per_km=0.31, c0_nf_per_km=240)
    pp.create_asymmetric_load(net, d, p_b_mw=0.0037, name="Charger")
    pp.create_asymmetric_load(net, e, p_a_mw=0.004, p_b_mw=0.001, p_c_mw=0.0025, q_a_mvar=0.001, q_c_mvar=-0.0005, name="Home", scaling=0.9)
    pp.create_asymmetric_load(net, f, p_a_mw=0.002, q_c_mvar=0.0015)
    pp.create_asymmetric_load(net, f, p_a_mw=0.003, p_b_mw=0.003, p_c_mw=0.003, q_a_mvar=0.001, q_b_mvar=0.001, q_c_mvar=0.001)
    pp.create_asymmetric_load(net, g, p_a_mw=9, in_service=False)
    pp.create_asymmetric_load(net, g, p_a_mw=0.002, p_b_mw=0.001, type="delta", in_service=False, name="Welder")
    pp.create_asymmetric_sgen(net, e, p_c_mw=0.0046, sn_mva=0.005, name="Roof")
    pp.create_asymmetric_sgen(net, g, p_a_mw=0.006, p_b_mw=0.003, p_c_mw=0.0015, q_a_mvar=-0.002, q_b_mvar=-0.001, q_c_mvar=-0.0005,
                              sn_mva=0.012, name="Barn")
    pp.create_load(net, f, p_mw=0.008, q_mvar=0.002)
    pp.create_sgen(net, g, p_mw=0.01, q_mvar=0.001, sn_mva=0.011, k=1.2, type="wye")
    return net, on_each_phase


def on_each_phase(net):
    """Adds what pandapower finds for each phase, in tables such as res_bus_3ph.

    If the phases differ, the wider grid and the core of a transformer give way a little in pandapower. In powerlib they do not, so
    they are as good as gone here. single_phase.py says more about it.
    """
    other = copy.deepcopy(net)
    for table, values in ((other.ext_grid, HOLDS), (other.trafo, NO_CORE)):
        for column, value in values.items():
            table[column] = value
    other.sn_mva = 0.001
    pp.runpp_3ph(other, tolerance_mva=1e-10, max_iteration=100, trafo_model="t")
    for table in ("bus", "line", "trafo", "ext_grid"):
        net[f"res_{table}_3ph"] = other[f"res_{table}_3ph"]


def over_time(net, controlled=None):
    """Adds pandapower's own results over time, in tables such as res_over_time_bus. The rest stays as it is."""
    controlled = controlled or copy.deepcopy(net)
    steps = controlled.controller.object.iat[0].data_source.df.index
    logged = {"bus": "vm_pu", "line": "loading_percent"}
    writer = OutputWriter(controlled, steps, log_variables=[(f"res_{table}", column) for table, column in logged.items()])
    run_timeseries(controlled, steps, verbose=False, tolerance_mva=1e-9)
    for table, column in logged.items():
        net[f"res_over_time_{table}"] = writer.output[f"res_{table}.{column}"]


def values_for(names, index, seed):
    rng = np.random.default_rng(seed)
    return pd.DataFrame(np.round(rng.uniform(0, 1, (len(index), len(names))), 3), index=index, columns=names)


def values_over_time():
    """Controllers that set powers from a table, in all the ways that they can say what goes where."""
    net, (_, b, c, d, e, f) = feeder(6)
    more = [pp.create_load(net, bus, p_mw=0.4, q_mvar=0.1, scaling=scaling)
            for bus, scaling in ((b, 1), (b, 0.8), (c, 1), (c, 0.5), (d, 0), (d, 1.2), (e, 0.7), (e, 1))]
    solar = [pp.create_sgen(net, bus, p_mw=0.3, q_mvar=q, sn_mva=0.4, k=1.2) for bus, q in ((b, 0), (f, -0.05))]
    battery = pp.create_storage(net, f, p_mw=0.1, max_e_mwh=1, scaling=0.9)
    plant = pp.create_gen(net, d, p_mw=0.6, vm_pu=1.01, sn_mva=2, vn_kv=20, xdss_pu=0.2, rdss_ohm=4, cos_phi=0.9)
    hours = pd.date_range("2025-03-29 12:00", periods=24, freq="h")
    values = DFData(values_for(["H0", "H1 (kW)", "Q", "Sun", "Spare"], hours, 1))
    ConstControl(net, "load", "p_mw", [0, more[0], more[1]], ["H0", "H1 (kW)", "H0"], values)
    ConstControl(net, "load", "q_mvar", pd.Index([more[0], more[1]]), np.array(["Q", "Q"]), values, np.array([0.2, 0.3]))
    ConstControl(net, "load", "scaling", more[2:5], ["H0", "H0", "Sun"], values, net.load.p_mw[more[2:5]])
    ConstControl(net, "load", "p_mw", more[5], "H1 (kW)", values, 0.5)
    ConstControl(net, "load", "scaling", more[5], "Sun", values)
    ConstControl(net, "load", "q_mvar", [more[6]], ["Q"], values, 0.1)
    ConstControl(net, "sgen", "p_mw", solar, ["Sun", "Sun"], values, 0.5)
    ConstControl(net, "storage", "p_mw", battery, "H1 (kW)", values, -0.4)
    ConstControl(net, "gen", "p_mw", plant, "H0", values)
    ConstControl(net, "load", "p_mw", more[7], "Spare", values, in_service=False)
    return net, over_time


def values_like_simbench():
    """Tables of shares, and a column that says what follows which of them. SimBench also turns them into controllers."""
    net, (_, b, c, d, e) = feeder(5)
    for bus, power in ((b, 0.4), (c, 0.2), (d, 0.6)):
        pp.create_load(net, bus, p_mw=power, q_mvar=power / 4)
    pp.create_sgen(net, e, p_mw=0.5, q_mvar=0, sn_mva=0.6, k=1.2)
    pp.create_sgen(net, b, p_mw=0.3, q_mvar=0.1, sn_mva=0.6, k=1.2)
    pp.create_storage(net, c, p_mw=0.2, max_e_mwh=1)
    net.load["profile"], net.sgen["profile"], net.storage["profile"] = ["H0-A", "G1-B", "H0-A", "lost"], ["PV5", "BM2"], "ST1"
    times = pd.date_range("2016-01-01", periods=24, freq="15min")
    names = {"load": ["H0-A_pload", "H0-A_qload", "G1-B_pload", "G1-B_qload"], "renewables": ["PV5", "WP1"],
             "powerplants": ["BM2"], "storage": ["ST1"]}
    net["profiles"] = {kind: values_for(columns, range(24), seed) for seed, (kind, columns) in enumerate(names.items())}

    controlled = copy.deepcopy(net)
    for table, column, suffix in (("load", "p_mw", "_pload"), ("load", "q_mvar", "_qload"), ("sgen", "p_mw", ""), ("storage", "p_mw", "")):
        shares = pd.concat(net.profiles.values(), axis=1)
        follows = net[table].index[(net[table].profile + suffix).isin(shares.columns)]
        absolute = shares[net[table].profile[follows] + suffix].set_axis(follows, axis=1) * net[table][column][follows]
        ConstControl(controlled, table, column, follows, follows, DFData(absolute))
    for shares in net.profiles.values():
        shares.insert(0, "time", times.strftime("%d.%m.%Y %H:%M"))
    return net, lambda net: over_time(net, controlled)


SMALL_FILES = [loads, svc_and_statcom, wards, impedances, dc_lines, switches, slack_generator, short_circuits, faults_to_earth,
               tap_changers, tap_controllers, shunt_steps, names, not_possible_but_off, pi_circuit, single_phases, values_over_time,
               values_like_simbench]
# Which currents go into the files, in tables such as res_bus_sc_3ph_max.
FAULTS = [("3ph", "max"), ("2ph", "min")]


def solved(net, **options):
    generate.run(net, tolerance_mva=1e-9, **options)
    return net


def for_currents(net):
    """A copy for short circuits, with what powerlib says about some kinds of equipment.

    DC lines, wards, and equipment that holds a voltage feed no short circuits. pandapower 3.5.6 fails with DC lines, and
    counts the impedance of wards as another way for the current, just like what an impedance has to earth. Static
    generators with other powers in each phase count like all others, but pandapower leaves them out.
    """
    other = copy.deepcopy(net)
    for table in ("dcline", "ward", "xward", "svc", "ssc", "tcsc", "vsc", "bus_dc"):
        other[table] = other[table][:0]
    other.impedance[[column for column in ("gf_pu", "bf_pu", "gt_pu", "bt_pu") if column in other.impedance]] = 0.0
    for item in net.asymmetric_sgen.itertuples():
        p, q = item.p_a_mw + item.p_b_mw + item.p_c_mw, item.q_a_mvar + item.q_b_mvar + item.q_c_mvar
        size = item.sn_mva if item.sn_mva > 0 else math.hypot(p, q)
        pp.create_sgen(other, item.bus, p_mw=p, q_mvar=q, sn_mva=size, k=1.2, in_service=item.in_service)
    return other


def with_currents(net, faults=FAULTS):
    """Adds pandapower's short-circuit currents.

    Asynchronous generators only count for the highest current, like motors. pandapower also has them in the lowest one.
    """
    net.pop("res_bus_sc", None)
    other = for_currents(net)
    is_asynchronous = other.sgen.get("generator_type", pd.Series(index=other.sgen.index)).isin(["async", "async_doubly_fed"])
    in_service = other.sgen.in_service.copy()
    for fault, case in faults:
        other.sgen["in_service"] = in_service & ((case == "max") | ~is_asynchronous)
        sc.sc.calc_sc(other, fault=fault, case=case, ip=True, ith=True, kappa_method="C")
        net[f"res_bus_sc_{fault}_{case}"] = other.res_bus_sc.copy()
    for case in ("max", "min") if "x0x_max" in net.ext_grid else ():
        sc.sc.calc_sc(other, fault="1ph", case=case)
        found = other.res_bus_sc
        net[f"res_bus_sc_1ph_{case}"] = found[["ikss_ka"]].where(earth_faults.with_way(found) | found.ikss_ka.isna(), 0)
    return net


def without_empty_tables(content):
    """pandapower writes all of its tables and standard types, which takes 100 kB in an empty grid."""
    file = json.loads(content)
    tables = file["_object"]
    for name, value in list(tables.items()):
        if isinstance(value, dict) and value.get("_class") == "DataFrame" and not json.loads(value["_object"])["data"]:
            del tables[name]
    usual = pp.create_empty_network().std_types
    own = {kind: {name: data for name, data in types.items() if name not in usual[kind]}
           for kind, types in tables.pop("std_types").items()}
    if any(own.values()):
        tables["std_types"] = own
    return json.dumps(file, indent=1) + "\n"


def examples():
    """The functions of pandapower.networks that need no input. Most of them make a grid."""
    for name, function in inspect.getmembers(pn, inspect.isfunction):
        needs_input = any(p.default is p.empty and p.kind not in (p.VAR_POSITIONAL, p.VAR_KEYWORD)
                          for p in inspect.signature(function).parameters.values())
        if function.__module__.startswith("pandapower.networks") and not name.startswith("_") and not needs_input:
            yield name


class Inverse:
    """The inverse of a large matrix. pandapower solves one column after the other, which takes minutes."""

    def __init__(self, matrix):
        self.values = splu(matrix.tocsc()).solve(np.eye(matrix.shape[0], dtype=complex))

    def toarray(self):
        return self.values


def save_example(name):
    warnings.filterwarnings("ignore")
    impedance.inv_sparse = Inverse
    built = getattr(pn, name)()
    nets = [net for net in (built if isinstance(built, (list, tuple)) else [built]) if isinstance(net, pp.pandapowerNet)]
    if not nets:
        return
    net, other, to_earth = nets[0], copy.deepcopy(nets[0]), copy.deepcopy(nets[0])
    try:
        solved(net)
    except pp.LoadflowNotConverged:
        print(f"{name}: no solution")
        pp.reset_results(net)
    pp.to_json(net, MORE / f"{name}.json")
    # pandapower starts from the beginning for each generator with a transformer of its own.
    sc.add_data(other, random.Random(name), most_stations=10)
    pp.to_json(with_currents(other), MORE_CURRENTS / f"{name}.json")
    save_earth_faults(name, to_earth)


def save_earth_faults(name, net):
    """Without what pandapower cannot combine with them: generators with a transformer of their own, and inverters."""
    sc.add_data(net, random.Random(name), most_stations=0)
    earth_faults.add_earth_data(net, random.Random(f"earth {name}"))
    net.sgen["in_service"] = False
    pp.to_json(with_currents(net, faults=[]), MORE_EARTH_FAULTS / f"{name}.json")


def measure(folder, **fault):
    times = {}
    for file in sorted(folder.glob("*.json"), key=lambda file: file.stat().st_size):
        if file.name == TIMES:
            continue
        net = for_currents(pp.from_json(file))
        found = []
        # The largest grids take minutes, so once is enough there.
        while len(found) < 10 and sum(found) < 10:
            start = time.perf_counter()
            sc.sc.calc_sc(net, case="max", **fault)
            found.append(time.perf_counter() - start)
        times[file.stem] = 1000 * statistics.median(found)
        print(f"{file.stem:45} {len(net.bus):5} buses {times[file.stem]:9.1f} ms", flush=True)
    (folder / TIMES).write_text(json.dumps(times))


def main(what):
    if what == ["times"]:
        measure(MORE_CURRENTS, fault="3ph", ip=True, ith=True)
        return measure(MORE_EARTH_FAULTS, fault="1ph")
    if what == []:
        SMALL.mkdir(parents=True, exist_ok=True)
        for build in SMALL_FILES:
            built = build()
            net, change = built if isinstance(built, tuple) else (built, lambda net: None)
            with_currents(solved(net, run_control=build is tap_controllers))
            change(net)
            (SMALL / f"{build.__name__}.json").write_text(without_empty_tables(pp.to_json(net)))
        return
    for folder in (MORE, MORE_CURRENTS, MORE_EARTH_FAULTS):
        folder.mkdir(parents=True, exist_ok=True)
    with ProcessPoolExecutor(6) as pool:
        list(pool.map(save_example, examples()))
    for file in sorted(OLDER.glob("*.json")):
        pp.to_json(solved(pp.from_json(file)), MORE / f"{file.stem}.results.json")


if __name__ == "__main__":
    warnings.filterwarnings("ignore")
    main(sys.argv[1:])
