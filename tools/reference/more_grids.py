"""Run pandapower on 20 more of its grids and time it on all of them, for `npm run bench`.

The files go to tools/reference/more/. They stay out of git, because together they need 44 MB.
"""
import json
import statistics
import time
from pathlib import Path

import pandapower.networks as pn

from generate import KNOWN_GRIDS, reference, solve, text

OUT = Path(__file__).parent / "more"

MORE_GRIDS = {
    "case24_ieee_rts": pn.case24_ieee_rts,
    "case89pegase": pn.case89pegase,
    "case145": pn.case145,
    "case_illinois200": pn.case_illinois200,
    "case1888rte": pn.case1888rte,
    "case2848rte": pn.case2848rte,
    "case2869pegase": pn.case2869pegase,
    "case3120sp": pn.case3120sp,
    "case6470rte": pn.case6470rte,
    "case6495rte": pn.case6495rte,
    "case6515rte": pn.case6515rte,
    "case9241pegase": pn.case9241pegase,
    "GBreducednetwork": pn.GBreducednetwork,
    "GBnetwork": pn.GBnetwork,
    "iceland": pn.iceland,
    "dickert_lv": pn.create_dickert_lv_network,
    "kerber_dorfnetz": pn.create_kerber_dorfnetz,
    "kerber_landnetz_freileitung_1": pn.create_kerber_landnetz_freileitung_1,
    "kerber_landnetz_kabel_1": pn.create_kerber_landnetz_kabel_1,
    "kerber_vorstadtnetz_kabel_1": pn.create_kerber_vorstadtnetz_kabel_1,
}


def milliseconds(net):
    times = []
    for _ in range(10):
        start = time.perf_counter()
        solve(net)
        times.append(1000 * (time.perf_counter() - start))
    return statistics.median(times)


def main():
    OUT.mkdir(exist_ok=True)
    times = {}
    for name, build in {**KNOWN_GRIDS, **MORE_GRIDS}.items():
        net = build()
        if name in MORE_GRIDS:
            (OUT / f"{name}.json").write_text(text(reference(name, net)) + "\n")
        times[name] = milliseconds(net)
        print(f"{name:30} {len(net.bus):5} buses {times[name]:6.1f} ms")
    (OUT / "times.json").write_text(json.dumps(times))


if __name__ == "__main__":
    main()
