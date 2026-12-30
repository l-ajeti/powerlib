"""Run pandapower on known grids and save inputs and results as JSON for the tests.

    generate.py            all grids
    generate.py case9      only the named ones
"""
import copy
import json
import math
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pandapower as pp
import pandapower.build_branch as build_branch
import pandapower.networks as pn
import pandapower.pd2ppc as pd2ppc
from pandapower.pypower.idx_brch import F_BUS, T_BUS
from pandapower.pypower.idx_bus import VA, VM
from scipy.sparse import csr_matrix

import small_grids

OUT = Path(__file__).resolve().parents[2] / "tests" / "reference" / "grids"

KNOWN_GRIDS = {
    "case4gs": pn.case4gs,
    "case5": pn.case5,
    "case6ww": pn.case6ww,
    "case9": pn.case9,
    "case14": pn.case14,
    "case30": pn.case30,
    "case_ieee30": pn.case_ieee30,
    "case33bw": pn.case33bw,
    "case39": pn.case39,
    "case57": pn.case57,
    "case118": pn.case118,
    "case300": pn.case300,
    "case1354pegase": pn.case1354pegase,
    "cigre_hv": pn.create_cigre_network_hv,
    "cigre_mv": pn.create_cigre_network_mv,
    "cigre_lv": pn.create_cigre_network_lv,
    "example_simple": pn.example_simple,
    "mv_oberrhein": pn.mv_oberrhein,
}

# pandapower table -> (our name, columns we support)
INPUTS = {
    "bus": ("buses", ["vn_kv", "in_service"]),
    "ext_grid": ("externalGrids", ["bus", "vm_pu", "va_degree", "in_service"]),
    "line": ("lines", ["from_bus", "to_bus", "length_km", "r_ohm_per_km", "x_ohm_per_km", "c_nf_per_km",
                       "g_us_per_km", "max_i_ka", "df", "parallel", "in_service"]),
    "trafo": ("transformers", ["hv_bus", "lv_bus", "sn_mva", "vn_hv_kv", "vn_lv_kv", "vk_percent", "vkr_percent",
                               "pfe_kw", "i0_percent", "shift_degree", "tap_side", "tap_neutral", "tap_pos",
                               "tap_step_percent", "tap_step_degree", "tap_changer_type", "parallel", "df",
                               "in_service"]),
    "trafo3w": ("threeWindingTransformers", [
        "hv_bus", "mv_bus", "lv_bus", "sn_hv_mva", "sn_mv_mva", "sn_lv_mva", "vn_hv_kv", "vn_mv_kv", "vn_lv_kv",
        "vk_hv_percent", "vk_mv_percent", "vk_lv_percent", "vkr_hv_percent", "vkr_mv_percent", "vkr_lv_percent", "pfe_kw",
        "i0_percent", "shift_mv_degree", "shift_lv_degree", "tap_side", "tap_neutral", "tap_pos", "tap_step_percent",
        "tap_step_degree", "tap_changer_type", "tap_at_star_point", "in_service"]),
    "load": ("loads", ["bus", "p_mw", "q_mvar", "scaling", "in_service"]),
    "sgen": ("staticGenerators", ["bus", "p_mw", "q_mvar", "scaling", "in_service"]),
    "gen": ("generators", ["bus", "p_mw", "vm_pu", "min_q_mvar", "max_q_mvar", "scaling", "in_service"]),
    "shunt": ("shunts", ["bus", "p_mw", "q_mvar", "vn_kv", "step", "in_service"]),
    "switch": ("switches", ["bus", "element", "et", "closed"]),
}
RESULTS = {
    "bus": ["vm_pu", "va_degree", "p_mw", "q_mvar"],
    "ext_grid": ["p_mw", "q_mvar"],
    "line": ["p_from_mw", "q_from_mvar", "p_to_mw", "q_to_mvar", "pl_mw", "ql_mvar", "i_from_ka", "i_to_ka",
             "loading_percent"],
    "trafo": ["p_hv_mw", "q_hv_mvar", "p_lv_mw", "q_lv_mvar", "pl_mw", "ql_mvar", "i_hv_ka", "i_lv_ka",
              "loading_percent"],
    "trafo3w": ["p_hv_mw", "q_hv_mvar", "p_mv_mw", "q_mv_mvar", "p_lv_mw", "q_lv_mvar", "pl_mw", "ql_mvar", "i_hv_ka",
                "i_mv_ka", "i_lv_ka", "loading_percent"],
    "gen": ["p_mw", "q_mvar", "vm_pu", "va_degree"],
    "shunt": ["p_mw", "q_mvar"],
}
NOT_ELECTRICAL = {"poly_cost", "pwl_cost", "measurement", "controller", "group", "characteristic",
                  "trafo_characteristic_table", "q_capability_curve_table", "q_capability_characteristic"}


