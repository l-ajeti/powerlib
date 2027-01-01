import { expect, test } from "vitest";
import {
  type ConvergedPowerFlow, type GridInput, type LineInput, type LoadInput, Network, runPowerFlow,
} from "../../src/index.ts";
import { converged } from "./over-time.ts";

/*
 * Four grids with another power on each phase, and what PowerFactory, a commercial program, finds for them. The grids and
 * numbers are those in pandapower's own tests (test_runpp_3ph.py and pf_results.py). Its licence is in PANDAPOWER-LICENSE.
 */

/** A value for each of L1, L2 and L3. */
type Three = readonly [number, number, number];
/** The same for both ends of a line, or for the sides of a transformer with high and low voltage. */
type Ends = readonly [Three, Three];
/** The external grid is not the same as in powerlib, see below. */
type Grid = Omit<GridInput, "externalGrids">;
interface Published {
  /** The voltage in per unit. */
  readonly buses: Readonly<Record<string, Three>>;
  /** The current, and the active and reactive power that goes in. */
  readonly lines: Readonly<Record<string, { readonly ka: Ends; readonly mw?: Ends; readonly mvar?: Ends }>>;
  readonly transformers?: Readonly<Record<string, { readonly ka: Ends }>>;
}

const PHASES = ["L1", "L2", "L3"] as const;
const loads = (bus: string, mw: Three, mvar: Three): LoadInput[] =>
  PHASES.map((phase, i) => ({ bus, phase, pMw: mw[i], qMvar: mvar[i] }));
/** With its resistance, reactance and capacitance per km, first the usual ones and then those of the zero sequence. */
const line = (name: string, lengthKm: number, [r, x, c]: Three, [r0, x0, c0]: Three): LineInput => {
  const [fromBus, toBus] = name.split(" to ");
  return {
    name, fromBus, toBus, lengthKm, rOhmPerKm: r, xOhmPerKm: x, cNfPerKm: c, r0OhmPerKm: r0, x0OhmPerKm: x0, c0NfPerKm: c0,
  };
};

const TWO_BUSES: Grid = {
  buses: [{ name: "1", vnKv: 110 }, { name: "2", vnKv: 110 }],
  lines: [line("1 to 2", 50, [0.0212, 0.1162389, 230], [0.0848, 0.4649556, 230.6])],
  loads: loads("2", [50, 10, 10], [50, 15, 5]),
};
const FOUR_BUSES: Grid = {
  buses: ["n", "k", "m", "p"].map((name) => ({ name, vnKv: 110 })),
  lines: [
    line("n to m", 1, [0.0385, 0.1319469, 170], [0.154, 0.5277876, 170.4]),
    line("n to p", 1, [0.0385, 0.1319469, 170], [0.154, 0.5277876, 170.4]),
    line("n to k", 1, [0.0251, 0.1225221, 210], [0.1005, 0.4900884, 200.5]),
    line("k to m", 1, [0.0212, 0.1162389, 230], [0.0848, 0.4649556, 230.6]),
    line("k to p", 1, [0.0762, 0.1507964, 140], [0.3048, 0.6031856, 140.3]),
  ],
  loads: [
    ...loads("k", [50, 80, 20], [20, 60, 5]),
    ...loads("m", [50, 10, 10], [50, 15, 5]),
    ...loads("p", [50, 60, 10], [20, 20, 5]),
  ],
};
const LOW_VOLTAGE: Grid = {
  buses: [{ name: "1", vnKv: 0.4 }, { name: "2", vnKv: 0.4 }],
  lines: [line("1 to 2", 0.4, [0.1013, 0.06911504, 690], [0.4053, 0.2764602, 312.4])],
  loads: [{ bus: "2", pMw: 0.01, qMvar: 0.01 }, ...loads("2", [0.02, 0.015, 0.025], [0.01, 0.005, 0.01])],
};
/** Two transformers, each with loads at its busbar and at the end of its cables. */
const twoStreets = (vectorGroup: string): Grid => {
  const cable = (name: string): LineInput =>
    ({ ...line(name, 0.5, [0.1941, 0.747699, 1160], [0.7766, 0.29908, 4962]), parallel: 10 });
  const transformer = {
    snMva: 1.6, vnHvKv: 10, vnLvKv: 0.4, vkPercent: 6, vkrPercent: 0.78125, pfeKw: 2.7, i0Percent: 0.16875, vectorGroup,
    vk0Percent: 6, vkr0Percent: 0.78125, mag0Percent: 10_000, si0HvPartial: 0.9,
  };
  return {
    buses: Object.entries({ grid: 10, "T1 high": 10, "T1 low": 0.4, A1: 0.4, "T2 low": 0.4, B1: 0.4, B3: 0.4 })
      .map(([name, vnKv]) => ({ name, vnKv })),
    lines: [
      line("grid to T1 high", 0.5, [0.2567, 0.1130973, 350], [1.0267, 0.4523892, 367.6]),
      cable("T1 low to A1"), cable("T2 low to B1"), cable("T2 low to B3"),
    ],
    transformers: [
      { name: "T1", hvBus: "T1 high", lvBus: "T1 low", ...transformer },
      { name: "T2", hvBus: "grid", lvBus: "T2 low", ...transformer },
    ],
    loads: [
      ...loads("A1", [0.01, 0.02, 0.03], [0.003, 0.002, 0.001]),
      ...loads("T1 low", [0.03, 0.028, 0.027], [0.0048, 0.0036, 0.0043]),
      ...loads("T1 low", [0.039, 0.0289, 0.0279], [0.00489, 0.00369, 0.00439]),
      ...loads("B1", [0.015, 0.025, 0.035], [0.0035, 0.0025, 0.0015]),
      ...loads("T2 low", [0.035, 0.0285, 0.0275], [0.00485, 0.00365, 0.00435]),
      ...loads("B3", [0.0553, 0.0253, 0.0353], [0.00353, 0.00253, 0.00153]),
    ],
    staticGenerators: [{ bus: "T2 low", pMw: 0.05, qMvar: 0.01 }],
  };
};

