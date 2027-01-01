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
THREE_WINDINGS = [f"{field}_{side}_{unit}" for field, unit in [("sn", "mva"), ("vn", "kv"), ("vk", "percent"), ("vkr", "percent")]
                  for side in ("hv", "mv", "lv")] + ["pfe_kw", "i0_percent", "shift_mv_degree", "shift_lv_degree",
                                                     "tap_side", "tap_neutral", "tap_min", "tap_max", "tap_step_percent"]

# What pandapower has, and what is right.
#
# NAYY 4x120 SE: 0.225 ohm/km is less than 120 mm2 of aluminium can have, so the cable looks better than it is. Cable
# catalogues state 0.253, which pandapower also has for its other aluminium cables with 120 mm2.
#
# Overhead lines for 220 and 380 kV: pandapower assumes a bundle of two or four conductors for the reactance, but gives the
# resistance and the current limit of a single one. Here they are those of the bundle too. pandapower only estimates the
# capacitance, and for three of the lines it is so low that waves would travel faster than light. The values here follow
# from the reactance. A test checks this for all overhead lines.
CORRECTED = {
    "NAYY 4x120 SE": {"r_ohm_per_km": (0.225, 0.253)},
    "490-AL1/64-ST1A 220.0": {"r_ohm_per_km": (0.059, 0.0295), "c_nf_per_km": (10, 12.6), "max_i_ka": (0.96, 1.92)},
    "679-AL1/86-ST1A 220.0": {"r_ohm_per_km": (0.042, 0.021), "c_nf_per_km": (11.7, 13.1), "max_i_ka": (1.15, 2.3)},
    "490-AL1/64-ST1A 380.0": {"r_ohm_per_km": (0.059, 0.01475), "c_nf_per_km": (11, 14), "max_i_ka": (0.96, 3.84)},
    "679-AL1/86-ST1A 380.0": {"r_ohm_per_km": (0.042, 0.0105), "max_i_ka": (1.15, 4.6)},
}
# The names say that they are bundles, so that nobody takes them for pandapower's lines.
RENAMED = {name: name.replace(voltage, f"{bundle} {voltage}") for voltage, bundle in
           {"220.0": "2-bundle", "380.0": "4-bundle"}.items() for name in CORRECTED if name.endswith(voltage)}
# pandapower says this about its transformers to 220 and 380 kV, and about those with three windings. The first lets no
# current to earth through at all, and the second has no delta winding. Real ones are connected in many other ways, so a grid
# has to say it itself.
NOT_TO_BE_TRUSTED = ["Yy0", "YN0yn0yn0"]


def made_for_kv(name, data):
    """The voltage at the end of a name such as 'NA2XS2Y 1x95 RM/25 12/20 kV' or '94-AL1/15-ST1A 20.0'."""
    return 1 if data["voltage_rating"] == "LV" else float(re.search(r"([\d.]+)(?: kV)?$", name).group(1))


def neutral(name):
    """A cable with four equal wires, such as 'NAYY 4x150 SE', has a neutral as thick as the phases. Other names do not say it."""
    return {"neutralPercent": 100} if re.search(r" 4x\d", name) else {}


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
    lines = {RENAMED.get(name, name): {"kind": {"cs": "cable", "ol": "overhead"}[data["type"]], "vnKv": made_for_kv(name, data),
                    **{camel(field): data[field] for field in LINE}, **neutral(name)} for name, data in types["line"].items()}
    def transformers(kind, fields):
        for name, data in types[kind].items():
            assert data["tap_changer_type"] == "Ratio" and data.get("tap_step_degree", 0) == 0, name
        return {name: {camel(field): data[field] for field in [*fields, "vector_group"]
                       if data[field] not in NOT_TO_BE_TRUSTED} for name, data in types[kind].items()}

    OUT.write_text(f"""// Written by tools/reference/standard_types.py from pandapower {pp.__version__}. The licence is in THIRD-PARTY-NOTICES.
// {", ".join(CORRECTED)}
// are corrected. The script says why.

/** Standard cables and overhead lines. vnKv is the grid voltage that a type is made for. */
export const lineTypes = {{
{table(lines)}
}} as const;

/** pandapower's names for lines that mix the data of one conductor and of a bundle, and the name of the corrected line. */
export const renamedLineTypes = {{
{chr(10).join(f"  {json.dumps(old)}: {json.dumps(new)}," for old, new in RENAMED.items())}
}} as const;

/** Standard transformers. */
export const transformerTypes = {{
{table(transformers("trafo", TRANSFORMER))}
}} as const;

/** Standard transformers with three windings. */
export const threeWindingTransformerTypes = {{
{table(transformers("trafo3w", THREE_WINDINGS))}
}} as const;

export type LineTypeName = keyof typeof lineTypes;
export type TransformerTypeName = keyof typeof transformerTypes;
export type ThreeWindingTransformerTypeName = keyof typeof threeWindingTransformerTypes;
""")


if __name__ == "__main__":
    main()
