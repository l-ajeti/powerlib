import type { BusId } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import { contentsOf, type Schedule } from "../profiles/batteries.ts";
import { type Home, homesIn, netOf, type PowerOverTime } from "../profiles/homes.ts";
import type { Timetable } from "../profiles/timetable.ts";
import type { BatteryOverTime, OwnUse } from "./time-series-types.ts";

/** A battery with this share of its capacity is full. */
const FULL = 1 - 1e-9;

/** What every battery does at these steps. Without supply, that is nothing. */
export function batteriesOverTime(
  network: Network, { followers, calendar, schedules, powerOver }: Timetable, steps: Int32Array, hasSupply: (bus: BusId) => boolean,
): BatteryOverTime[] {
  const hours = calendar.stepMinutes / 60;
  const sumsOf = oncePerKey((_key: string, power: PowerOverTime) => {
    const powers = powerOver(power);
    let [chargedMwh, dischargedMwh] = [0, 0];
    for (const step of steps) {
      if (powers[step] > 0) chargedMwh += powers[step] * hours;
      else dischargedMwh -= powers[step] * hours;
    }
    return { chargedMwh, dischargedMwh };
  });
  // Only the last one is kept, because a year of each battery would take up a lot of memory.
  let last: { schedule: Schedule; contents: Float64Array } | undefined;
  const contentsIn = (schedule: Schedule): Float64Array => {
    if (last?.schedule !== schedule) last = { schedule, contents: contentsOf(schedule) };
    return last.contents;
  };
  const daysFullOf = oncePerKey((schedule: Schedule, capacityMwh: number) => {
    const contents = contentsIn(schedule);
    const days = new Set<number>();
    for (const step of steps) if (contents[step] >= FULL * capacityMwh) days.add(calendar.dayOf(step));
    return days.size;
  });
  const powerOf = new Map(followers.flatMap(({ list, item, column, mwPerValue }) => {
    return list === "batteries" ? [[item.id as number, { alwaysMw: 0, mwPerValue: new Map([[column, mwPerValue]]) }] as const] : [];
  }));
  return Array.from(network.batteries, ({ id, name, bus, capacityMwh }): BatteryOverTime => {
    const [power, schedule] = hasSupply(bus) ? [powerOf.get(id), schedules.get(id)] : [];
    return {
      id, name, ...(power ? sumsOf(JSON.stringify([...power.mwPerValue]), power) : { chargedMwh: 0, dischargedMwh: 0 }),
      daysFull: schedule && daysFullOf(schedule, capacityMwh),
      fullSince(time) {
        if (schedule === undefined) return undefined;
        const contents = contentsIn(schedule);
        const now = calendar.stepOf(time);
        let step = now + 1;
        while (step > 0 && contents[step - 1] >= FULL * capacityMwh) step--;
        return step > now ? undefined : { step, time: calendar.timeAt(step) };
      },
      contentAt: (time) => schedule && contentsIn(schedule)[calendar.stepOf(time)],
    };
  });
}

/** How much of their solar power these homes use themselves. Undefined if there is none, or if nobody is there to use it. */
export function ownUseIn(
  network: Network, timetable: Timetable, steps: Int32Array, isMeant: (bus: BusId) => boolean,
): OwnUse | undefined {
  const { calendar, powerOver } = timetable;
  const hours = calendar.stepMinutes / 60;
  const some = ({ alwaysMw, mwPerValue }: PowerOverTime): boolean => alwaysMw !== 0 || mwPerValue.size > 0;
  const sumsOf = oncePerKey((_key: string, home: Home) => {
    const [solar, net] = [powerOver(home.solar), netOf(home, powerOver, calendar.size)];
    let [solarMwh, usedMwh] = [0, 0];
    for (const step of steps) {
      const made = Math.max(0, solar[step]);
      solarMwh += made * hours;
      usedMwh += Math.min(made, Math.max(0, made + net[step])) * hours;
    }
    return { solarMwh, usedMwh };
  });
  const all = [...homesIn(network, timetable)].filter(([bus, { loads, solar }]) => isMeant(bus) && some(loads) && some(solar));
  const each = all.map(([, home]) => {
    return sumsOf(JSON.stringify([home.loads, home.solar, home.batteries].map(({ alwaysMw, mwPerValue }) => [alwaysMw, ...mwPerValue])), home);
  });
  const sum = (field: "solarMwh" | "usedMwh"): number => each.reduce((total, sums) => total + sums[field], 0);
  const [solarMwh, usedMwh] = [sum("solarMwh"), sum("usedMwh")];
  return solarMwh > 0 ? { homes: all.length, solarMwh, usedMwh, percent: (100 * usedMwh) / solarMwh } : undefined;
}

/** Most homes and batteries are the same, so each kind only needs to be worked out once. */
function oncePerKey<Key, More, Result>(workOut: (key: Key, more: More) => Result): (key: Key, more: More) => Result {
  const known = new Map<Key, Result>();
  return (key, more) => {
    if (!known.has(key)) known.set(key, workOut(key, more));
    return known.get(key)!;
  };
}
