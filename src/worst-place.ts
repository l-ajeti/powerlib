/** So many neighbours form a group, and so many groups form a larger one. */
const MEMBERS = 8;

/** By what each row gets multiplied. Rows with a 0 are left out. */
export interface Factors {
  readonly rows: Int32Array;
  readonly values: Float64Array;
}

/** Takes the factors of all rows. */
export function withoutZeros(all: Float64Array): Factors {
  let count = 0;
  for (let row = 0; row < all.length; row++) if (all[row] !== 0) count++;
  const [rows, values] = [new Int32Array(count), new Float64Array(count)];
  for (let row = 0, i = 0; i < count; row++) {
    if (all[row] === 0) continue;
    rows[i] = row;
    values[i++] = all[row];
  }
  return { rows, values };
}

/** All places, or all groups of the same size. */
interface Level {
  readonly count: number;
  /**
   * One group after the other, each with all of its rows, and in each row the numbers of its members. If these are groups
   * themselves, they have the highest number of any place in them. Their lowest ones come in the same order after all of those.
   */
  readonly numbers: Float64Array;
  /** How much further on the lowest numbers are. */
  readonly toLowest: number;
  /** Space for the results of one group. */
  readonly high: Float64Array;
  readonly low: Float64Array;
  readonly bounds: Float64Array;
}

/**
 * Finds the worst one of many places without looking at all of them. What counts at a place is the sum of some rows of numbers,
 * each times its own factor. Neighbours have similar numbers. So each group of neighbours knows the highest and the lowest number
 * that any of them has in each row, and so does each group of groups. Only where that can be bad enough, it takes a closer look.
 */
export class WorstPlace {
  readonly #parts: 1 | 2;
  readonly #rows: number;
  /** The places first, then groups of them, and so on, until a single group has everything. */
  readonly #levels: Level[] = [];
  /** Those that count at the moment. */
  #factors: Factors = withoutZeros(new Float64Array(0));

  /**
   * The matrix has one row after the other. With two parts, each place has a real and an imaginary part in it, next to each other,
   * and how bad it is depends on the size. Neighbours should be close to each other. Where a factor is below 0, it can take other
   * numbers.
   */
  constructor(parts: 1 | 2, rows: number, matrix: Float64Array, forBelow = matrix) {
    [this.#parts, this.#rows] = [parts, rows];
    let [highest, lowest] = [matrix, forBelow];
    for (let count = matrix.length / rows / parts; ; count = Math.ceil(count / MEMBERS)) {
      this.#levels.push(levelOf(parts, rows, highest, lowest));
      if (count <= 1) break;
      [highest, lowest] = extremesOf(parts, rows, highest, lowest);
    }
  }

  /** How bad the worst place is, or least if none is worse than that. */
  worstWith(factors: Factors, least: number): number {
    this.#factors = factors;
    return this.#worstIn(this.#levels.length - 1, 0, least);
  }

  #worstIn(level: number, group: number, least: number): number {
    const bounds = this.#boundsIn(level, group);
    let worst = least;
    for (;;) {
      let next = 0;
      for (let i = 1; i < bounds.length; i++) if (bounds[i] > bounds[next]) next = i;
      // Written like this, it also ends if a number is missing.
      if (!(bounds[next] > worst)) return worst;
      if (level === 0) return bounds[next];
      worst = this.#worstIn(level - 1, group * MEMBERS + next, worst);
      bounds[next] = -Infinity;
    }
  }

