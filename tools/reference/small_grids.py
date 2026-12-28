"""Small hand-made grids, each covering a few modelling options."""
import math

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


# The resistances are 2% of each impedance, so that power-grid-model gives exact results. See independent.py.
THREE_WINDINGS = dict(
    sn_hv_mva=63, sn_mv_mva=40, sn_lv_mva=25, vn_hv_kv=110, vn_mv_kv=20, vn_lv_kv=10, vk_hv_percent=11, vk_mv_percent=6.5,
    vk_lv_percent=17.5, vkr_hv_percent=0.22, vkr_mv_percent=0.13, vkr_lv_percent=0.35, pfe_kw=35, i0_percent=0.1)


def three_windings(net, hv, mv, lv, tap=None, **options):
    """A tap changer is given as (side, position, step in percent, step in degrees, type). The neutral position is 1."""
    if tap:
        side, position, percent, degree, kind = tap
        options.update(tap_side=side, tap_pos=position, tap_neutral=1, tap_step_percent=percent, tap_step_degree=degree,
                       tap_changer_type=kind)
    return pp.create_transformer3w_from_parameters(net, hv, mv, lv, **{**THREE_WINDINGS, **options})


def three_winding_transformers():
    """Tap changers on each side, at the bus or at the star point, phase shifts, both standard types and odd nameplates."""
    net = pp.create_empty_network(f_hz=50, sn_mva=10)
    hv = pp.create_bus(net, 110)
    pp.create_ext_grid(net, hv, vm_pu=1.02, va_degree=5)

    def unit(p_mv, p_lv, mv_kv=20, lv_kv=10, std_type=None, **options):
        mv, lv = pp.create_bus(net, mv_kv), pp.create_bus(net, lv_kv)
        if std_type:
            pp.create_transformer3w(net, hv, mv, lv, std_type, **options)
        else:
            three_windings(net, hv, mv, lv, **options)
        pp.create_load(net, mv, p_mw=p_mv, q_mvar=0.3 * p_mv)
        pp.create_load(net, lv, p_mw=p_lv, q_mvar=0.2 * p_lv)
        return mv, lv

    unit(25, 12)
    unit(18, 15, std_type="63/25/38 MVA 110/20/10 kV", tap_pos=-3)
    unit(12, 20, lv_kv=10, mv_kv=10, std_type="63/25/38 MVA 110/10/10 kV", tap_pos=4)
    unit(20, 10, shift_mv_degree=0, shift_lv_degree=150)
    unit(20, 10, shift_mv_degree=150, shift_lv_degree=330, vn_hv_kv=115, vn_mv_kv=21, vn_lv_kv=10.5)
    for star in (False, True):
        unit(22, 11, tap=("hv", 5, 1.2, 0, "Ratio"), tap_at_star_point=star)
        unit(22, 11, tap=("mv", -4, 1.5, 0, "Ratio"), tap_at_star_point=star, shift_mv_degree=150)
        unit(22, 11, tap=("lv", 6, 0.8, 0, "Ratio"), tap_at_star_point=star, shift_lv_degree=30)
        unit(15, 9, tap=("mv", 4, 1.25, 90, "Ratio"), tap_at_star_point=star)
        unit(15, 9, tap=("hv", -3, 1.25, 60, "Ratio"), tap_at_star_point=star)
    unit(15, 9, tap=("hv", 3, 0, 1.5, "Ideal"))
    unit(15, 9, tap=("lv", -2, 0, 2, "Ideal"))
    # The medium-voltage winding has a negative share here, then hardly any at all.
    unit(30, 8, sn_mv_mva=63, sn_lv_mva=63, vk_hv_percent=10.5, vk_mv_percent=6.5, vk_lv_percent=17.5)
    unit(30, 8, sn_mv_mva=63, sn_lv_mva=63, vk_hv_percent=10, vk_mv_percent=6, vk_lv_percent=16.001,
         vkr_hv_percent=0.3, vkr_mv_percent=0.18, vkr_lv_percent=0.48)
    unit(10, 5, i0_percent=0, pfe_kw=0)
    unit(10, 5, i0_percent=0.02)
    pp.create_transformer3w_from_parameters(
        net, hv, *unit(1, 1), **{**THREE_WINDINGS, "vk_hv_percent": 12}, in_service=False)
    return net


