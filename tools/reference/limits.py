"""Solves known grids whose generators would need more reactive power than they have, with their limits enforced."""
import json

from generate import KNOWN_GRIDS, OUT, solve

GRIDS = ["case5", "case_ieee30", "case39", "case118", "example_simple"]


def main():
    lines = []
    for name in GRIDS:
        net = KNOWN_GRIDS[name]()
        solve(net, reactive_limits=True)
        voltages, reactive = net.res_bus.vm_pu.tolist(), net.res_gen.q_mvar.tolist()
        lines.append(f'"{name}": {{\n"vmPu": {json.dumps(voltages)},\n"generatorQMvar": {json.dumps(reactive)}\n}}')
    (OUT.parent / "limits.json").write_text("{\n" + ",\n".join(lines) + "\n}\n")


if __name__ == "__main__":
    main()