const OF_TWO_BUSES: Published = {
  buses: {
    1: [0.96742893, 1.01302766, 1.019784],
    2: [0.74957533, 1.09137945, 1.05124282],
  },
  lines: {
    "1 to 2": {
      ka: [[1.34212045, 0.13715552, 0.22838401], [1.48537916, 0.26009611, 0.1674634]],
      mw: [[55.70772301, 8.7799379802, 9.3739293122], [-49.999992954, -9.9999996625, -10.000000161]],
      mvar: [[60.797262682, -0.88093549983, -11.441663679], [-49.999959283, -15.000000238, -4.9999997418]],
    },
  },
};
const OF_FOUR_BUSES: Published = {
  buses: {
    n: [0.98085729, 0.97711997, 1.04353786],
    k: [0.97828577, 0.97534651, 1.04470864],
    m: [0.97774307, 0.97648197, 1.04421233],
    p: [0.9780892, 0.97586805, 1.04471106],
  },
  lines: {
    "n to m": {
      ka: [[0.98898804851, 0.68943734, 0.19848961], [0.99093993, 0.69146384, 0.19966503]],
      mw: [[49.87434308, 33.86579548, 12.44659879], [-49.75842138, -33.90236497, -12.45155362]],
      mvar: [[36.16562613, 26.14426519, 4.25746428], [-36.19862688, -26.25675246, -4.50384238]],
    },
    "n to p": {
      ka: [[0.87075816277, 1.03463205, 0.19072622], [0.87210779, 1.03599167, 0.19188991]],
      mw: [[49.59359423, 58.53676842, 11.97553941], [-49.47110289, -58.55284705, -11.98669516]],
      mvar: [[21.969672, 26.37559958, 4.04458873], [-22.07474008, -26.34476811, -4.29078447]],
    },
    "n to k": {
      ka: [[0.95760407055, 1.14786582, 0.24829126], [0.95975383, 1.1502804, 0.24975553]],
      mw: [[50.87938854, 57.53628873, 15.54470531], [-50.76249094, -57.56374777, -15.56099267]],
      mvar: [[31.13888557, 41.99378843, 5.39758513], [-31.28560646, -41.99056453, -5.69609575]],
    },
    "k to m": {
      ka: [[0.21780921494, 0.42795803, 0.03706412], [0.22229619, 0.42603286, 0.03771703]],
      mw: [[0.23292404, -23.88471674, -2.45255095], [-0.24157862, 23.90236497, 2.45155361]],
      mvar: [[13.53037092, -11.4997206, 0.17971665], [-13.80137312, 11.25675247, -0.49615762]],
    },
    "k to p": {
      ka: [[0.03712221482, 0.10766244, 0.03093505], [0.03446871, 0.10500386, 0.03179428]],
      mw: [[0.5295669, 1.44846452, -1.98645639], [-0.52889712, -1.44715295, 1.98669515]],
      mvar: [[-2.24476446, -6.50971485, 0.5163791], [2.07474008, 6.34476812, -0.70921554]],
    },
  },
};
const OF_LOW_VOLTAGE: Published = {
  buses: {
    1: [0.99939853552, 1.0013885141, 0.99921580141],
    2: [0.97401782343, 0.98945593737, 0.96329605983],
  },
  lines: {
    "1 to 2": {
      ka: [[0.11946088987, 0.08812337783, 0.14074226065], [0.1194708224, 0.088131567331, 0.14075063601]],
      mw: [[0.023810539354, 0.01855791658, 0.029375192747], [-0.023333142958, -0.018333405987, -0.028331643666]],
      mvar: [[0.013901720672, 0.008421814704, 0.013852398586], [-0.013332756527, -0.008333413919, -0.013332422725]],
    },
  },
};
const WITHOUT_DELTA: Published = {
  buses: {
    grid: [0.99999787338, 1.0000016161, 1.0000005105],
    "T1 high": [0.99968050244, 0.99969237855, 0.99963282587],
    "T1 low": [0.99705343554, 0.99746838183, 0.99718586395],
    A1: [0.9948995116, 0.99458439962, 0.98674300489],
    B1: [0.99395111068, 0.99418423529, 0.9863564418],
    B3: [0.97850425826, 0.99234507124, 0.99521892713],
    "T2 low": [0.99742536231, 0.99837274406, 0.99814767609],
  },
  lines: {
    "grid to T1 high": { ka: [[0.014003237709, 0.013578415289, 0.015018686616], [0.014052352411, 0.013615497541, 0.015055831313]] },
    "T1 low to A1": { ka: [[0.045318234753, 0.087462622072, 0.13170744039], [0.045439631098, 0.087508398891, 0.13172221072]] },
    "T2 low to B1": { ka: [[0.067006161071, 0.10938206657, 0.15377206679], [0.067102516557, 0.10942952686, 0.15379184651]] },
    "T2 low to B3": { ka: [[0.24518449462, 0.11090275423, 0.15370539768], [0.24521447354, 0.1109479239, 0.15373201528]] },
  },
  transformers: {
    T1: { ka: [[0.014052351784, 0.013615496912, 0.015055830683], [0.34745891513, 0.3364754264, 0.37259351695]] },
    T2: { ka: [[0.015806285559, 0.011022367484, 0.014341144957], [0.39152062339, 0.27144774298, 0.3546449925]] },
  },
};
const WITH_DELTA: Published = {
  buses: {
    grid: [0.99999633365, 1.0000007177, 1.0000029487],
    "T1 high": [0.99966300361, 0.99968280267, 0.99965990087],
    "T1 low": [0.99703737513, 0.99745820246, 0.99721210683],
    A1: [0.99488339811, 0.99457396301, 0.98676946744],
    B1: [0.9939515775, 0.99418757133, 0.98635265387],
    B3: [0.97850473318, 0.99234834683, 0.99521515379],
    "T2 low": [0.99742581829, 0.99837603162, 0.99814393136],
  },
  lines: {
    "grid to T1 high": { ka: [[0.014110688122, 0.01373849924, 0.014763703519], [0.014164968965, 0.013770898582, 0.014800144789]] },
    "T1 low to A1": { ka: [[0.045318951491, 0.087463575817, 0.13170390089], [0.045440367054, 0.087509317164, 0.13171867828]] },
    "T2 low to B1": { ka: [[0.067006134761, 0.1093816954, 0.1537726556], [0.067102485041, 0.10942915967, 0.15379243712]] },
    "T2 low to B3": { ka: [[0.24518438107, 0.11090238404, 0.15370597872], [0.24521435453, 0.11094755768, 0.15373259815]] },
  },
  transformers: {
    T1: { ka: [[0.014164968341, 0.013770897951, 0.014800144159], [0.34746449192, 0.33647892194, 0.37258362522]] },
    T2: { ka: [[0.01492317272, 0.012146394959, 0.014229967227], [0.39152039065, 0.27144661055, 0.35464662852]] },
  },
};