def three_winding_supply():
    """Supply from the medium-voltage side, a generator at the low-voltage side, and another transformer in parallel."""
    net = pp.create_empty_network(f_hz=50, sn_mva=100)
    hv, far, mv, lv, tertiary = [pp.create_bus(net, kv) for kv in (110, 110, 20, 10, 10)]
    pp.create_ext_grid(net, mv, vm_pu=1.01, va_degree=-150)
    three_windings(net, hv, mv, lv, tap=("hv", -2, 1.5, 0, "Ratio"), shift_mv_degree=150, shift_lv_degree=30)
    three_windings(net, hv, mv, tertiary, tap=("mv", 3, 1.5, 0, "Ratio"), shift_mv_degree=150, shift_lv_degree=330)
    transformer(net, hv, mv, SUBSTATION, shift_degree=150)
    pp.create_line_from_parameters(net, hv, far, length_km=35, **OVERHEAD)
    pp.create_gen(net, lv, p_mw=8, vm_pu=1.02)
    pp.create_shunt(net, tertiary, q_mvar=-4, p_mw=0.05)
    for bus, p in ((far, 30), (mv, 5), (lv, 3)):
        pp.create_load(net, bus, p_mw=p, q_mvar=0.25 * p)
    return net


def switch(net, bus, element, kind, closed=False):
    """Kind is "b" for another bus, "l" for a line, "t" for a transformer and "t3" for one with three windings."""
    pp.create_switch(net, bus, element, kind, closed)


def joined_buses():
    """Closed switches in a chain and in a ring, sources that share a node, and a line next to a closed switch."""
    net = pp.create_empty_network(f_hz=50, sn_mva=10)
    a1, a2, b1, b2, b3, c1, c2, d, off, cut_off = buses(net, 10, 110)
    net.bus.loc[off, "in_service"] = False
    for bus in (a1, a2):
        pp.create_ext_grid(net, bus, vm_pu=1.02)
    for f, t, km in ((a1, b1, 30), (a2, b3, 20), (b2, c1, 25), (b3, c2, 15), (c1, d, 8)):
        pp.create_line_from_parameters(net, f, t, length_km=km, **OVERHEAD)
    for bus, other in ((a1, a2), (b1, b2), (b2, b3), (b3, b1), (c1, d), (c2, off), (off, cut_off)):
        switch(net, bus, other, "b", closed=True)
    switch(net, c1, c2, "b")
    pp.create_gen(net, a2, p_mw=5, vm_pu=1.02, min_q_mvar=-60, max_q_mvar=60)
    pp.create_gen(net, b2, p_mw=20, vm_pu=1.01, min_q_mvar=-10, max_q_mvar=10)
    pp.create_gen(net, b3, p_mw=10, vm_pu=1.01, min_q_mvar=-10, max_q_mvar=30)
    for bus, p in ((a2, 4), (b1, 35), (b3, 10), (c1, 15), (c2, 12), (d, 8), (cut_off, 3)):
        pp.create_load(net, bus, p_mw=p, q_mvar=0.3 * p)
    pp.create_sgen(net, b2, p_mw=6, q_mvar=1)
    pp.create_shunt(net, b3, q_mvar=-5, p_mw=0.1)
    pp.create_shunt(net, d, q_mvar=4)
    return net