  /**
   * How bad each member of a group is, or how bad it can be at most if it is a group itself. This is also true for the last digit,
   * because groups and places add up their numbers in the same order, and rounding never swaps two of them.
   */
  #boundsIn(level: number, group: number): Float64Array {
    const { count, numbers, toLowest, high, low, bounds } = this.#levels[level];
    const first = group * this.#rows * high.length;
    this.#sum(high, numbers, first, first + toLowest);
    if (this.#parts === 2 && level > 0) this.#sum(low, numbers, first + toLowest, first);
    for (let i = 0; i < bounds.length; i++) {
      if (group * MEMBERS + i >= count) bounds[i] = -Infinity;
      else if (this.#parts === 1) bounds[i] = high[i];
      else if (level === 0) bounds[i] = sizeOf(high[2 * i], high[2 * i + 1]);
      else bounds[i] = sizeOf(Math.max(high[2 * i], -low[2 * i]), Math.max(high[2 * i + 1], -low[2 * i + 1]));
    }
    return bounds;
  }

  /**
   * Adds up all rows of one group, each times its factor. They start at one of two places, depending on whether the factor is above
   * or below 0. Most of the time for a draw goes here. Four rows at once are much faster, and so is code without any short-hands.
   */
  #sum(sums: Float64Array, numbers: Float64Array, ifAbove: number, ifBelow: number): void {
    const rows = this.#factors.rows;
    const factors = this.#factors.values;
    const count = rows.length;
    const size = sums.length;
    sums.fill(0);
    let k = 0;
    for (; k + 3 < count; k += 4) {
      const byA = factors[k];
      const byB = factors[k + 1];
      const byC = factors[k + 2];
      const byD = factors[k + 3];
      const atA = rows[k] * size + (byA > 0 ? ifAbove : ifBelow);
      const atB = rows[k + 1] * size + (byB > 0 ? ifAbove : ifBelow);
      const atC = rows[k + 2] * size + (byC > 0 ? ifAbove : ifBelow);
      const atD = rows[k + 3] * size + (byD > 0 ? ifAbove : ifBelow);
      for (let i = 0; i < size; i++) {
        sums[i] = sums[i] + byA * numbers[atA + i] + byB * numbers[atB + i] + byC * numbers[atC + i] + byD * numbers[atD + i];
      }
    }
    for (; k < count; k++) {
      const by = factors[k];
      const at = rows[k] * size + (by > 0 ? ifAbove : ifBelow);
      for (let i = 0; i < size; i++) sums[i] += by * numbers[at + i];
    }
  }
}

const sizeOf = (re: number, im: number): number => Math.sqrt(re * re + im * im);

function levelOf(parts: 1 | 2, rows: number, highest: Float64Array, lowest: Float64Array): Level {
  const count = highest.length / rows / parts;
  const members = Math.min(MEMBERS, count);
  const size = members * parts;
  const length = Math.ceil(count / MEMBERS) * rows * size;
  const isOfGroups = highest !== lowest;
  const numbers = new Float64Array(isOfGroups ? 2 * length : length);
  putInGroups(numbers.subarray(0, length), highest, rows, size);
  if (isOfGroups) putInGroups(numbers.subarray(length), lowest, rows, size);
  return {
    count, numbers, toLowest: isOfGroups ? length : 0,
    high: new Float64Array(size), low: new Float64Array(size), bounds: new Float64Array(members),
  };
}

/** From a matrix with one long row after the other to one group after the other. */
function putInGroups(groups: Float64Array, matrix: Float64Array, rows: number, size: number): void {
  const width = matrix.length / rows;
  for (let row = 0, i = 0; row < rows; row++) {
    for (let first = row * size; first < groups.length; first += rows * size) {
      for (let at = first, end = first + Math.min(size, (row + 1) * width - i); at < end; at++) groups[at] = matrix[i++];
    }
  }
}

/** The highest and the lowest number in each group, as two matrices with fewer places. */
function extremesOf(parts: 1 | 2, rows: number, highest: Float64Array, lowest: Float64Array): [Float64Array, Float64Array] {
  const width = highest.length / rows;
  const length = rows * parts * Math.ceil(width / parts / MEMBERS);
  const [high, low] = [new Float64Array(length), new Float64Array(length)];
  for (let row = 0, at = 0; row < rows; row++) {
    const end = (row + 1) * width;
    for (let first = row * width; first < end; first += MEMBERS * parts) {
      const last = Math.min(end, first + MEMBERS * parts);
      for (let part = 0; part < parts; part++, at++) {
        let most = -Infinity;
        let least = Infinity;
        for (let i = first + part; i < last; i += parts) {
          most = Math.max(most, highest[i]);
          least = Math.min(least, lowest[i]);
        }
        high[at] = most;
        low[at] = least;
      }
    }
  }
  return [high, low];
}