/**
 * In PowerFactory, an external grid only holds the part of the voltage that turns motors. What makes the phases differ also
 * meets the impedance of the wider grid, as in a short circuit. In powerlib, it holds every phase. So here this impedance is
 * a line, and the voltage in front of it is the one that leaves 1 pu at the first bus.
 */
function solve(grid: Grid, sScMaxMva: number): ConvergedPowerFlow {
  const [{ name, vnKv }] = grid.buses!;
  const x = (1.1 * vnKv ** 2) / sScMaxMva / Math.hypot(1, 0.1);
  const widerGrid = line(`wider grid to ${name}`, 1, [0.1 * x, x, 0], [0.1 * x, x, 0]);
  for (let [round, vmPu] = [0, 1]; round < 20; round++) {
    const network = Network.fromJSON({
      ...grid,
      buses: [...grid.buses!, { name: "wider grid", vnKv }],
      externalGrids: [{ bus: "wider grid", vmPu, x0xMax: 1 }],
      lines: [...grid.lines!, widerGrid],
    });
    const result = converged(runPowerFlow(network, { toleranceMva: 1e-11, checks: false }));
    const atFirst = result.bus(name!).vmPu;
    if (Math.abs(atFirst - 1) < 1e-10) return result;
    vmPu /= atFirst;
  }
  throw new Error("Found no voltage for the wider grid.");
}