def open_lines():
    """Lines that are open at one end or both, and lines to buses that are out of service or have no supply."""
    net = pp.create_empty_network(f_hz=50, sn_mva=1)
    a, b, c, off, cut_off = buses(net, 5, 20)
    net.bus.loc[off, "in_service"] = False
    pp.create_ext_grid(net, a, vm_pu=1.02)

    def line(f, t, km, open_at=(), **options):
        index = pp.create_line_from_parameters(net, f, t, length_km=km, **CABLE, **options)
        for bus in (f, t):
            switch(net, bus, index, "l", closed=bus not in open_at)

    line(a, b, 4)
    line(a, b, 5, open_at=[b], parallel=2, g_us_per_km=5)
    line(a, b, 6, open_at=[a], df=0.7)
    line(a, b, 7, open_at=[a, b])
    line(b, c, 3)
    line(c, a, 9, open_at=[c])
    line(a, off, 8)
    line(off, cut_off, 2)
    line(cut_off, b, 2, open_at=[b])
    for bus, p in ((b, 2), (c, 1.5), (off, 1), (cut_off, 0.5)):
        pp.create_load(net, bus, p_mw=p, q_mvar=0.3 * p)
    return net


def open_transformers():
    """Transformers that are open on one side or both, and two to a bus that is out of service."""
    net = pp.create_empty_network(f_hz=50, sn_mva=10)
    hv, mv, lv, off, cut_off = [pp.create_bus(net, kv) for kv in (110, 20, 0.4, 0.4, 0.4)]
    net.bus.loc[off, "in_service"] = False
    pp.create_ext_grid(net, hv, vm_pu=1.03, va_degree=10)

    def unit(high, low, base, open_at=(), **options):
        transformer(net, high, low, base, shift_degree=150, tap_side="hv", tap_neutral=0, tap_step_percent=1.5,
                    tap_changer_type="Ratio", **{"tap_pos": 0, **options})
        for bus in (high, low):
            switch(net, bus, net.trafo.index[-1], "t", closed=bus not in open_at)

    for open_at in ([], [mv], [hv], [hv, mv]):
        unit(hv, mv, SUBSTATION, open_at, tap_pos=3)
    unit(mv, lv, DISTRIBUTION, parallel=2)
    unit(mv, lv, DISTRIBUTION, [lv], parallel=2, tap_pos=-2)
    unit(mv, lv, DISTRIBUTION, [mv], i0_percent=-0.8)
    unit(mv, off, DISTRIBUTION)
    unit(mv, off, DISTRIBUTION, [off])
    unit(mv, cut_off, DISTRIBUTION, [mv])
    for bus, p in ((mv, 9), (lv, 0.5), (cut_off, 0.1)):
        pp.create_load(net, bus, p_mw=p, q_mvar=0.3 * p)
    return net


def open_three_windings():
    """Three windings with one, two or all of them open, and next to buses that are out of service or have no supply."""
    net = pp.create_empty_network(f_hz=50, sn_mva=10)
    hv, mv, lv = [pp.create_bus(net, kv) for kv in (110, 20, 10)]
    pp.create_ext_grid(net, hv, vm_pu=1.03, va_degree=10)

    def unit(open_at=(), mv=mv, lv=lv, **options):
        index = three_windings(net, hv, mv, lv, shift_mv_degree=150, shift_lv_degree=330,
                               tap=("hv", 3, 1.5, 0, "Ratio"), **options)
        for bus in (hv, mv, lv):
            switch(net, bus, index, "t3", closed=bus not in open_at)

    for open_at in ([], [hv], [mv], [lv], [hv, mv], [hv, lv], [mv, lv], [hv, mv, lv]):
        unit(open_at)
    alone, alone_too, off, off_too, cut_off = [pp.create_bus(net, kv) for kv in (20, 10, 20, 10, 10)]
    net.bus.loc[[off, off_too], "in_service"] = False
    unit(mv=alone, lv=alone_too)
    unit(mv=off, lv=pp.create_bus(net, 10))
    unit(mv=pp.create_bus(net, 20), lv=off_too)
    unit(mv=off, lv=off_too)
    unit([cut_off], lv=cut_off)
    for bus, p in ((mv, 60), (lv, 30), (alone, 10), (alone_too, 4), (cut_off, 5)):
        pp.create_load(net, bus, p_mw=p, q_mvar=0.3 * p)
    return net


