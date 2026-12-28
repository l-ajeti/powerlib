import type { GridInput } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import { isObject } from "../network/grid-json.ts";
import { isMatpower, readMatpower } from "./matpower.ts";
import { readPandapower, TOO_OLD } from "./pandapower.ts";
import { parseJson } from "./parse-json.ts";

export interface GridFile {
  /** For Network.fromJSON. */
  readonly grid: GridInput;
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
      if (Array.isArray(data.buses)) return { grid: data as unknown as GridInput, notes: [] };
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
