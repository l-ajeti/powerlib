import type { Generator, StaticGenerator } from "../network/equipment.ts";

/** The power that it feeds in, before its scaling. What a curve adds only shows in a power flow. */
export const feedsMva = (generator: StaticGenerator | Generator): number =>
  "qMvar" in generator && generator.qCurve === undefined
    ? Math.hypot(generator.pMw, generator.qMvar)
    : Math.abs(generator.pMw);

/** If the rated power is unknown, the power that it feeds in. One that feeds in less at present can still give all of it. */
export const ratedMvaOf = (generator: StaticGenerator | Generator): number =>
  generator.snMva ?? feedsMva(generator) * Math.max(1, generator.scaling);
