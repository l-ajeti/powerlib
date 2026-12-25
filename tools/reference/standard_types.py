"""Write pandapower's standard lines and transformers to src/network/standard-types.ts."""
import json
import re
from pathlib import Path

import pandapower as pp

from generate import camel

OUT = Path(__file__).resolve().parents[2] / "src" / "network" / "standard-types.ts"
LINE = ["r_ohm_per_km", "x_ohm_per_km", "c_nf_per_km", "max_i_ka"]
TRANSFORMER = ["sn_mva", "vn_hv_kv", "vn_lv_kv", "vk_percent", "vkr_percent", "pfe_kw", "i0_percent", "shift_degree",
               "tap_side", "tap_neutral", "tap_min", "tap_max", "tap_step_percent"]

# pandapower gives this cable 0.225 ohm/km. That is less than 120 mm2 of aluminium can have, so the cable looks better than
# it is. Cable catalogues state 0.253, which pandapower also has for its other aluminium cables with 120 mm2.
CORRECTED = {"NAYY 4x120 SE": {"r_ohm_per_km": (0.225, 0.253)}}


def made_for_kv(name, data):
    """The voltage at the end of a name such as 'NA2XS2Y 1x95 RM/25 12/20 kV' or '94-AL1/15-ST1A 20.0'."""
    return 1 if data["voltage_rating"] == "LV" else float(re.search(r"([\d.]+)(?: kV)?$", name).group(1))


def value(x):
    return json.dumps(int(x) if isinstance(x, float) and x.is_integer() else x)


def table(rows):
    return "\n".join(f"  {json.dumps(name)}: {{ {', '.join(f'{k}: {value(v)}' for k, v in row.items())} }},"
                     for name, row in rows.items())


def main():
    types = pp.create_empty_network().std_types
    for name, fields in CORRECTED.items():
        for field, (wrong, right) in fields.items():
            assert types["line"][name][field] == wrong, f"pandapower has changed {name}, so check the correction"
            types["line"][name][field] = right
    lines = {name: {"kind": {"cs": "cable", "ol": "overhead"}[data["type"]], "vnKv": made_for_kv(name, data),
                    **{camel(field): data[field] for field in LINE}} for name, data in types["line"].items()}
    transformers = {}
    for name, data in types["trafo"].items():
        assert data["tap_changer_type"] == "Ratio" and data["tap_step_degree"] == 0, name
        transformers[name] = {camel(field): data[field] for field in TRANSFORMER}
    OUT.write_text(f"""// Written by tools/reference/standard_types.py from pandapower {pp.__version__}. The licence is in THIRD-PARTY-NOTICES.
// The resistance of {", ".join(CORRECTED)} is corrected. The script says why.

/** Standard cables and overhead lines. vnKv is the grid voltage that a type is made for. */
export const lineTypes = {{
{table(lines)}
}} as const;

/** Standard transformers. */
export const transformerTypes = {{
{table(transformers)}
}} as const;

export type LineTypeName = keyof typeof lineTypes;
export type TransformerTypeName = keyof typeof transformerTypes;
""")


if __name__ == "__main__":
    main()
