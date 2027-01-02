import { describe, expect, test } from "vitest";
import {
  type Arrangement, type BatteryInput, type LoadInput, Network, type Phase, type PowerFlowOptions, type Profiles, runOutages, runPowerFlow,
  runShortCircuit, runTimeSeries, runUnknownPhases, type StaticGeneratorInput, type TransformerInput, type UnknownPhasesOptions,
  type WorstValues,
} from "../../src/index.ts";
import { germany2019 } from "../../src/profiles/germany-2019.ts";
import { randomNumbers } from "./random-numbers.ts";

const PHASES = ["L1", "L2", "L3"] as const;
const KINDS = ["lowestVoltage", "highestVoltage", "busiestLine", "busiestTransformer", "highestUnbalance"] as const;
const CABLE = { rOhmPerKm: 0.2, xOhmPerKm: 0.08, cNfPerKm: 0, r0OhmPerKm: 0.8, x0OhmPerKm: 0.3, maxIKa: 0.27 };
const EXACT = { toleranceMva: 1e-11 } satisfies PowerFlowOptions;

interface Parts {
  /** For each house along the street. */
  loads?: ReadonlyArray<Partial<LoadInput> | undefined>;
  solar?: ReadonlyArray<Partial<StaticGeneratorInput> | undefined>;
  batteries?: ReadonlyArray<Partial<BatteryInput> | undefined>;
  others?: LoadInput[];
  transformer?: Partial<TransformerInput>;
  metres?: number;
}
const charger = { pMw: 0.0037, phase: "unknown" } as const;
const roof = { pMw: 0.0046, phase: "unknown" } as const;

/** A transformer, and a cable from house to house. */
function street({ loads = [], solar = [], batteries = [], others = [], transformer, metres = 100 }: Parts): Network {
  const network = new Network();
  for (const [name, vnKv] of [["Station", 20], ["Village", 0.4]] as const) network.addBus({ name, vnKv });
  network.addExternalGrid({ name: "Grid", bus: "Station", sScMaxMva: 500 });
  network.addTransformer({
    name: "T1", hvBus: "Station", lvBus: "Village", snMva: 0.16, vnHvKv: 20, vnLvKv: 0.4, vkPercent: 4, vkrPercent: 1.4, shiftDegree: 150,
    vectorGroup: "Dyn5", ...transformer,
  } as TransformerInput);
  for (let i = 0; i < Math.max(loads.length, solar.length, batteries.length, 1); i++) {
    network.addBus({ name: `House ${i}`, vnKv: 0.4 });
    network.addLine({ name: `Cable ${i}`, fromBus: i === 0 ? "Village" : `House ${i - 1}`, toBus: `House ${i}`, lengthKm: metres / 1000, ...CABLE });
    if (loads[i]) network.addLoad({ name: `Charger ${i}`, bus: `House ${i}`, ...loads[i] } as LoadInput);
    if (solar[i]) network.addStaticGenerator({ name: `Roof ${i}`, bus: `House ${i}`, ...solar[i] } as StaticGeneratorInput);
    if (batteries[i]) network.addBattery({ name: `Battery ${i}`, bus: `House ${i}`, capacityMwh: 0.01, ...batteries[i] });
  }
  for (const load of others) network.addLoad(load);
  return network;
}
const times = <Value>(count: number, value: Value): Value[] => Array.from({ length: count }, () => value);
const phasesOf = ({ network }: { network: Network }): Record<string, Phase | "all" | "unknown" | undefined> =>
  Object.fromEntries([...network.loads, ...network.staticGenerators, ...network.batteries].map(({ name, phase }) => [name, phase]));
const valuesOf = (worst: WorstValues): Array<number | undefined> => KINDS.map((kind) => worst[kind]?.value);
const close = (values: ReadonlyArray<number | undefined>, digits = 7): unknown[] =>
  values.map((value) => (value === undefined ? undefined : expect.closeTo(value, digits)));
