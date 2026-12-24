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


GRIDS = {
    f"small_{build.__name__}": (build, settings)
    for build, settings in [
        (two_bus_line, {}),
        (line_options, {}),
        (generators_and_shunts, {}),
        (two_grid_connections, {}),
        (two_generators_one_bus, {}),
    ]
}
