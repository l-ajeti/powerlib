"""Small hand-made grids, each covering a few modelling options."""
import pandapower as pp

CABLE = dict(r_ohm_per_km=0.208, x_ohm_per_km=0.08, c_nf_per_km=261.0, max_i_ka=0.27)
OVERHEAD = dict(r_ohm_per_km=0.0949, x_ohm_per_km=0.38, c_nf_per_km=9.2, max_i_ka=0.74)


def buses(net, count, kv):
    return [pp.create_bus(net, vn_kv=kv) for _ in range(count)]


def two_bus_line():
    net = pp.create_empty_network(f_hz=50, sn_mva=1)
    a, b = buses(net, 2, 20)
    pp.create_ext_grid(net, a, vm_pu=1.02, va_degree=10)
    pp.create_line_from_parameters(net, a, b, length_km=3, **CABLE)
    pp.create_load(net, b, p_mw=2, q_mvar=0.5)
    return net


def line_options():
    """Parallel lines, line losses to earth, derating, scaling and out-of-service equipment."""
    net = pp.create_empty_network(f_hz=50, sn_mva=1)
    a, b, c = buses(net, 3, 20)
    pp.create_ext_grid(net, a, vm_pu=1.01)
    pp.create_line_from_parameters(net, a, b, length_km=4, parallel=2, df=0.8, g_us_per_km=5, **CABLE)
    pp.create_line_from_parameters(net, b, c, length_km=2.5, **CABLE)
    pp.create_line_from_parameters(net, a, c, length_km=5, in_service=False, **CABLE)
    pp.create_load(net, b, p_mw=3, q_mvar=1, scaling=0.6)
    pp.create_load(net, b, p_mw=0.4, q_mvar=-0.1)
    pp.create_load(net, c, p_mw=9, q_mvar=9, in_service=False)
    pp.create_load(net, c, p_mw=1.5, q_mvar=0.3)
    pp.create_sgen(net, c, p_mw=0.7, q_mvar=0.1, scaling=1.2)
    return net


def generators_and_shunts():
    net = pp.create_empty_network(f_hz=60, sn_mva=100)
    a, b, c, d = buses(net, 4, 110)
    pp.create_ext_grid(net, a, vm_pu=1.03)
    for f, t, km in ((a, b, 40), (b, c, 30), (c, d, 25), (d, a, 60)):
        pp.create_line_from_parameters(net, f, t, length_km=km, **OVERHEAD)
    pp.create_gen(net, c, p_mw=40, vm_pu=1.02, min_q_mvar=-30, max_q_mvar=30)
    pp.create_gen(net, d, p_mw=70, vm_pu=0.9, in_service=False)
    pp.create_load(net, b, p_mw=60, q_mvar=20)
    pp.create_load(net, d, p_mw=35, q_mvar=12)
    pp.create_shunt(net, b, q_mvar=-8, p_mw=0.1, step=2, vn_kv=115)
    pp.create_shunt(net, d, q_mvar=5)
    return net


def two_grid_connections():
    net = pp.create_empty_network(f_hz=50, sn_mva=1)
    a, b, c = buses(net, 3, 110)
    pp.create_ext_grid(net, a, vm_pu=1.02, va_degree=0)
    pp.create_ext_grid(net, c, vm_pu=1.0, va_degree=-3)
    pp.create_line_from_parameters(net, a, b, length_km=30, **OVERHEAD)
    pp.create_line_from_parameters(net, b, c, length_km=20, **OVERHEAD)
    pp.create_load(net, b, p_mw=50, q_mvar=10)
    pp.create_load(net, c, p_mw=5, q_mvar=1)
    return net


def two_generators_one_bus():
    """Shows how reactive power is shared between generators on one bus."""
    net = pp.create_empty_network(f_hz=50, sn_mva=100)
    a, b = buses(net, 2, 110)
    pp.create_ext_grid(net, a, vm_pu=1.0)
    pp.create_line_from_parameters(net, a, b, length_km=50, **OVERHEAD)
    pp.create_gen(net, b, p_mw=20, vm_pu=1.03, min_q_mvar=-10, max_q_mvar=10)
    pp.create_gen(net, b, p_mw=10, vm_pu=1.03, min_q_mvar=-10, max_q_mvar=50)
    pp.create_load(net, b, p_mw=45, q_mvar=15)
    return net


DISTRIBUTION = dict(sn_mva=0.4, vn_hv_kv=20, vn_lv_kv=0.4, vk_percent=6, vkr_percent=1.425, pfe_kw=1.35,
                    i0_percent=0.3375)
SUBSTATION = dict(sn_mva=25, vn_hv_kv=110, vn_lv_kv=20, vk_percent=12, vkr_percent=0.41, pfe_kw=14, i0_percent=0.07)


def transformer(net, hv, lv, base, **options):
    pp.create_transformer_from_parameters(net, hv, lv, **{**base, **options})


def one_transformer():
    net = pp.create_empty_network(f_hz=50, sn_mva=1)
    hv, lv = pp.create_bus(net, 20), pp.create_bus(net, 0.4)
    pp.create_ext_grid(net, hv, vm_pu=1.02)
    transformer(net, hv, lv, DISTRIBUTION, shift_degree=150)
    pp.create_load(net, lv, p_mw=0.25, q_mvar=0.1)
    return net