def sections_without_supply():
    """Two sections with everything that a grid can have, one behind open switches and one with its external grid off."""
    net = pp.create_empty_network(f_hz=50, sn_mva=1)
    a, b = buses(net, 2, 20)
    pp.create_ext_grid(net, a, vm_pu=1.01)
    pp.create_line_from_parameters(net, a, b, length_km=4, **CABLE)
    pp.create_load(net, b, p_mw=2, q_mvar=0.5)
    for grid in (None, False):
        c, d, e = [pp.create_bus(net, kv) for kv in (20, 20, 0.4)]
        line = pp.create_line_from_parameters(net, c, d, length_km=3, **CABLE)
        transformer(net, d, e, DISTRIBUTION, shift_degree=150)
        pp.create_load(net, e, p_mw=0.2, q_mvar=0.05)
        pp.create_sgen(net, d, p_mw=0.4)
        pp.create_gen(net, c, p_mw=0.3, vm_pu=1.02)
        pp.create_shunt(net, d, q_mvar=-0.2)
        if grid is None:
            tie = pp.create_line_from_parameters(net, b, c, length_km=2, **CABLE)
            switch(net, c, tie, "l")
            switch(net, b, d, "b")
        else:
            pp.create_ext_grid(net, c, in_service=grid)
            switch(net, d, line, "l")
    return net


def reactive_limits():
    """Generators at their upper limit, at their lower limit, within limits and with only one limit or none."""
    net = pp.create_empty_network(f_hz=50, sn_mva=100)
    a, at_most, at_least, within, pair1, pair2, one_limit, free = buses(net, 8, 110)
    pp.create_ext_grid(net, a, vm_pu=1.01)
    for f, t, km in ((a, at_most, 40), (at_most, at_least, 35), (at_least, a, 45), (a, within, 50), (within, pair1, 30),
                     (pair2, one_limit, 25), (one_limit, a, 40), (within, free, 30)):
        pp.create_line_from_parameters(net, f, t, length_km=km, **OVERHEAD)
    switch(net, pair1, pair2, "b", closed=True)
    for bus, p, vm, low, high in (
        (at_most, 20, 1.03, -10, 5), (at_least, 15, 0.98, -2, 12), (within, 30, 1.01, -40, 40),
        (pair1, 10, 1.04, -5, 5), (pair1, 8, 1.04, 3, 3), (pair2, 12, 1.04, 0, 6), (one_limit, 5, 1.03, math.nan, 2),
        (free, 10, 1.02, math.nan, math.nan),
    ):
        pp.create_gen(net, bus, p_mw=p, vm_pu=vm, min_q_mvar=low, max_q_mvar=high)
    for bus, p in ((at_most, 50), (at_least, 10), (within, 40), (pair1, 25), (pair2, 20), (one_limit, 30), (free, 15)):
        pp.create_load(net, bus, p_mw=p, q_mvar=0.35 * p)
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
    "small_joined_buses": (joined_buses, {}),
    "small_open_lines": (open_lines, {}),
    "small_open_transformers_t": (open_transformers, {"transformer_model": "t"}),
    "small_open_transformers_pi": (open_transformers, {"transformer_model": "pi"}),
    "small_sections_without_supply": (sections_without_supply, {}),
    "small_three_windings_t": (three_winding_transformers, {"transformer_model": "t"}),
    "small_three_windings_pi": (three_winding_transformers, {"transformer_model": "pi"}),
    "small_three_windings_supply": (three_winding_supply, {}),
    "small_open_three_windings_t": (open_three_windings, {"transformer_model": "t"}),
    "small_open_three_windings_pi": (open_three_windings, {"transformer_model": "pi"}),
    "small_reactive_limits": (reactive_limits, {"reactive_limits": True}),
}
