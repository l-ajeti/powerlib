import { USUAL_BATTERY } from "../model/batteries.ts";
import { describe } from "../network/describe.ts";
import type { Battery, BatteryId, BusId } from "../network/equipment.ts";
import { readHours } from "../network/hours.ts";
import { listed } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import type { Schedule } from "../profiles/batteries.ts";
import type { Followers } from "../profiles/followers.ts";
import { type Home, homesIn } from "../profiles/homes.ts";
import type { Timetable } from "../profiles/timetable.ts";
import { Assumptions, Findings, shortList } from "./findings.ts";

/** Batteries fill up and run empty within a few hours. */
const LONGEST_STEP_MINUTES = 60;

/** Names the batteries that do nothing at a single moment, because nobody says what they do then. */
export function idleIn(network: Network): string[] {
  const idle = new Findings();
  for (const battery of network.batteries) {
    if (!battery.inService || battery.pMw !== undefined) continue;
    const text = "it does nothing at this moment, because it has no pMw (below 0 while it feeds in).";
    idle.add("idle", describe(network, "Battery", battery), `${text} Over time, such as a whole year, it charges by itself.`);
  }
  return idle.messages;
}

/** What stands in for all that nobody says about batteries over time, and what they can do better than real ones. */
export function assumedForBatteries(network: Network, found: Followers): string[] {
  const { charging, followers } = found;
  const usual = new Assumptions();
  const [onlyForMoments, shared]: [string[], string[]] = [[], []];
  const limitedAt = busesWithLimit(network);
  /** How they charge where all may reach the grid, and how next to a limit. */
  const [free, limited] = [new Set<string>(), new Set<string>()];
  const severalAt = busesWithSeveral(found);
  for (const { id, bus } of charging) {
    const battery = network.batteries.get(id);
    const { snMva, efficiencyPercent, charging: rule, pMw = 0, qMvar } = battery;
    const label = describe(network, "Battery", battery);
    (limitedAt.has(bus) ? limited : free).add(rule ?? USUAL_BATTERY.charging);
    const missing = [
      ...(snMva === undefined ? [USUAL_POWER] : []),
      ...(efficiencyPercent === undefined ? [`${USUAL_BATTERY.efficiencyPercent} as efficiencyPercent`] : []),
      ...(rule === undefined ? [`"${USUAL_BATTERY.charging}" as charging`] : []),
    ];
    if (missing.length > 0) usual.add(`${listed(missing)},`, label);
    if (pMw !== 0 || qMvar !== 0) onlyForMoments.push(label);
    if (severalAt.has(bus)) shared.push(label);
  }
  // Values without a unit multiply the highest power.
  for (const { list, item, size } of followers) {
    if (list !== "batteries" || size !== "pMw") continue;
    const battery = network.batteries.get(item.id as BatteryId);
    if (battery.snMva === undefined && battery.pMw === undefined) usual.add(`${USUAL_POWER},`, describe(network, "Battery", battery));
  }
  const all = usual.messages;
  if (shared.length > 0) {
    all.push(`Several homes, or other loads of one kind, share a bus with ${shortList(shared)}. A battery covers all of them together.`);
  }
  if (free.has("own solar") || limited.has("own solar")) all.push(FULL_EARLY + (free.has("own solar") ? EASES_GRID : LOSES_LESS));
  if (free.has("solar peak") || limited.has("solar peak")) all.push(BEST_CASE);
  if (limited.has("solar peak")) all.push(LITTLE_ROOM);
  if (onlyForMoments.length > 0) {
    all.push(`pMw and qMvar of ${shortList(onlyForMoments)} only count for a single moment, and not over time.`);
  }
  return all;
}

const USUAL_POWER = `capacityMwh / ${USUAL_BATTERY.hours} as snMva`;
const FULL_EARLY = 'With "own solar", batteries fill up as soon as there is solar power to spare. ' +
  'With "solar peak", they would wait for the sunniest hours, ';
const EASES_GRID = "which eases the grid on sunny days.";
const LOSES_LESS = "so that limits on feed-in hold back less. " +
  "That only lowers the highest loading if homes with a battery no longer reach their limit.";