/** What PowerFactory finds is not exact either. Its own results miss the given loads by about as much. */
test.each([
  ["two buses with 110 kV", TWO_BUSES, 5000, OF_TWO_BUSES, { pu: 1.1e-6, ka: 5e-6, mw: 1e-4 }],
  ["four buses with 110 kV", FOUR_BUSES, 5000, OF_FOUR_BUSES, { pu: 1e-8, ka: 2e-8, mw: 2e-6 }],
  ["two buses with 0.4 kV", LOW_VOLTAGE, 10, OF_LOW_VOLTAGE, { pu: 4e-6, ka: 1e-5, mw: 2e-6 }],
  ["two streets with YNyn", twoStreets("YNyn"), 10_000, WITHOUT_DELTA, { pu: 4e-6, ka: 4e-5, mw: 0 }],
  ["two streets with Dyn", twoStreets("Dyn"), 10_000, WITH_DELTA, { pu: 4e-6, ka: 4e-5, mw: 0 }],
  // The numbers for both connections are the same.
  ["two streets with Yzn", twoStreets("Yzn"), 10_000, WITH_DELTA, { pu: 4e-6, ka: 4e-5, mw: 0 }],
])("PowerFactory finds the same for each phase: %s", (_, grid, sScMaxMva, published, allowed) => {
  const result = solve(grid, sScMaxMva);
  const worst = { pu: 0, ka: 0, mw: 0 };
  /** Compares some fields of a bus, a line or a transformer, each with its three published values. */
  const compare = (unit: keyof typeof worst, { phases }: { phases?: object }, known: Record<string, Three | undefined>): void => {
    for (const [field, values] of Object.entries(known)) values?.forEach((value, i) => {
      const found = (phases as Record<string, Record<string, number>>)[PHASES[i]][field];
      worst[unit] = Math.max(worst[unit], Math.abs(found - value));
    });
  };
  for (const [name, vmPu] of Object.entries(published.buses)) compare("pu", result.bus(name), { vmPu });
  for (const [name, { ka, mw, mvar }] of Object.entries(published.lines)) {
    compare("ka", result.line(name), { iFromKa: ka[0], iToKa: ka[1] });
    compare("mw", result.line(name), { pFromMw: mw?.[0], pToMw: mw?.[1], qFromMvar: mvar?.[0], qToMvar: mvar?.[1] });
  }
  for (const [name, { ka }] of Object.entries(published.transformers ?? {})) {
    compare("ka", result.transformer(name), { iHvKa: ka[0], iLvKa: ka[1] });
  }
  expect(Object.entries(worst).filter(([unit, off]) => !(off <= allowed[unit as keyof typeof worst]))).toEqual([]);
});
