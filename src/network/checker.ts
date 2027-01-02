import type {
  BusId, BusRef, LineId, LineRef, ThreeWindingTransformerId, ThreeWindingTransformerRef, TransformerId, TransformerRef,
} from "./equipment.ts";
import { NetworkError } from "./errors.ts";
import { closestNames, listed, type Named, namesOf, numberInPercent, quoted, unknownFields } from "./names.ts";
import type { Network } from "./network.ts";
import { renamedLineTypes } from "./standard-types.ts";

/** Checks the fields of one piece of equipment, and in the end names everything that is wrong with it. */
export interface Checker {
  bus(field: string, ref: BusRef | undefined): BusId;
  line(field: string, ref: LineRef | undefined): LineId;
  transformer(field: string, ref: TransformerRef | undefined): TransformerId;
  threeWindingTransformer(field: string, ref: ThreeWindingTransformerRef | undefined): ThreeWindingTransformerId;
  text(field: string, value: string | undefined): string;
  flag(field: string, value: boolean | undefined): boolean;
  oneOf<T extends string>(field: string, value: T, options: readonly T[]): T;
  number(field: string, value: number | undefined): number;
  positive(field: string, value: number | undefined): number;
  notNegative(field: string, value: number | undefined): number;
  powerFactor(field: string, value: number | undefined): number;
  share(field: string, value: number | undefined): number;
  peakFactor(field: string, value: number | undefined): number;
  /** Refuses fields that do not exist, because a mistyped one would be ignored. */
  onlyKnown(input: object, fields: readonly string[]): void;
  /** Fills in the values of the standard type, if one is given. Values in the input come first. */
  withStandardType<Input extends { stdType?: string | undefined }>(input: Input, types: Record<string, object>): Input;
  fail(message: string): void;
  /** Throws if anything was wrong. */
  finish(): void;
}

interface Table<Id> extends Iterable<Named> {
  has(ref: Id | string): boolean;
  get(ref: Id | string): { readonly id: Id };
}

/** The network is where references are looked up. */
export function checker(label: string, network: Network | undefined): Checker {
  const missing: string[] = [];
  const problems: string[] = [];
  /** What a standard type would have filled in, and whether a wrong one was given. */
  let fromType: readonly string[] = [];
  let wrongType = false;

  const fail = (message: string): void => {
    problems.push(message);
  };
  const rule =
    <T>(wording: string, passes: (value: T) => boolean) =>
    (field: string, value: T | undefined): T => {
      if (value === undefined) missing.push(field);
      else if (!passes(value)) {
        const percent = numberInPercent(field, value);
        fail(`${field} must be ${wording}, got ${quoted(value)}.${percent === undefined ? "" : ` It is in percent, so write ${percent}.`}`);
      }
      return value as T;
    };
  const number = (wording: string, passes: (value: number) => boolean) =>
    rule<number>(wording, (value) => Number.isFinite(value) && passes(value));
  const existing =
    <Id extends number>(kind: string, table: () => Table<Id>) =>
    (field: string, ref: Id | string | undefined): Id => {
      if (ref !== undefined && table().has(ref)) return table().get(ref).id;
      if (ref === undefined) missing.push(field);
      else {
        const hint = typeof ref === "string" ? closestNames(ref, namesOf(table())) : "";
        fail(`${field} must be an existing ${kind}, got ${quoted(ref)}.${hint}`);
      }
      return NaN as Id;
    };

  return {
    fail,
    bus: existing<BusId>("bus", () => network!.buses),
    line: existing<LineId>("line", () => network!.lines),
    transformer: existing<TransformerId>("transformer", () => network!.transformers),
    threeWindingTransformer: existing<ThreeWindingTransformerId>(
      "three-winding transformer", () => network!.threeWindingTransformers,
    ),
    text: rule("some text", (value) => typeof value === "string" && value !== ""),
    flag: rule("true or false", (value) => typeof value === "boolean"),
    oneOf: <T extends string>(field: string, value: T, options: readonly T[]) =>
      rule<T>(options.map(quoted).join(" or "), (choice) => options.includes(choice))(field, value),
    number: number("a number", () => true),
    positive: number("greater than 0", (value) => value > 0),
    notNegative: number("0 or more", (value) => value >= 0),
    powerFactor: number("above 0 and at most 1", (value) => value > 0 && value <= 1),
    share: number("from 0 to 1", (value) => value >= 0 && value <= 1),
    peakFactor: number("from 1 to 2", (value) => value >= 1 && value <= 2),
    onlyKnown: (input, fields) => problems.push(...unknownFields(input, fields)),
    withStandardType: (input, types) => {
      const { stdType } = input;
      fromType = Object.keys(Object.values(types)[0]);
      if (stdType === undefined) return input;
      if (!Object.hasOwn(types, stdType)) {
        wrongType = true;
        const corrected = new Map<string, string>(Object.entries(renamedLineTypes)).get(stdType);
        const why = " In pandapower, it mixes the data of one conductor and of a bundle.";
        const hint =
          corrected === undefined
            ? closestNames(String(stdType), Object.keys(types))
            : `${why} Use "${corrected}", which has those of the bundle.`;
        fail(`stdType ${quoted(stdType)} does not exist.${hint}`);
        return input;
      }
      const given = Object.entries(input).filter(([, value]) => value !== undefined);
      return { ...types[stdType], ...Object.fromEntries(given) } as typeof input;
    },
    finish: () => {
      const report = (fields: readonly string[], ending: string): void => {
        if (fields.length === 0) return;
        const [verb, them] = fields.length === 1 ? ["is", "it"] : ["are", "them"];
        problems.unshift(`${listed(fields)} ${verb} missing${ending.replace("them", them)}.`);
      };
      if (!wrongType) {
        report(missing.filter((field) => fromType.includes(field)), ", and there is no stdType to fill them in");
      }
      report(missing.filter((field) => !fromType.includes(field)), "");
      if (problems.length > 0) throw new NetworkError(`${label}: ${problems.join(" ")}`);
    },
  };
}
