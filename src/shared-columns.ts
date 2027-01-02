import { shareLeft } from "./model/feed-in-limits.ts";
import type { StaticGenerator } from "./network/equipment.ts";
import { type Limited, sumAt } from "./profiles/held-back.ts";
import { type PowerOverTime, together } from "./profiles/homes.ts";
import type { PowerOnPhases, ValuesOverTime } from "./worst-steps.ts";

/** With fewer kinds of homes, there is little to gain. */
const FEWEST_KINDS = 4;
/** A smaller difference than this share is only rounding. */
const ROUNDING = 1e-9;

/** Homes that are held back at nearly the same steps, as if all of them were a single one. */
interface Alike {
  readonly could: number;
  /** How many kinds of homes it stands for. */
  kinds: number;
  couldMw: number;
  mostMw: number;
  drawn: PowerOverTime;
}

/** Where a column gets its values from: another column, or always the same number. */
type Source = { readonly column: number } | { readonly always: number };

/**
 * Says nearly the same with other columns, of which most are 0 at each step. Estimates are many times faster with that.
 *
 * Every kind of home with a limit has a column of its own, and there can be a thousand of them. But while a limit holds, a static
 * generator feeds in what it may plus what its home draws, and otherwise what it can. All of them have the columns for that in
 * common. So each only needs one more where it is held back and most others are not, or the other way round. Homes that are alike
 * share that one too, so for a few steps, what some of them feed in is off by up to a few percent of what they draw.
 */
export function shareColumns(
  powers: readonly PowerOnPhases[], over: ValuesOverTime, limited: readonly Limited[],
): { readonly powers: readonly PowerOnPhases[]; readonly over: ValuesOverTime } {
  // Several at one bus that follow other values each get a share that changes all the time.
  const limitOf = new Map(limited.filter(({ limit, could, does }) => could !== does && limit.could.mwPerValue.size === 1).map((each) => [each.item.id, each]));
  const limitOn = ({ list, item, mwPerValue }: PowerOnPhases): Limited | undefined =>
    list === "staticGenerators" && mwPerValue !== 0 ? limitOf.get(item.id as StaticGenerator["id"]) : undefined;
  const kinds = new Map(powers.flatMap((power) => {
    const one = limitOn(power);
    return one === undefined ? [] : [[one.does, one] as const];
  }));
  if (kinds.size < FEWEST_KINDS) return { powers, over };

  const numbersOf = new Map<string, number>();
  const homes: Alike[] = [];
  /** For each kind of home, which of those it belongs to. */
  const homeOf = new Map(Array.from(kinds, ([does, { limit: { mostMw, drawn, could: { mwPerValue } }, could }]) => {
    const couldMw = mwPerValue.get(could)!;
    const key = [could, shareOf(mostMw, couldMw), nearly(drawn.alwaysMw / couldMw)];
    for (const [column, mw] of drawn.mwPerValue) key.push(column, nearly(mw / couldMw));
    const number = numbersOf.get(key.join()) ?? homes.push({ could, kinds: 0, couldMw: 0, mostMw: 0, drawn: together() }) - 1;
    numbersOf.set(key.join(), number);
    const home = homes[number];
    home.kinds++;
    home.couldMw += couldMw;
    home.mostMw += mostMw;
    home.drawn = together(home.drawn, drawn);
    return [does, number];
  }));

  /** What each column has while most of them are free, and while most are held back. Those of the homes come first. */
  const columns = homes.map(() => ({ ifFree: NOTHING, ifHeld: NOTHING }));
  const numbers = new Map<string, number>();
  const columnFor = (ifFree: Source, ifHeld: Source): number => {
    const key = JSON.stringify([ifFree, ifHeld]);
    if (!numbers.has(key)) numbers.set(key, columns.push({ ifFree, ifHeld }) - 1);
    return numbers.get(key)!;
  };
  const sameAs = (column: number): number => columnFor({ column }, { column });
  const shared = powers.flatMap((power): PowerOnPhases[] => {
    const { item, column, reactiveColumn, mwPerValue, mvarPerValue } = power;
    const one = limitOn(power);
    if (one === undefined) return [{ ...power, column: sameAs(column), reactiveColumn: sameAs(reactiveColumn) }];
    const { limit: { mostMw, drawn, could }, could: from } = one;
    const all = could.mwPerValue.get(from)!;
    const mvarPerMw = reactiveColumn === column ? mvarPerValue / mwPerValue : 0;
    const hasCurve = (item as StaticGenerator).qCurve !== undefined;
    const even = { ...item, qCurve: undefined } as StaticGenerator;
    /** Its share of what all with this limit feed in together. */
    const part = (number: number, mw: number): PowerOnPhases => {
      const own = (mw * mwPerValue) / all;
      return { ...power, item: even, column: number, reactiveColumn: number, mwPerValue: own, mvarPerValue: own * mvarPerMw };
    };
    return [
      part(columnFor({ column: from }, { always: shareOf(mostMw, all) }), all), part(homeOf.get(column)!, all),
      ...(drawn.alwaysMw === 0 ? [] : [part(columnFor(NOTHING, { always: 1 }), drawn.alwaysMw)]),
      ...Array.from(drawn.mwPerValue, ([of, mw]) => part(columnFor(NOTHING, { column: of }), mw)),
      // Only the reactive power, if it has values of its own or goes by the voltage.
      ...(reactiveColumn === column ? [] : [{ ...power, item: even, column: 0, reactiveColumn: sameAs(reactiveColumn), mwPerValue: 0 }]),
      ...(hasCurve ? [{ ...power, column: 0, reactiveColumn: 0, mwPerValue: 0, mvarPerValue: 0 }] : []),
    ];
  });

  const all = homes.map(({ drawn, ...home }) => ({ ...home, drawnAt: sumAt(drawn) }));
  const values = new Float64Array(columns.length);
  const valuesAt = (step: number): Float64Array => {
    const given = over.valuesAt(step);
    let held = 0;
    for (const { could, couldMw, mostMw, drawnAt, kinds: count } of all) if (given[could] * couldMw > mostMw + drawnAt(given)) held += count;
    const areHeld = 2 * held > kinds.size;
    columns.forEach(({ ifFree, ifHeld }, i) => {
      const from = areHeld ? ifHeld : ifFree;
      values[i] = "always" in from ? from.always : given[from.column];
    });
    all.forEach(({ could, couldMw, mostMw, drawnAt }, i) => {
      const [mw, drawnMw] = [given[could] * couldMw, drawnAt(given)];
      const different = mw * shareLeft(mw, mostMw, drawnMw) - (areHeld ? mostMw + drawnMw : mw);
      if (Math.abs(different) > ROUNDING * Math.abs(mw)) values[i] = different / couldMw;
    });
    return values;
  };
  return { powers: shared, over: { ...over, valuesAt } };
}

const NOTHING: Source = { always: 0 };

/** Without rounding errors, which would make the same limit look like two. */
const shareOf = (mw: number, ofMw: number): number => Number((mw / ofMw).toPrecision(12));

/** The same number for shares that are less than 5% apart, or nearly so. */
const nearly = (share: number): number => (share > 0 ? Math.round(20 * Math.log(share)) : share);
