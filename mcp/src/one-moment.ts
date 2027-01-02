import type { Network } from "powerlib";

/** Fewer homes can all need their full power at once. From here on, they are much like the built-in average. */
const MANY_HOMES = 20;
const CALCULATE_A_YEAR =
  "Before you answer, calculate a whole year too, unless the user named such a moment. Only a year shows whether the grid is " +
  'strong enough. Send your changes again with overTime {} and a profile for everything: "home" with mwhPerYear (3 is usual in ' +
  'Germany) for homes, "single car" for chargers, "solar" for roofs.';
const BATTERIES_NEED_TIME =
  "Before you answer, calculate this over time too, unless the user named a moment in which the batteries do nothing. Without " +
  "pMw, they always do nothing in one moment, so it does not show what they change. Send your changes again with overTime {} " +
  'and a profile for everything at their buses: "home" with mwhPerYear (3 is usual in Germany) for homes, "solar" for roofs.';
const LIMITS_NEED_TIME =
  "Before you answer, calculate this over time too, unless the user only asked about one moment. Over a year, a limit on feed-in " +
  "costs a much smaller share of the solar energy than in the sunniest hour. Send your changes again with overTime {} and a " +
  'profile for everything: "home" with mwhPerYear (3 is usual in Germany) for homes, "solar" for roofs.';

/** At how many buses up to 1 kV something draws power. In a village, that is the number of homes. */
const homesIn = ({ buses, loads }: Network): number =>
  new Set([...loads].flatMap(({ bus, inService }) => (inService && buses.get(bus).vnKv <= 1 ? [bus] : []))).size;
const hasIdleBattery = ({ batteries }: Network): boolean => [...batteries].some(({ inService, pMw }) => inService && pMw === undefined);
const hasLimit = ({ staticGenerators }: Network): boolean =>
  [...staticGenerators].some(({ inService, maxFeedInPercent }) => inService && maxFeedInPercent !== undefined);

/**
 * Says around an answer what one moment cannot show. In a village, everything at once is easily taken for the usual case, and
 * the transformer for too small. Batteries without a power of their own look as if they changed nothing, and limits as if they
 * cost a large part of the energy. Where only the start of the answer said so, models answered without the year.
 */
export function aboutOneMoment(answer: string, networks: readonly Network[], isDrawn: boolean): string {
  const next = networks.some(hasIdleBattery) ? [BATTERIES_NEED_TIME] : networks.some(hasLimit) ? [LIMITS_NEED_TIME] : [];
  if (!isDrawn) return [answer, ...next].join("\n\n");
  const moment = "This is one moment, in which every load and generator has its pMw at once.";
  const homes = Math.max(...networks.map(homesIn));
  if (homes < MANY_HOMES) return [moment, answer, ...next].join("\n\n");
  return [`${moment} Homes and cars at ${homes} buses never have full power all at once.`, answer, CALCULATE_A_YEAR].join("\n\n");
}