def transformer_taps():
    """Taps on either side, rated voltages that differ from the buses, parallel units and circulating current."""
    net = pp.create_empty_network(f_hz=50, sn_mva=10)
    hv, *lv = [pp.create_bus(net, 110)] + buses(net, 5, 20)
    pp.create_ext_grid(net, hv, vm_pu=1.01, va_degree=5)
    transformer(net, hv, lv[0], SUBSTATION, tap_side="hv", tap_neutral=0, tap_pos=-2, tap_step_percent=1.5,
                tap_changer_type="Ratio")
    transformer(net, hv, lv[1], SUBSTATION, tap_side="lv", tap_neutral=0, tap_pos=3, tap_step_percent=2.5,
                tap_changer_type="Ratio", shift_degree=150)
    transformer(net, hv, lv[2], SUBSTATION, vn_hv_kv=115, vn_lv_kv=21, tap_side="hv", tap_neutral=5, tap_pos=8,
                tap_step_percent=1.25, tap_changer_type="Ratio")
    transformer(net, hv, lv[3], SUBSTATION, parallel=2, df=0.9)
    transformer(net, hv, lv[3], SUBSTATION, in_service=False)
    for position in (-1, 2):
        transformer(net, hv, lv[4], SUBSTATION, tap_side="hv", tap_neutral=0, tap_pos=position, tap_step_percent=1.5,
                    tap_changer_type="Ratio")
    for bus, p in zip(lv, (18, 15, 12, 30, 20)):
        pp.create_load(net, bus, p_mw=p, q_mvar=0.3 * p)
    return net


def transformer_phase_shifters():
    """A meshed grid with two ideal phase shifters and two cross regulators."""
    net = pp.create_empty_network(f_hz=50, sn_mva=100)
    a, b, d = buses(net, 3, 380)
    c, e = pp.create_bus(net, 220), pp.create_bus(net, 110)
    pp.create_ext_grid(net, a, vm_pu=1.02)
    for f, t, km in ((a, b, 60), (a, d, 80)):
        pp.create_line_from_parameters(net, f, t, length_km=km, r_ohm_per_km=0.03, x_ohm_per_km=0.25, c_nf_per_km=14,
                                       max_i_ka=2.5)
    large = dict(sn_mva=600, vn_hv_kv=380, vn_lv_kv=220, vk_percent=14, vkr_percent=0.25, pfe_kw=150, i0_percent=0.04)
    transformer(net, a, c, large, tap_side="hv", tap_neutral=0, tap_pos=4, tap_step_percent=1.25, tap_step_degree=90,
                tap_changer_type="Ratio")
    transformer(net, b, c, large, tap_side="hv", tap_neutral=0, tap_pos=-3, tap_step_degree=0.8,
                tap_changer_type="Ideal")
    transformer(net, b, d, large, vn_lv_kv=380, tap_side="lv", tap_neutral=1, tap_pos=4, tap_step_degree=1.5,
                tap_changer_type="Ideal")
    transformer(net, c, e, large, vn_hv_kv=220, vn_lv_kv=110, sn_mva=300, tap_side="lv", tap_neutral=0, tap_pos=-3,
                tap_step_percent=1.5, tap_step_degree=60, tap_changer_type="Ratio", shift_degree=330)
    for bus, p in ((c, 200), (d, 150), (e, 180)):
        pp.create_load(net, bus, p_mw=p, q_mvar=0.2 * p)
    return net


def transformer_no_load_current():
    """Capacitive no-load current, iron losses without current, too little current for the losses, and neither."""
    net = pp.create_empty_network(f_hz=50, sn_mva=1)
    hv, *lv = [pp.create_bus(net, 20)] + buses(net, 4, 0.4)
    pp.create_ext_grid(net, hv)
    for bus, i0, pfe in zip(lv, (-0.8, 0, 0.2, 0), (1.35, 1.35, 1.35, 0)):
        transformer(net, hv, bus, DISTRIBUTION, i0_percent=i0, pfe_kw=pfe)
        pp.create_load(net, bus, p_mw=0.2, q_mvar=0.05)
    return net


def transformer_step_up():
    """Supply comes from the low-voltage side of one transformer and a generator feeds in through another."""
    net = pp.create_empty_network(f_hz=50, sn_mva=1)
    supply, hv, plant = pp.create_bus(net, 10), pp.create_bus(net, 110), pp.create_bus(net, 20)
    pp.create_ext_grid(net, supply, vm_pu=1.03, va_degree=20)
    transformer(net, hv, supply, SUBSTATION, vn_lv_kv=10, shift_degree=150)
    transformer(net, hv, plant, SUBSTATION, shift_degree=30)
    pp.create_gen(net, plant, p_mw=12, vm_pu=1.02)
    pp.create_load(net, hv, p_mw=25, q_mvar=6)
    return net


GRIDS = {
    "small_two_bus_line": (two_bus_line, {}),
    "small_line_options": (line_options, {}),
    "small_generators_and_shunts": (generators_and_shunts, {}),
    "small_two_grid_connections": (two_grid_connections, {}),
    "small_two_generators_one_bus": (two_generators_one_bus, {}),
    "small_transformer_t": (one_transformer, {"transformer_model": "t"}),
    "small_transformer_pi": (one_transformer, {"transformer_model": "pi"}),
    "small_transformer_taps": (transformer_taps, {}),
    "small_transformer_phase_shifters": (transformer_phase_shifters, {}),
    "small_transformer_no_load_current": (transformer_no_load_current, {}),
    "small_transformer_step_up": (transformer_step_up, {}),
}