const problemWith = (act: () => unknown): string => {
  try {
    act();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("should be refused");
};

/** The same five values from a calculation of this grid alone. */
function alone({ network }: Arrangement): number[] {
  const result = runPowerFlow(network, EXACT);
  if (!result.converged) throw new Error(result.reason);
  const voltages = result.buses.flatMap(({ vmPu, phases }) => (phases ? PHASES.map((phase) => phases[phase].vmPu) : [vmPu]));
  const highest = (items: ReadonlyArray<{ loadingPercent: number | undefined }>): number => Math.max(...items.map(({ loadingPercent = NaN }) => loadingPercent));
  return [
    Math.min(...voltages), Math.max(...voltages), highest(result.lines), highest(result.transformers),
    Math.max(...result.buses.map(({ unbalancePercent = 0 }) => unbalancePercent)),
  ];
}
/** The same for values over time, from every moment. */
function overTime({ network }: Arrangement, options: UnknownPhasesOptions & { profiles: Profiles | Profiles[] }): Array<number | undefined> {
  const { draws: _draws, longestMs: _longestMs, ...others } = options;
  const { lowestVoltage, highestVoltage, highestUnbalance, lines, transformers } = runTimeSeries(network, { ...EXACT, ...others });
  const highest = (items: typeof lines | typeof transformers): number => Math.max(...items.map((item) => item.highest!.value));
  return [lowestVoltage!.value, highestVoltage!.value, highest(lines), highest(transformers), highestUnbalance?.value];
}

describe("one moment", () => {
  const network = street({ loads: times(5, charger), solar: [roof, undefined, { ...roof, qMvar: -0.001 }], others: [{ name: "Home", bus: "House 4", pMw: 0.004, qMvar: 0.001 }] });
  const result = runUnknownPhases(network, EXACT);

  test("is the same as when each grid is calculated alone", () => {
    expect(result.draws).toHaveLength(1000);
    for (const arranged of [...result.draws.slice(0, 20), result.typical, result.inTurn]) expect(valuesOf(arranged)).toEqual(close(alone(arranged)));
    const [lowest, ...others] = alone(result.evenly);
    expect(valuesOf(result.evenly).slice(0, 4)).toEqual(close([lowest, ...others.slice(0, 3)]));
    expect(result.evenly.highestUnbalance!.value).toBeCloseTo(0, 8);
    expect(result.network.toJSON()).toEqual(network.toJSON());
  });

  test("names where it is the worst, and on which phase", () => {
    const { lowestVoltage, busiestTransformer, network: drawn } = result.draws[0];
    const moment = runPowerFlow(drawn, EXACT);
    if (!moment.converged) throw new Error(moment.reason);
    expect(moment.bus(lowestVoltage!.id).phases![lowestVoltage!.phase as Phase].vmPu).toBeCloseTo(lowestVoltage!.value, 8);
    expect(busiestTransformer).toMatchObject({ list: "transformers", id: 0 });
    expect(lowestVoltage).not.toHaveProperty("step");
  });

  test("95 of 100 draws are no worse than that row, and none is worse than the worst one", () => {
    for (const kind of KINDS) {
      const sign = kind === "lowestVoltage" ? -1 : 1;
      const values = result.draws.map((draw) => sign * draw[kind]!.value);
      const countAbove = (limit: number): number => values.filter((value) => value > limit).length;
      const limit = sign * result.in95Of100[kind]!.value;
      expect(countAbove(limit)).toBeLessThanOrEqual(50);
      // Some draws only differ in which phase is which, so several can have this very value.
      expect(countAbove(limit - 1e-9)).toBeGreaterThan(50);
      expect(sign * result.worst[kind]!.value).toBe(Math.max(...values));
    }
  });

  test("the typical draw is near the middle in everything", () => {
    expect(result.draws).toContain(result.typical);
    for (const kind of KINDS) {
      const values = result.draws.map((draw) => draw[kind]!.value).sort((a, b) => a - b);
      const typical = result.typical[kind]!.value;
      expect(typical).toBeGreaterThan(values[250]);
      expect(typical).toBeLessThan(values[750]);
    }
  });

  test("everything on the same phase is at least as bad as any draw", () => {
    const onPhases = (ofLoads: Phase, ofSolar: Phase): number[] => {
      const copy = network.copy();
      for (const { id, phase } of copy.loads) if (phase) copy.loads.update(id, { phase: ofLoads });
      for (const { id } of copy.staticGenerators) copy.staticGenerators.update(id, { phase: ofSolar });
      return alone({ network: copy } as Arrangement);
    };
    const all = PHASES.map((ofSolar) => onPhases("L1", ofSolar));
    const worst = KINDS.map((_, i) => (i === 0 ? Math.min : Math.max)(...all.map((values) => values[i])));
    expect(valuesOf(result.allOnOne)).toEqual(close(worst));
    for (const [i, value] of valuesOf(result.worst).entries()) expect((i === 0 ? -1 : 1) * (worst[i] - value!)).toBeGreaterThan(-1e-9);
  });

  test("counts the draws beyond each limit", () => {
    const limits = { vmLowerPu: 0.975, vmUpperPu: 1.004, loadingPercent: 15, unbalancePercent: 0.5 };
    const counted = runUnknownPhases(network, { ...EXACT, limits, draws: 200 });
    const first = result.draws.slice(0, 200);
    expect(counted.limits).toEqual(limits);
    expect(counted.drawsBelow).toBe(first.filter(({ lowestVoltage }) => lowestVoltage!.value < 0.975).length);
    expect(counted.drawsAbove).toBe(first.filter(({ highestVoltage }) => highestVoltage!.value > 1.004).length);
    expect(counted.drawsOverloaded).toBe(first.filter(({ busiestLine, busiestTransformer }) => Math.max(busiestLine!.value, busiestTransformer!.value) > 15).length);
    expect(counted.drawsUnbalanced).toBe(first.filter(({ highestUnbalance }) => highestUnbalance!.value > 0.5).length);
    for (const count of [counted.drawsBelow, counted.drawsAbove, counted.drawsOverloaded, counted.drawsUnbalanced]) {
      expect(count).toBeGreaterThan(0);
      expect(count).toBeLessThan(200);
    }
    expect(counted.drawsWithoutSolution).toBe(0);
  });
});

describe("phases by chance", () => {
  const houses = 12;
  const network = street({ loads: times(houses, charger), solar: times(houses, roof) });
  const { draws } = runUnknownPhases(network, { draws: 600 });
  const drawn = draws.map(phasesOf);

  test("are even, and do not depend on each other", () => {
    const names = Object.keys(drawn[0]);
    for (const [i, name] of names.entries()) {
      for (const phase of PHASES) expect(drawn.filter((phases) => phases[name] === phase).length / drawn.length).toBeCloseTo(1 / 3, 0.8);
      for (const other of names.slice(0, i)) expect(drawn.filter((phases) => phases[name] === phases[other]).length / drawn.length).toBeCloseTo(1 / 3, 0.8);
      expect(drawn.filter((phases, k) => phases[name] === drawn[k - 1]?.[name]).length / drawn.length).toBeCloseTo(1 / 3, 0.8);
    }
  });

  test("stay the same if anything else in the grid changes", () => {
    const other = street({ loads: times(houses, { ...charger, pMw: 0.011 }), solar: times(houses - 3, roof), metres: 20, others: [{ name: "New", bus: "House 2", ...charger }] });
    other.loads.update("Charger 5", { phase: "L2" });
    for (const [i, draw] of runUnknownPhases(other, { draws: 50 }).draws.entries()) {
      const { New, "Charger 5": known, ...others } = phasesOf(draw);
      expect(PHASES).toContain(New);
      expect(known).toBe("L2");
      expect(drawn[i]).toMatchObject(others);
    }
  });

  test("go by the number of things without a name", () => {
    const nameless = street({ loads: times(6, { ...charger, name: undefined }) });
    const found = new Set(runUnknownPhases(nameless, { draws: 50 }).draws.map(({ network: { loads } }) => [...loads].map(({ phase }) => phase).join()));
    expect(found.size).toBeGreaterThan(40);
  });

  test("leave out what is not in service, and what is known or has all three", () => {
    const loads = [charger, { ...charger, inService: false }, { pMw: 0.0037, phase: "L3" }, { pMw: 0.011 }] as const;
    const result = runUnknownPhases(street({ loads }), { draws: 30 });
    for (const arranged of [...result.draws, result.inTurn, result.evenly]) {
      expect(phasesOf(arranged)).toMatchObject({ "Charger 1": "unknown", "Charger 2": "L3", "Charger 3": undefined });
    }
    expect(new Set(result.draws.map((draw) => phasesOf(draw)["Charger 0"]))).toEqual(new Set(PHASES));
    expect(phasesOf(result.evenly)["Charger 0"]).toBeUndefined();
  });
});

describe("phases in turn", () => {
  const inTurn = (network: Network): unknown[] => Object.values(phasesOf(runUnknownPhases(network, { draws: 1 }).inTurn));

  test("go along the street, for loads and generation each on their own", () => {
    expect(inTurn(street({ loads: times(5, charger), solar: [undefined, roof, undefined, roof] }))).toEqual(["L1", "L2", "L3", "L1", "L2", "L1", "L2"]);
  });

  test("follow one street after the other, in whatever order things were added", () => {
    const network = street({ loads: [charger, charger] });
    for (let i = 0; i < 3; i++) {
      network.addBus({ name: `Other ${i}`, vnKv: 0.4 });
      network.addLine({ name: `Other ${i}`, fromBus: `Other ${i}`, toBus: i === 0 ? "Village" : `Other ${i - 1}`, lengthKm: 0.1, ...CABLE });
    }
    for (const i of [2, 0, 1]) network.addLoad({ name: `At other ${i}`, bus: `Other ${i}`, ...charger });
    const phases = phasesOf(runUnknownPhases(network, { draws: 1 }).inTurn);
    const [one, other] = [["Charger 0", "Charger 1"], ["At other 0", "At other 1", "At other 2"]];
    const along = [[...one, ...other], [...other, ...one]].map((names) => names.map((name) => phases[name]).join());
    // Either street can come first.
    expect(along).toContain("L1,L2,L3,L1,L2");
  });

  test("always take the phase with the least so far, and what is known counts", () => {
    const loads = [{ pMw: 0.011, phase: "L1" }, charger, { ...charger, pMw: 0.0074 }, charger, charger, charger] as const;
    expect(inTurn(street({ loads }))).toEqual(["L1", "L2", "L3", "L2", "L2", "L3"]);
  });

  test("batteries do so as well, apart from those on the phase of their roof", () => {
    const own = { pMw: 0.005, phase: "unknown" } as const;
    const network = street({ solar: [undefined, roof, roof, roof], batteries: [own, {}, own, own, { ...own, phase: "L1" }, own] });
    expect(inTurn(network)).toEqual(["L1", "L2", "L3", "L1", undefined, "L2", "L3", "L1", "L2"]);
  });
});

describe("batteries", () => {
  const own = { pMw: 0.004, qMvar: 0.001, phase: "unknown" } as const;
  const shared = { pMw: -0.004, qMvar: 0.0005 };
  /** The phase that the results of a draw show, which is the one of a load with the power of the battery. */
  const samePhase = (arranged: Arrangement, battery: string, phase: Phase | "all"): void => {
    const copy = arranged.network.copy();
    copy.batteries.update(battery, { phase });
    expect(valuesOf(arranged)).toEqual(close(alone({ network: copy } as Arrangement)));
  };

  test("are drawn on their own, or go with the roof at their bus", () => {
    const network = street({ loads: times(5, charger), solar: [roof, roof, { ...roof, phase: "L2" }, roof], batteries: [shared, own, shared, { ...shared, phase: "all" }, own] });
    const result = runUnknownPhases(network, { ...EXACT, draws: 40 });
    for (const draw of [...result.draws, result.inTurn, result.typical]) {
      expect(valuesOf(draw)).toEqual(close(alone(draw)));
      const phases = phasesOf(draw);
      // What nobody has said stays open, but counts as the phase of the roof.
      expect(phases).toMatchObject({ "Battery 0": undefined, "Battery 2": undefined, "Battery 3": "all" });
      for (const name of ["Battery 1", "Battery 4"]) expect(PHASES).toContain(phases[name]);
      samePhase(draw, "Battery 0", phases["Roof 0"] as Phase);
      samePhase(draw, "Battery 2", "L2");
    }
    const apart = result.draws.filter((draw) => phasesOf(draw)["Battery 1"] !== phasesOf(draw)["Roof 1"]);
    expect(apart.length).toBeGreaterThan(15);
  });

  test("use all three phases if the roofs at their bus are on different ones", () => {
    const network = street({ solar: [roof], batteries: [{ pMw: -0.005 }] });
    for (const phase of ["unknown", "L1"] as const) {
      const both = network.copy();
      both.addStaticGenerator({ name: "Garage", bus: "House 0", ...roof, phase });
      const { draws } = runUnknownPhases(both, { ...EXACT, draws: 30 });
      const same = draws.filter((draw) => {
        const { "Roof 0": one, Garage: other } = phasesOf(draw);
        samePhase(draw, "Battery 0", one === other ? one as Phase : "all");
        return one === other;
      });
      expect(same.length).toBeGreaterThan(3);
      expect(same.length).toBeLessThan(20);
    }
  });

  test("do not change which phase anything else gets", () => {
    const parts = { loads: times(4, charger), solar: times(4, roof) };
    const without = runUnknownPhases(street(parts), { draws: 30 }).draws.map(phasesOf);
    const result = runUnknownPhases(street({ ...parts, batteries: [shared, own, shared, own] }), { draws: 30 });
    expect(result.draws.map(phasesOf)).toMatchObject(without);
  });

  test("an even spread has all three phases, even next to a roof on a single one", () => {
    const network = street({ loads: [charger], solar: [{ ...roof, phase: "L1" }], batteries: [own] });
    const { evenly } = runUnknownPhases(network, { ...EXACT, draws: 1 });
    expect(phasesOf(evenly)).toEqual({ "Charger 0": undefined, "Roof 0": "L1", "Battery 0": "all" });
    expect(valuesOf(evenly)).toEqual(close(alone(evenly)));
  });

  test("with everything on one phase, they go with the generation", () => {
    const network = street({ loads: [charger, charger], solar: [roof, undefined], batteries: [own, { ...own, pMw: -0.003 }] });
    const onPhases = (ofLoads: Phase, others: Phase): number[] => {
      const copy = network.copy();
      for (const { id } of copy.loads) copy.loads.update(id, { phase: ofLoads });
      copy.staticGenerators.update("Roof 0", { phase: others });
      for (const { id } of copy.batteries) copy.batteries.update(id, { phase: others });
      return alone({ network: copy } as Arrangement);
    };
    const all = PHASES.map((others) => onPhases("L1", others));
    const worst = KINDS.map((_, i) => (i === 0 ? Math.min : Math.max)(...all.map((values) => values[i])));
    expect(valuesOf(runUnknownPhases(network, { ...EXACT, draws: 1 }).allOnOne)).toEqual(close(worst));
  });

  test("can be all that is on an unknown phase", () => {
    const network = street({ loads: [{ pMw: 0.011 }], batteries: [own, own] });
    const { draws, allOnOne } = runUnknownPhases(network, { ...EXACT, draws: 20 });
    for (const draw of draws) expect(valuesOf(draw)).toEqual(close(alone(draw)));
    network.batteries.update("Battery 0", { phase: "L1" });
    network.batteries.update("Battery 1", { phase: "L1" });
    expect(valuesOf(allOnOne)).toEqual(close(alone({ network } as Arrangement)));
  });
});

describe("over time", () => {
  /** Values that look like chance, different ones in each column. */
  const randomValues = (names: readonly string[], steps: number): Record<string, number[]> => {
    const random = randomNumbers(7);
    return Object.fromEntries(names.map((name) => [name, Array.from({ length: steps }, () => random() * (random() < 0.3 ? 0 : 1))]));
  };
  const names = ["home", "sun", "car 1", "car 2"];
  const cars = [1, 2, 1, 2, 2].map((i) => ({ ...charger, pMw: 0.011, qMvar: 0.002, profile: `car ${i}` }));
  const roofs = times(5, { ...roof, pMw: 0.01, profile: "sun" });
  const home = { name: "Home", bus: "House 3", pMw: 0.005, profile: "home" };
  const unknown = { phase: "unknown" } as const;
  const homes = [1, 2, 3, 4].map((i) => ({ ...home, name: `Home ${i}`, bus: `House ${i}`, pMw: 0.001 * i }));
  const limited = roofs.map((each, i) => ({ ...each, pMw: 0.01 + 0.001 * i, maxFeedInPercent: 30 + 10 * (i % 3) }));

  test.each<[string, Parts]>([
    ["chargers and solar", { loads: cars, solar: roofs, others: [home] }],
    ["some phases that are known", { loads: cars.map((car, i) => (i === 1 ? { ...car, phase: "L3" } : car)), solar: roofs.map((each, i) => (i > 2 ? { ...each, phase: "L1" } : each)), others: [home] }],
    ["something that never changes", { loads: [...cars.slice(0, 3), { ...charger, pMw: 0.006, qMvar: 0.001 }], solar: [{ ...roof, qMvar: 0.002 }, ...roofs.slice(1)], others: [home] }],
    ["only the energy of a year", { loads: [...cars.slice(0, 3), { phase: "unknown", mwhPerYear: 40, profile: undefined }], solar: roofs, others: [home] }],
    ["loads that depend on the voltage", { loads: cars.map((car) => ({ ...car, constZPPercent: 60, constIQPercent: 30 })), solar: roofs }],
    ["inverters that go by their power", { loads: cars, solar: roofs.map((each, i) => ({ ...each, qCurve: "cosPhi(P)", snMva: i === 1 ? 0.02 : undefined, scaling: i === 2 ? 0.5 : 1 })) }],
    ["inverters that go by the voltage", { loads: cars, solar: roofs.map((each) => ({ ...each, pMw: 0.014, qCurve: "Q(V)" })) }],
    ["batteries on the phase of their roof", { loads: cars, solar: roofs, batteries: [{}, { charging: "solar peak" }, undefined, { charging: "02:00-05:00" }, { snMva: 0.002 }], others: [home] }],
    ["batteries on a phase of their own", { loads: cars, solar: roofs, batteries: [unknown, { ...unknown, charging: "solar peak" }, { phase: "all" }, { phase: "L2" }, { ...unknown, charging: "02:00-05:00" }] }],
    ["batteries with values of their own", { loads: cars, solar: roofs.slice(0, 3), batteries: [{ profile: "home", pMw: -0.004, qMvar: 0.001 }, { ...unknown, profile: "home", pMw: 0.003, qMvar: -0.001 }, { profile: "home" }] }],
    ["batteries where the roof never changes", { loads: cars, solar: [{ ...roof, pMw: 0.006 }, { ...roof, qCurve: "cosPhi(P)", profile: "sun", pMw: 0.01 }], batteries: [{}, { charging: "solar peak" }] }],
    ["limits on what roofs feed in", { loads: cars, solar: limited, others: homes }],
    ["limits and inverters that go by their power", { loads: cars, solar: limited.map((each) => ({ ...each, qCurve: "cosPhi(P)" })), others: homes }],
    ["limits and inverters that go by the voltage", { loads: cars, solar: limited.map((each) => ({ ...each, qCurve: "Q(V)" })), others: homes }],
    ["limits, and reactive power that never changes", { loads: cars, solar: limited.map((each) => ({ ...each, profile: "roof", pMw: 0, qMvar: 0.002 })), others: homes }],
    ["limits and batteries", { loads: cars, solar: limited, batteries: times(5, { charging: "solar peak" }), others: homes }],
    ["taps that move", { loads: cars, solar: roofs, others: [home], transformer: { tapSide: "hv", tapMin: -6, tapMax: 6, tapStepPercent: 1, controlSide: "lv", vmLowerPu: 0.994, vmUpperPu: 1.006 } }],
  ])("the worst values are the same as in a calculation of every hour, with %s", (_case, parts) => {
    const network = street(parts);
    for (const steps of [24, 800]) {
      const values = randomValues(names, steps);
      const options = { ...EXACT, profiles: { values: { ...values, "roof (kW)": values.sun.map((share) => 12 * share) }, stepMinutes: 60 }, draws: 6 };
      const result = runUnknownPhases(network, options);
      const spread = valuesOf(result.evenly).slice(0, 4);
      expect(spread).toEqual(close(overTime(result.evenly, options).slice(0, 4)));
      for (const arranged of [...result.draws, result.inTurn]) expect(valuesOf(arranged)).toEqual(close(overTime(arranged, options)));
    }
  });

  test("with a limit, a night can be the worst, even if hundreds of sunny quarter hours look a bit worse", () => {
    const network = street({
      loads: times(5, { ...charger, pMw: 0.011, mwhPerYear: 6, profile: "single car" }),
      solar: times(5, { ...roof, pMw: 0.03, profile: "solar", maxFeedInPercent: 42.5 }),
      others: times(5, home).map((each, i) => ({ ...each, name: `Home ${i}`, bus: `House ${i}`, pMw: undefined, mwhPerYear: 20 })),
    });
    const options = { ...EXACT, profiles: germany2019, checks: false };
    const { evenly } = runUnknownPhases(network, { ...options, draws: 1 });
    expect(evenly.busiestLine!.time!.slice(11, 13)).toBe("20");
    expect(valuesOf(evenly).slice(0, 4)).toEqual(close(overTime(evenly, options).slice(0, 4)));
  });

  // At the end of a long street, inverters change the voltage a lot. They start at one voltage, and are off at night.
  test.each(["Q(V)", [[0.96, 0.44], [1.04, -0.44]]] as const)("in a weak street, inverters with the curve %j do not hide the worst moments", (qCurve) => {
    const network = street({
      loads: Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? { ...charger, profile: "single car" } : undefined)),
      solar: times(12, { ...roof, pMw: 0.005, profile: "solar", qCurve }),
      others: Array.from({ length: 12 }, (_, i) => ({ name: `Home ${i}`, bus: `House ${i}`, profile: "home", mwhPerYear: 4 })),
    });
    network.externalGrids.update("Grid", { vmPu: 1.04 });
    const options = { ...EXACT, profiles: germany2019, checks: false, from: "2019-04-01", to: "2019-04-28", draws: 6 };
    const { draws, inTurn } = runUnknownPhases(network, options);
    for (const arranged of [...draws, inTurn]) expect(valuesOf(arranged)).toEqual(close(overTime(arranged, options)));
  });

  test("roofs that are held back take their phases in turn as well", () => {
    const { inTurn } = runUnknownPhases(street({ solar: limited }), { profiles: { values: randomValues(names, 24), stepMinutes: 60 }, draws: 1 });
    expect(Object.values(phasesOf(inTurn)).sort()).toEqual(["L1", "L1", "L2", "L2", "L3"]);
  });

  test("also finds the busiest line if its neutral carries less than the phases", () => {
    const network = street({ loads: [undefined, undefined, undefined, ...cars], others: [home] });
    // The first three are in a row. Which one is the busiest depends on how uneven the phases are at the moment.
    network.lines.update("Cable 0", { maxIKa: 0.2, neutralPercent: 30 });
    network.lines.update("Cable 1", { maxIKa: 0.1, neutralPercent: 100 });
    network.lines.update("Cable 2", { maxIKa: 0.3, neutralPercent: 80 });
    const found = new Set<string>();
    for (const steps of [6, 300]) {
      const options = { ...EXACT, profiles: { values: randomValues(names, steps), stepMinutes: 60 }, draws: 20 };
      for (const draw of runUnknownPhases(network, options).draws) {
        expect(valuesOf(draw)).toEqual(close(overTime(draw, options)));
        const { id, phase } = draw.busiestLine!;
        found.add(`${network.lines.get(id).name} ${phase === "neutral" ? "neutral" : "phase"}`);
      }
    }
    expect([...found].sort()).toEqual(["Cable 0 neutral", "Cable 1 phase"]);
  });

  test("names the first time when it comes up", () => {
    const day = randomValues(names, 24);
    const profiles = { values: Object.fromEntries(names.map((name) => [name, times(30, day[name]).flat()])), stepMinutes: 60, start: "2026-03-01" };
    const { draws } = runUnknownPhases(street({ loads: cars, solar: roofs }), { profiles, draws: 3 });
    for (const draw of draws) {
      const { lowestVoltage, highestUnbalance } = runTimeSeries(draw.network, { profiles });
      expect(draw.lowestVoltage).toMatchObject({ id: lowestVoltage!.id, phase: lowestVoltage!.phase, step: lowestVoltage!.step, time: lowestVoltage!.time });
      expect(draw.highestUnbalance).toMatchObject({ id: highestUnbalance!.id, step: highestUnbalance!.step });
      expect(draw.lowestVoltage!.step).toBeLessThan(24);
      expect(draw.lowestVoltage!.time).toMatch(/^2026-03-01 /);
    }
  });

  test("leaves out gaps, and everything before and after the part that is asked for", () => {
    const values = randomValues(names, 24 * 20);
    for (let hour = 24 * 5; hour < 24 * 7; hour++) values["home"][hour] = NaN;
    const options = { ...EXACT, profiles: { values, stepMinutes: 60, start: "2026-03-01" }, from: "2026-03-04", to: "2026-03-15", draws: 4 };
    const result = runUnknownPhases(street({ loads: cars, solar: roofs, others: [home] }), options);
    for (const draw of result.draws) {
      expect(valuesOf(draw)).toEqual(close(overTime(draw, options)));
      for (const kind of KINDS) {
        const day = Number(draw[kind]!.time!.slice(8, 10));
        expect(day >= 4 && day <= 15 && day !== 6 && day !== 7).toBe(true);
      }
    }
  });

  test("needs at least one moment at which everything has a value", () => {
    const values = { home: [1, 1, ...times(20, NaN)], "car 1": [...times(20, NaN), 1, 1], "car 2": times(22, 1) };
    expect(problemWith(() => runUnknownPhases(street({ loads: cars, others: [home] }), { profiles: { values, stepMinutes: 60 } }))).toBe(
      'From 00:00 to 21:00 there are always some values missing, in "car 1" and "home".',
    );
  });

  test("warnings and assumptions are about the typical draw", () => {
    const network = street({ loads: [...cars, { ...charger, pMw: 0.012, profile: "car 1" }], solar: roofs });
    const result = runUnknownPhases(network, { profiles: { values: randomValues(names, 200), stepMinutes: 60 }, draws: 20 });
    const typical = runTimeSeries(result.typical.network, { profiles: { values: randomValues(names, 200), stepMinutes: 60 } });
    expect(result.assumptions).toEqual(typical.assumptions);
    expect(result.warnings).toEqual([expect.stringMatching(/^At day \d+ \d\d:00: Load "Charger 5": it has 1[12]\.?\d* kW on a single phase\. From 11 kW on, /)]);
    expect(typical.warnings).toEqual([expect.stringMatching(/^At day \d+ \d\d:00: Load "Charger 5": it has 1[12]\.?\d* kW on a single phase\. From 11 kW on, /)]);
    expect(runUnknownPhases(network, { profiles: { values: randomValues(names, 200), stepMinutes: 60 }, draws: 2, checks: false }).warnings).toEqual([]);
  });
});