magnetising_admittance = build_branch._calc_y_from_dataframe


def keep_sign_of_i0(mode, trafo_df, *args, **kwargs):
    """A negative i0_percent means capacitive. pandapower 3.5.6 ignores the sign, which its develop branch has fixed.

    See https://github.com/e2nIEE/pandapower/issues/3110. Only case118 and case300 are affected.
    """
    g, b = magnetising_admittance(mode, trafo_df, *args, **kwargs)
    i0 = np.asarray(build_branch.get_trafo_values(trafo_df, "i0_percent"), dtype=float)
    return g, np.where(i0 < 0, np.abs(b), b)


build_branch._calc_y_from_dataframe = keep_sign_of_i0


add_open_ends = pd2ppc._branches_with_oos_buses


def start_open_ends_at_known_voltages(net, ppc, dc=False):
    """A line to a bus out of service is open at that end. This starts it at the voltage of the other end.

    With init="results", pandapower starts it at an angle of 0. If the rest of the grid is at another one, it can end where
    the open end has no voltage at all, or find no solution.
    """
    known = len(ppc["bus"])
    add_open_ends(net, ppc, dc)
    if net._options["init_va_degree"] != "results":
        return
    for end, other in ((F_BUS, T_BUS), (T_BUS, F_BUS)):
        lines = ppc["branch"][ppc["branch"][:, end].real >= known].real.astype(int)
        for column in (VM, VA):
            ppc["bus"][lines[:, end], column] = ppc["bus"][lines[:, other], column]


pd2ppc._branches_with_oos_buses = start_open_ends_at_known_voltages


def is_stand_in(rating):
    """Whether a rating in MVA only says that none is known, as in grids from MATPOWER."""
    return (rating == 99.999) | (rating == 9999) | (abs(rating / 9900 - 1) < 0.001)


def camel(name):
    head, *rest = name.split("_")
    return head + "".join(part[:1].upper() + part[1:] for part in rest)


def clean(value):
    if value is None or value is pd.NA or (isinstance(value, str) and value in ("None", "nan")):
        return None
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (int, np.integer)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        return float(value) if math.isfinite(value) else None
    return str(value)


def rows(frame, columns, keep_missing=False):
    present = [c for c in columns if c in frame.columns]
    out = []
    for index, row in zip(frame.index, frame[present].astype(object).itertuples(index=False)):
        item = {"id": int(index)}
        for column, value in zip(present, row):
            value = clean(value)
            if value is not None or keep_missing:
                item[camel(column)] = value
        out.append(item)
    return out


def refuse_unsupported(name, net):
    for table, frame in net.items():
        if not isinstance(frame, pd.DataFrame) or not len(frame) or table.startswith(("res_", "_")):
            continue
        if table not in INPUTS and table not in NOT_ELECTRICAL:
            raise ValueError(f"{name}: table '{table}' has {len(frame)} rows, but we do not model it")
    voltage_dependent = [c for c in net.load.columns if c.startswith("const_") and net.load[c].fillna(0).any()]
    if voltage_dependent:
        raise ValueError(f"{name}: voltage-dependent loads {voltage_dependent}")
    if "slack" in net.gen and net.gen.slack.fillna(False).any():
        raise ValueError(f"{name}: generator used as slack")
    if "z_ohm" in net.switch and net.switch.z_ohm.fillna(0).any():
        raise ValueError(f"{name}: switch with impedance")


