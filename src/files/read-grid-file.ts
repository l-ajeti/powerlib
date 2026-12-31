import type { GridInput } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import { isObject } from "../network/grid-json.ts";
import type { Profiles } from "../profiles/profiles.ts";
import { clean } from "./grid-draft.ts";
import { isMatpower, readMatpower } from "./matpower.ts";
import { readPandapower, TOO_OLD } from "./pandapower.ts";
import { parseJson } from "./parse-json.ts";

export interface GridFile {
  /** For Network.fromJSON. */
  readonly grid: GridInput;
  /** Values over time in the file, for runTimeSeries. The grid refers to them by name. Only pandapower files have some. */
  readonly profiles: readonly Profiles[];
  /** What was converted or left out, and other things to know before using the results. */
  readonly notes: readonly string[];
}

/** Reads the content of a grid file: powerlib's own JSON, what pandapower saves with to_json, or a case of MATPOWER. */
export function readGridFile(text: string): GridFile {
  const content = text.replace(/^\uFEFF/, "").trimStart();
  if (content.startsWith("{")) {
    const data = parseJson(content);
    if (isObject(data)) {
      if (data._class === "pandapowerNet") return readPandapower(data);
      if (Array.isArray(data.buses)) return { grid: tidy(data) as GridInput, profiles: [], notes: [] };
      if ("std_types" in data && "f_hz" in data) throw new NetworkError(TOO_OLD);
    }
  } else if (isMatpower(content)) {
    return readMatpower(content);
  }
  throw new NetworkError(
    "This is not a grid file that powerlib can read. It reads its own JSON, grids that pandapower 2.0 or newer has saved " +
      "with to_json, and case files of MATPOWER (.m).",
  );
}

/** Cuts long text and takes out line breaks, which other formats do while they are read. The rest stays as it is. */
function tidy(value: unknown): unknown {
  if (typeof value === "string") return value.length > 100 || /[\p{C}\p{Zl}\p{Zp}]/u.test(value) ? clean(value) : value;
  if (Array.isArray(value)) return value.map(tidy);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([field, item]) => [tidy(field), tidy(item)]));
}
