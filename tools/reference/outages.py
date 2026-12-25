"""Takes out every line and transformer of a few grids in turn, and saves what pandapower calculates."""
import json

import pandapower as pp

from generate import KNOWN_GRIDS, OUT, solve

GRIDS = ["cigre_hv", "case39", "case57"]


def outage(net, table, index):
    """Lowest voltage, highest voltage, buses without supply and losses. None if there is no solution."""
    net[table].at[index, "in_service"] = False
    try:
        solve(net)
    except pp.LoadflowNotConverged:
        return None
    finally:
        net[table].at[index, "in_service"] = True
    voltages = net.res_bus.vm_pu
    losses = net.res_line.pl_mw.sum() + net.res_trafo.pl_mw.sum()
    return [float(voltages.min()), float(voltages.max()), int(voltages.isna().sum()), float(losses)]


def main():
    lines = []
    for name in GRIDS:
        net = KNOWN_GRIDS[name]()
        for table, ours in [("line", "lines"), ("trafo", "transformers")]:
            rows = ",\n".join(json.dumps(outage(net, table, index)) for index in net[table].index)
            lines.append(f'"{name} {ours}": [\n{rows}\n]')
    (OUT.parent / "outages.json").write_text("{\n" + ",\n".join(lines) + "\n}\n")


if __name__ == "__main__":
    main()
