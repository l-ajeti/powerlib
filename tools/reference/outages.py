"""Takes out every line and transformer of a few grids in turn, and saves what pandapower calculates."""
import json

import pandapower as pp

from generate import KNOWN_GRIDS, OUT, solve
from small_grids import three_winding_supply

GRIDS = {name: KNOWN_GRIDS[name] for name in ["cigre_hv", "case39", "case57"]}
GRIDS["small_three_windings_supply"] = three_winding_supply
KINDS = {"line": "lines", "trafo": "transformers", "trafo3w": "threeWindingTransformers"}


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
    losses = sum(net[f"res_{kind}"].pl_mw.sum() for kind in KINDS)
    return [float(voltages.min()), float(voltages.max()), int(voltages.isna().sum()), float(losses)]


def main():
    lines = []
    for name, build in GRIDS.items():
        net = build()
        for table, ours in KINDS.items():
            rows = ",\n".join(json.dumps(outage(net, table, index)) for index in net[table].index)
            if rows:
                lines.append(f'"{name} {ours}": [\n{rows}\n]')
    (OUT.parent / "outages.json").write_text("{\n" + ",\n".join(lines) + "\n}\n")


if __name__ == "__main__":
    main()