def admittance(net):
    """pandapower's admittance matrix by bus group, without its helper buses for open ends and three windings."""
    internal = net._ppc["internal"]
    matrix = internal["Ybus"].toarray()
    lookup = net._pd2ppc_lookups["bus"]
    groups = [[] for _ in range(len(matrix))]
    for bus in net.bus.index[net.bus.in_service]:
        if 0 <= lookup[bus] < len(matrix) and not math.isnan(net.res_bus.vm_pu.at[bus]):
            groups[lookup[bus]].append(int(bus))
            assert abs(abs(internal["V"][lookup[bus]]) - net.res_bus.vm_pu.at[bus]) < 1e-9, "wrong bus mapping"
    real = [i for i, group in enumerate(groups) if group]
    helper = [i for i, group in enumerate(groups) if not group]
    if helper:
        inverse = np.linalg.inv(matrix[np.ix_(helper, helper)])
        reduced = matrix[np.ix_(real, real)] - matrix[np.ix_(real, helper)] @ inverse @ matrix[np.ix_(helper, real)]
    else:
        reduced = matrix[np.ix_(real, real)]
    entries = csr_matrix(reduced).tocoo()
    return {"buses": [groups[i] for i in real], "row": entries.row.tolist(), "col": entries.col.tolist(),
            "g": entries.data.real.tolist(), "b": entries.data.imag.tolist()}


def run(net, **options):
    """Solves a grid. With an SVC or a STATCOM (ssc), pandapower has to start from the solution without it."""
    options.update(calculate_voltage_angles=True, max_iteration=50, numba=False)
    tables = [table for table in ("svc", "ssc") if table in net and net[table].in_service.any()]
    if not tables:
        pp.runpp(net, init="dc", **options)
        return
    first = copy.deepcopy(net)
    for table in tables:
        first[table]["in_service"] = False
    pp.runpp(first, init="dc", **options)
    net.update({name: table for name, table in first.items() if name.startswith("res_")})
    start = net.res_bus.loc[net.ssc.bus]
    net.res_ssc["vm_internal_pu"], net.res_ssc["va_internal_degree"] = start.vm_pu.values, start.va_degree.values
    pp.runpp(net, init="results", **options)


def solve(net, transformer_model="t", reactive_limits=False, tolerance_mva=1e-8):
    run(net, tolerance_mva=tolerance_mva, trafo_model=transformer_model, enforce_q_lims=reactive_limits)


def reference(name, net, transformer_model="t", reactive_limits=False, tolerance_mva=1e-8):
    refuse_unsupported(name, net)
    solve(net, transformer_model, reactive_limits, tolerance_mva)
    doc = {
        "name": name,
        "source": f"pandapower {pp.__version__}",
        "settings": {"transformerModel": transformer_model, "enforceReactiveLimits": reactive_limits},
        "frequencyHz": float(net.f_hz),
        "baseMva": float(net.sn_mva),
    }
    # Few grids have transformers with three windings.
    present = [table for table in INPUTS if table != "trafo3w" or len(net.trafo3w)]
    for table in present:
        ours, columns = INPUTS[table]
        doc[ours] = rows(net[table], columns)
    doc["expected"] = {INPUTS[t][0]: rows(net[f"res_{t}"], c, keep_missing=True) for t, c in RESULTS.items() if t in present}
    return doc


def text(value, depth=0):
    """JSON with one element per line, so changes are easy to review."""
    if isinstance(value, dict) and depth < 2 and "id" not in value:
        body = ",\n".join(f"{json.dumps(k)}: {text(v, depth + 1)}" for k, v in value.items())
        return "{\n" + body + "\n}"
    if isinstance(value, list) and value and isinstance(value[0], dict):
        return "[\n" + ",\n".join(json.dumps(v, allow_nan=False) for v in value) + "\n]"
    return json.dumps(value, allow_nan=False)


def main(wanted):
    OUT.mkdir(parents=True, exist_ok=True)
    grids = {**{k: (v, {}) for k, v in KNOWN_GRIDS.items()}, **small_grids.GRIDS}
    unknown = set(wanted) - set(grids)
    if unknown:
        sys.exit(f"unknown grids: {sorted(unknown)}")
    for name in wanted or grids:
        build, settings = grids[name]
        net = build()
        doc = {**reference(name, net, **settings), "admittance": admittance(net)}
        (OUT / f"{name}.json").write_text(text(doc) + "\n")
        print(f"{name:24} {len(doc['buses']):5} buses")


if __name__ == "__main__":
    main(sys.argv[1:])
