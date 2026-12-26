// Writes src/network/grid-schema.ts, a JSON Schema of GridInput, from the types and comments in equipment.ts.
//   npm run schema
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const path = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url));
const OUT = path("../src/network/grid-schema.ts");

interface Interface {
  readonly comment: string | undefined;
  readonly parent: string | undefined;
  readonly body: string;
}

/** A comment in front of something, on one line or on several. */
const COMMENT = String.raw`(?:/\*\*((?:(?!\*/)[^])*)\*/\n)?`;
const textOf = (comment: string | undefined): string | undefined => comment?.replace(/\n *\*/g, "").trim();

export function writeSchema(source: string): string {
  const interfaces = new Map<string, Interface>();
  const isInterface = new RegExp(`${COMMENT}export interface (\\w+)(?: extends (\\w+))? \\{\\n([^]*?)\\n\\}`, "g");
  for (const [, comment, name, parent, body] of source.matchAll(isInterface)) {
    interfaces.set(name, { comment: textOf(comment), parent, body });
  }

  const schemaOf = (type: string): object => {
    const list = /^(\w+)\[\]$/.exec(type);
    if (list) return { type: "array", items: objectSchema(list[1]) };
    if (type.startsWith('"')) return { type: "string", enum: type.split(" | ").map((option) => JSON.parse(option)) };
    if (type === "number" || type === "boolean" || type === "string") return { type };
    const kind = /^(\w+)Ref$/.exec(type)?.[1];
    if (kind !== undefined) return { type: "string", description: `Name of a ${kind.toLowerCase()}.` };
    if (/^\w+TypeName$/.test(type)) return { type: "string" };
    throw new Error(`grid-schema.ts does not know the type ${type}`);
  };

  /** The fields of an interface, after those of its parents. */
  const bodyOf = (name: string): string => {
    const { parent, body } = interfaces.get(name)!;
    return `${parent === undefined ? "" : bodyOf(parent)}${body}\n`;
  };

  const objectSchema = (name: string): object => {
    const properties: Record<string, object> = {};
    // Buses need a name here, because everything else refers to them by name.
    const required = name === "BusInput" ? ["name"] : [];
    const isField = new RegExp(`${COMMENT} {2}(\\w+)(\\?)?: (.*?)(?: \\| undefined)?;\\n`, "g");
    for (const [, comment, field, optional, type] of bodyOf(name).matchAll(isField)) {
      const element = /^(\w+)\[\]$/.exec(type)?.[1];
      const description = textOf(comment) ?? (element && interfaces.get(element)!.comment);
      properties[field] = { ...schemaOf(type), ...(description && { description }) };
      if (!optional) required.push(field);
    }
    return { type: "object", properties, required, additionalProperties: false };
  };

  return `// Written by tools/grid-schema.ts from equipment.ts. Run "npm run schema" after changing an input type.

/** JSON Schema of GridInput. Use it to check a stored grid, or to tell an AI model how to write one. */
export const gridSchema = ${JSON.stringify(objectSchema("GridInput"), null, 2).replace(/"(\w+)":/g, "$1:")} as const;
`;
}

export const readTypes = (): string => readFileSync(path("../src/network/equipment.ts"), "utf8");
export const readSchema = (): string => readFileSync(OUT, "utf8");

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(OUT, writeSchema(readTypes()));