describe("without a solution", () => {
  // A long street that can carry this if it is spread well.
  const network = street({ loads: times(6, { ...charger, pMw: 0.02 }), metres: 130 });

  test("such draws are counted, and are the worst ones", () => {
    const { draws, drawsWithoutSolution, worst, in95Of100, allOnOne, evenly, typical } = runUnknownPhases(network, { draws: 200 });
    expect(drawsWithoutSolution).toBe(draws.filter(({ converged }) => !converged).length);
    expect(drawsWithoutSolution).toBeGreaterThan(10);
    expect(drawsWithoutSolution).toBeLessThan(100);
    for (const { converged, network: drawn } of draws.slice(0, 50)) expect(runPowerFlow(drawn).converged).toBe(converged);
    for (const row of [worst, in95Of100, allOnOne]) expect(row).toEqual({ converged: false });
    for (const row of [evenly, typical]) expect(row.lowestVoltage!.value).toBeLessThan(0.95);
  });

  test("if not even an even spread has one, no draw does", () => {
    const heavy = street({ loads: times(6, { ...charger, pMw: 0.08 }), metres: 130 });
    const values = { car: times(200, 1) };
    for (const profiles of [undefined, { values, stepMinutes: 60 }]) {
      for (const { id } of heavy.loads) heavy.loads.update(id, { profile: profiles && "car" });
      const result = runUnknownPhases(heavy, { draws: 30, profiles });
      expect(result.evenly.converged).toBe(false);
      expect(result.drawsWithoutSolution).toBe(30);
      expect(result.typical.network.loads.get("Charger 0").phase).not.toBe("unknown");
    }
  });
});

