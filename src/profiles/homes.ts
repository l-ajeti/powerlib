import { ratedMvaOfBattery, USUAL_BATTERY } from "../model/batteries.ts";
import { motorAsLoad } from "../model/loads.ts";
import { meanWithoutValues } from "../network/average-power.ts";
import type { BatteryId, BusId } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import { chargingOver, type Schedule } from "./batteries.ts";
import type { Calendar } from "./calendar.ts";
import { averageAndHighest, type Column, type Follower, type Followers } from "./followers.ts";

/** The power of some equipment together: what there is always, and how much 1 in each of these columns adds to that. */
export interface PowerOverTime {
  alwaysMw: number;
  readonly mwPerValue: Map<number, number>;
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

/** Several batteries at one bus take turns: the next one gets what those before it leave over. */
export function chargeBatteries(
  network: Network, found: Followers, calendar: Calendar, powerOver: (power: PowerOverTime, columns: readonly Column[]) => Float64Array,
): Charged {
  const [followers, columns] = [[...found.followers], [...found.columns]];
  const schedules = new Map<BatteryId, Schedule>();
  if (found.charging.length === 0) return { followers, columns, schedules };
  const [homes, charge] = [homesIn(network, found), chargingOver(calendar)];
  const known = new Map<string, { column: number; schedule: Schedule }>();
  for (const item of found.charging) {
    const battery = network.batteries.get(item.id);
    const home = homes.get(item.bus);
    const { capacityMwh, efficiencyPercent = USUAL_BATTERY.efficiencyPercent, charging = USUAL_BATTERY.charging } = battery;
    const parts = home ? [home.loads, home.solar, home.batteries].map(({ alwaysMw, mwPerValue }) => [alwaysMw, ...mwPerValue]) : [];
    const key = JSON.stringify([capacityMwh, ratedMvaOfBattery(battery), efficiencyPercent, charging, parts]);
    if (!known.has(key)) {
      const schedule = charge(netOf(home, (power) => powerOver(power, columns), calendar.size), battery);
      const values = schedule.powers;
      const column = columns.push({ source: -1, name: "battery", unit: undefined, values, filled: 0, ...averageAndHighest(values) }) - 1;
      known.set(key, { column, schedule });
    }
    const { column, schedule } = known.get(key)!;
    schedules.set(item.id, schedule);
    followers.push({ list: "batteries", item, column, reactiveColumn: column, size: "values", mwPerValue: 1, mvarPerValue: 0, mvarAlways: 0 });
    home?.batteries.mwPerValue.set(column, (home.batteries.mwPerValue.get(column) ?? 0) + 1);
  }
  return { followers, columns, schedules };
}

/** What a home draws from the grid at each step in MW. Below 0 while its solar makes more than it needs. */
export function netOf(home: Home | undefined, powerOver: (power: PowerOverTime) => Float64Array, size: number): Float64Array {
  if (home === undefined) return new Float64Array(size);
  const [net, solar, batteries] = [home.loads, home.solar, home.batteries].map(powerOver);
  for (let i = 0; i < size; i++) net[i] += batteries[i] - solar[i];
  return net;
}