const BEST_CASE = 'With "solar peak", batteries know how sunny each day will be. ' +
  "Real ones only have a forecast, so this is the best case.";
/** On summer nights, homes use little. So larger batteries mostly do not help either. */
const LITTLE_ROOM = "A battery only has room for what it gave its home since it was last full. On sunny days, that can be too little " +
  "to keep the home below its limit. Then batteries do not lower the highest loading, even if every home has one.";

/** Where not all that is made may reach the grid. */
function busesWithLimit(network: Network): Set<BusId> {
  const buses = new Set<BusId>();
  for (const { bus, inService, maxFeedInPercent = 100 } of network.staticGenerators) if (inService && maxFeedInPercent < 100) buses.add(bus);
  return buses;
}

/** Where several loads follow the same values, such as those of a home. */
export function busesWithSeveral({ followers, columns }: Followers): Set<BusId> {
  const [seen, several] = [new Set<string>(), new Set<BusId>()];
  for (const { list, item: { bus }, column } of followers) {
    if (list !== "loads") continue;
    const key = `${bus} ${columns[column].name}`;
    if (seen.has(key)) several.add(bus);
    seen.add(key);
  }
  return several;
}

/** Warns about batteries that never do anything, and says why. Also if the steps are too long for them. */
export function checkCharging(network: Network, timetable: Timetable): string[] {
  const { schedules, calendar: { stepMinutes } } = timetable;
  if (schedules.size === 0) return [];
  const idle = new Findings();
  const homes = homesIn(network, timetable);
  // Equal batteries at equal homes share a schedule, so what goes for one goes for all of them.
  const reasons = new Map<Schedule, string | undefined>();
  for (const [id, schedule] of schedules) {
    const battery = network.batteries.get(id);
    if (!reasons.has(schedule)) {
      const isIdle = schedule.powers.every((mw) => mw === 0);
      reasons.set(schedule, isIdle ? whyIdle(network, battery, homes.get(battery.bus), timetable) : undefined);
    }
    const reason = reasons.get(schedule);
    if (reason !== undefined) idle.add(reason, describe(network, "Battery", battery), reason);
  }
  const text = `The steps have ${stepMinutes} minutes, which is too long for batteries. They fill up and run empty within a few hours.`;
  return [...idle.messages, ...(stepMinutes > LONGEST_STEP_MINUTES ? [text] : [])];
}

/** Why a battery never does anything. */
function whyIdle(network: Network, battery: Battery, home: Home | undefined, { powerOver, calendar }: Timetable): string {
  const { bus, charging = USUAL_BATTERY.charging } = battery;
  const [loads, solar] = home === undefined ? [new Float64Array(), new Float64Array()] : [home.loads, home.solar].map((power) => powerOver(power));
  const spare = solar.map((mw, step) => mw - loads[step]);
  const isFromGrid = readHours(charging) !== undefined;
  if (!isFromGrid && !solar.some((mw) => mw > 0)) {
    return "it never charges, because it only takes power from static generators at its own bus, and there are none.";
  }
  if (!loads.some((mw) => mw > 0)) return "it always stays full, because it only covers loads at its own bus, and there are none.";
  if (!spare.some((mw) => mw < 0)) {
    const why = "it always stays full, because the static generators at its bus make more than the loads there need at any time.";
    return home!.solar.mwPerValue.size > 0 ? why : `${why} They have no values over time. For solar, give them the profile "solar".`;
  }
  if (!isFromGrid && !spare.some((mw) => mw > 0)) {
    const why = "it never charges, because the static generators at its bus never make more than the loads there need.";
    const hint = 'These draw the same power day and night. If they are homes, give them the profile "home" and mwhPerYear.';
    return home!.loads.mwPerValue.size > 0 ? why : `${why} ${hint}`;
  }
  const others = [...network.batteries].filter((other) => other.inService && other.bus === bus && other !== battery);
  return others.length > 0
    ? "it does nothing, because the other batteries at its bus leave nothing for it."
    : `it never charges, because its hours are too short for steps of ${calendar.stepMinutes} minutes.`;
}
