import { ratedMvaOfBattery, USUAL_BATTERY } from "../model/batteries.ts";
import { motorAsLoad } from "../model/loads.ts";
import { meanWithoutValues } from "../network/average-power.ts";
import type { BatteryId, BusId } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import { chargingOver, type Schedule } from "./batteries.ts";
import type { Calendar } from "./calendar.ts";
import { type Column, type Follower, type Followers, workedOut } from "./followers.ts";

/** The power of some equipment together: what there is always, and how much 1 in each of these columns adds to that. */
export interface PowerOverTime {
  alwaysMw: number;
  readonly mwPerValue: Map<number, number>;
}

/** How much some power is at each step of the whole calendar in MW, as a new array or in the one that it gets. */
export type PowerOver = (power: PowerOverTime, columns: readonly Column[], into?: Float64Array) => Float64Array;

/** Several powers as one. */
export function together(...powers: readonly PowerOverTime[]): PowerOverTime {
  const sum: PowerOverTime = { alwaysMw: 0, mwPerValue: new Map() };
  for (const { alwaysMw, mwPerValue } of powers) {
    sum.alwaysMw += alwaysMw;
    for (const [column, mw] of mwPerValue) sum.mwPerValue.set(column, (sum.mwPerValue.get(column) ?? 0) + mw);
  }
  return sum;
}

/** All that is at one bus: what its loads draw, what its static generators make, and what its batteries draw. */
export interface Home {
  readonly loads: PowerOverTime;
  readonly solar: PowerOverTime;
  readonly batteries: PowerOverTime;
}

/** Adds up the power of everything at each bus at 1 pu. Generators that hold the voltage belong to the grid, and not to a home. */
export function homesIn(network: Network, { followers, constant }: Pick<Followers, "followers" | "constant">): Map<BusId, Home> {
  const homes = new Map<BusId, Home>();
  const nothing = (): PowerOverTime => ({ alwaysMw: 0, mwPerValue: new Map() });
  const partOf = (bus: BusId, list: Follower["list"]): PowerOverTime | undefined => {
    if (!homes.has(bus)) homes.set(bus, { loads: nothing(), solar: nothing(), batteries: nothing() });
    const { solar, ...others } = homes.get(bus)!;
    return { ...others, staticGenerators: solar, generators: undefined }[list];
  };
  const addAlways = (list: Follower["list"], bus: BusId, mw: number): void => {
    const part = partOf(bus, list);
    if (part) part.alwaysMw += mw;
  };
  for (const { list, item } of constant) addAlways(list, item.bus, meanWithoutValues(item));
  for (const motor of network.motors) if (motor.inService) addAlways("loads", motor.bus, meanWithoutValues(motorAsLoad(motor)));
  for (const { list, item, column, mwPerValue } of followers) {
    const factors = partOf(item.bus, list)?.mwPerValue;
    factors?.set(column, (factors.get(column) ?? 0) + mwPerValue * item.scaling);
  }
  return homes;
}

/** What the batteries without values do. Each of them follows a column of its own, unless another one at the same kind of home is the same. */
export interface Charged extends Pick<Followers, "followers" | "columns"> {
  readonly schedules: ReadonlyMap<BatteryId, Schedule>;
}

/**
 * Equal batteries at one bus share what is there, as if each belonged to one of several equal homes. Others take turns: the next ones
 * get what those before them leave over.
 */
export function chargeBatteries(network: Network, found: Followers, calendar: Calendar, powerOver: PowerOver): Charged {
  const [followers, columns] = [[...found.followers], [...found.columns]];
  const schedules = new Map<BatteryId, Schedule>();
  if (found.charging.length === 0) return { followers, columns, schedules };
  const [homes, charge] = [homesIn(network, found), chargingOver(calendar)];
  const known = new Map<string, { column: number; schedule: Schedule }>();
  // There can be a thousand kinds of homes, so all of them use the same arrays.
  let arrays: Float64Array[] = [];
  /** What one of some equal homes draws from the grid at each step in MW. Below 0 while its solar makes more than it needs. */
  const netOf = (home: Home | undefined, count: number): Float64Array => {
    if (home === undefined) return new Float64Array(calendar.size);
    arrays = [home.loads, home.solar, home.batteries].map((power, i) => powerOver(power, columns, arrays[i]));
    const [net, solar, batteries] = arrays;
    for (let i = 0; i < net.length; i++) net[i] = (net[i] + (batteries[i] - solar[i])) / count;
    return net;
  };
  for (const [kind, equal] of equalOnesIn(network, found.charging)) {
    const { id, bus } = equal[0];
    const home = homes.get(bus);
    const parts = home ? [home.loads, home.solar, home.batteries].map(({ alwaysMw, mwPerValue }) => [alwaysMw, ...mwPerValue]) : [];
    const key = JSON.stringify([kind, equal.length, parts]);
    if (!known.has(key)) {
      const schedule = charge(netOf(home, equal.length), network.batteries.get(id));
      const column = columns.push(workedOut({ name: "battery", unit: undefined }, () => schedule.powers)) - 1;
      known.set(key, { column, schedule });
    }
    const { column, schedule } = known.get(key)!;
    for (const item of equal) {
      schedules.set(item.id, schedule);
      followers.push({ list: "batteries", item, column, reactiveColumn: column, size: "values", mwPerValue: 1, mvarPerValue: 0, mvarAlways: 0 });
    }
    home?.batteries.mwPerValue.set(column, (home.batteries.mwPerValue.get(column) ?? 0) + equal.length);
  }
  return { followers, columns, schedules };
}

/** The batteries that are the same and at the same bus, each time with what they have in common. */
function equalOnesIn<Item extends { id: BatteryId; bus: BusId }>(network: Network, items: readonly Item[]): Array<[string, Item[]]> {
  const all = new Map<string, [string, Item[]]>();
  for (const item of items) {
    const battery = network.batteries.get(item.id);
    const { capacityMwh, efficiencyPercent = USUAL_BATTERY.efficiencyPercent, charging = USUAL_BATTERY.charging } = battery;
    const kind = JSON.stringify([capacityMwh, ratedMvaOfBattery(battery), efficiencyPercent, charging]);
    const key = `${item.bus} ${kind}`;
    if (!all.has(key)) all.set(key, [kind, []]);
    all.get(key)![1].push(item);
  }
  return [...all.values()];
}