describe("how many draws", () => {
  const network = street({ loads: [charger, charger] });

  test("can be given, or limited by the time that they take", () => {
    expect(runUnknownPhases(network, { draws: 3 }).draws).toHaveLength(3);
    expect(runUnknownPhases(network, { longestMs: 0 }).draws).toHaveLength(20);
    expect(runUnknownPhases(network, { longestMs: 0, draws: 4 }).draws).toHaveLength(4);
    expect(runUnknownPhases(network, { profiles: { values: { "Charger 0": [1, 0], "Charger 1": [0, 1] }, stepMinutes: 60 } }).draws).toHaveLength(100);
  });

  test("are counted while it calculates, and an error can stop it", () => {
    const done: number[] = [];
    const { draws } = runUnknownPhases(network, { draws: 4, onDraw: (count) => void done.push(count) });
    expect(draws).toHaveLength(4);
    // An even spread, in turn and all on one phase come first.
    expect(done).toEqual([0, 0, 0, 0, 1, 2, 3]);
    const stop = (count: number): void => {
      if (count === 2) throw new Error("That is enough.");
    };
    expect(() => runUnknownPhases(network, { draws: 4, onDraw: stop })).toThrow("That is enough.");
  });

  test("over time, can also be stopped within a draw, or before the first one", () => {
    const values = Array.from({ length: 7 * 24 }, (_, i) => i % 5);
    const over = { draws: 2, profiles: { values: { "Charger 0": values, "Charger 1": values }, stepMinutes: 60 } };
    const done: number[] = [];
    runUnknownPhases(network, { ...over, onDraw: (count) => void done.push(count) });
    // For each of them once, once for each kind of value, and before every hour that it calculates. While it gets ready, too.
    const first = done.indexOf(1);
    expect(done).toEqual([...Array(first).fill(0), ...Array(done.length - first).fill(1)]);
    expect(done.length - first).toBe(1 + 5 + 5);
    for (const last of [0, 8, done.length - 1]) {
      let calls = 0;
      const stop = (): void => {
        if (calls++ === last) throw new Error("That is enough.");
      };
      expect(() => runUnknownPhases(network, { ...over, onDraw: stop })).toThrow("That is enough.");
      expect(calls).toBe(last + 1);
    }
  });

  test.each([0, -5, 1.5, NaN, "10"])("cannot be %s", (draws) => {
    expect(problemWith(() => runUnknownPhases(network, { draws: draws as number }))).toMatch(/^draws must be a whole number above 0, got .+\.$/);
  });
});

describe("where unknown phases do not work", () => {
  const network = street({ loads: [charger, { ...charger, phase: "L1" }], solar: [roof] });
  const profiles = { values: { home: [1, 2] }, stepMinutes: 60 };

  test.each<[string, () => unknown, string]>([
    ["a power flow", () => runPowerFlow(network), "runUnknownPhases draws it by chance many times."],
    ["a time series", () => runTimeSeries(network, { profiles }), "runUnknownPhases draws it by chance many times."],
    ["outages", () => runOutages(network, ["lines"]), 'Outages need known ones, such as "L1".'],
  ])("%s says so", (_case, act, hint) => {
    expect(problemWith(act)).toBe(`Load "Charger 0": its phase is unknown. ${hint} The same goes for Static generator "Roof 0".`);
  });

  test("but a short circuit does not depend on them", () => {
    const known = network.copy();
    known.loads.update("Charger 0", { phase: "L2" });
    expect(runShortCircuit(network).bus("House 1").ikssKa).toBe(runShortCircuit(known).bus("House 1").ikssKa);
  });

  test("without any, there is nothing to draw", () => {
    const none = street({ loads: [{ pMw: 0.0037, phase: "L1" }, { ...charger, inService: false }] });
    expect(problemWith(() => runUnknownPhases(none))).toBe(
      'Nothing in service has "unknown" as its phase, so there is nothing to draw. runPowerFlow and runTimeSeries calculate such a grid.',
    );
  });
});
