/**
 * Branches between nodes. One that is not connected has -1 at both ends. One that is open at one end has the node of its
 * other end twice.
 */
export interface Branches {
  readonly count: number;
  readonly from: Int32Array;
  readonly to: Int32Array;
  /** Eight per-unit numbers per branch: g and b of yff, yft, ytf and ytt. */
  readonly y: Float64Array;
}

/** Complex matrix stored by rows. The entries of row i run from start[i] to start[i + 1]. */
export interface AdmittanceMatrix {
  readonly size: number;
  readonly start: Int32Array;
  readonly column: Int32Array;
  readonly g: Float64Array;
  readonly b: Float64Array;
}

/** Opens a branch at one end. What it still draws at its other end is all that remains, so it acts like a shunt there. */
export function openEnd(y: Float64Array, offset: number, end: "from" | "to"): void {
  // No current flows at the open end, which sets the voltage there. That leaves y = yff - yft * ytf / ytt for the other.
  const other = offset + (end === "to" ? 0 : 6);
  const [g, b] = end === "to" ? [y[offset + 6], y[offset + 7]] : [y[offset], y[offset + 1]];
  const [ftG, ftB, tfG, tfB] = y.subarray(offset + 2, offset + 6);
  const real = ftG * tfG - ftB * tfB;
  const imaginary = ftG * tfB + ftB * tfG;
  const square = g * g + b * b;
  const left = [y[other] - (real * g + imaginary * b) / square, y[other + 1] - (imaginary * g - real * b) / square];
  y.fill(0, offset, offset + 8);
  y.set(left, other);
}

/** The nodes at both ends of each branch, where an open end gets the node of the other one. */
export function withoutOpenEnds({ from, to }: Pick<Branches, "from" | "to">): Pick<Branches, "from" | "to"> {
  const orOther = (ends: Int32Array, others: Int32Array): Int32Array => ends.map((node, k) => (node < 0 ? others[k] : node));
  return { from: orOther(from, to), to: orOther(to, from) };
}

/** Adds up all branches and shunts. Each row is sorted by column and always holds its diagonal entry. */
export function buildAdmittance(
  size: number,
  branches: Branches,
  shuntG: Float64Array,
  shuntB: Float64Array,
): AdmittanceMatrix {
  const { count, from, to, y } = branches;

  // Reserve room for one diagonal entry per row plus one entry per branch end.
  const reserved = new Int32Array(size + 1);
  for (let k = 0; k < count; k++) {
    if (from[k] < 0 || from[k] === to[k]) continue;
    reserved[from[k] + 1]++;
    reserved[to[k] + 1]++;
  }
  for (let i = 0; i < size; i++) reserved[i + 1] += reserved[i] + 1;

  const column = new Int32Array(reserved[size]);
  const g = new Float64Array(reserved[size]);
  const b = new Float64Array(reserved[size]);
  const next = reserved.slice(0, size);
  const put = (row: number, col: number, real: number, imaginary: number): void => {
    const at = next[row]++;
    column[at] = col;
    g[at] = real;
    b[at] = imaginary;
  };
  for (let i = 0; i < size; i++) put(i, i, shuntG[i], shuntB[i]);
  for (let k = 0; k < count; k++) {
    const f = from[k];
    const t = to[k];
    if (f < 0) continue;
    const o = 8 * k;
    g[reserved[f]] += y[o];
    b[reserved[f]] += y[o + 1];
    g[reserved[t]] += y[o + 6];
    b[reserved[t]] += y[o + 7];
    if (f === t) {
      g[reserved[f]] += y[o + 2] + y[o + 4];
      b[reserved[f]] += y[o + 3] + y[o + 5];
    } else {
      put(f, t, y[o + 2], y[o + 3]);
      put(t, f, y[o + 4], y[o + 5]);
    }
  }

  // Sort each row by column, then merge parallel branches.
  const start = new Int32Array(size + 1);
  let used = 0;
  for (let i = 0; i < size; i++) {
    const begin = reserved[i];
    const end = next[i];
    for (let a = begin + 1; a < end; a++) {
      const col = column[a];
      const real = g[a];
      const imaginary = b[a];
      let at = a - 1;
      for (; at >= begin && column[at] > col; at--) {
        column[at + 1] = column[at];
        g[at + 1] = g[at];
        b[at + 1] = b[at];
      }
      column[at + 1] = col;
      g[at + 1] = real;
      b[at + 1] = imaginary;
    }
    for (let a = begin; a < end; a++) {
      if (a > begin && column[a] === column[used - 1]) {
        g[used - 1] += g[a];
        b[used - 1] += b[a];
      } else {
        column[used] = column[a];
        g[used] = g[a];
        b[used] = b[a];
        used++;
      }
    }
    start[i + 1] = used;
  }
  return { size, start, column: column.slice(0, used), g: g.slice(0, used), b: b.slice(0, used) };
}

/** Gives one branch other values, in the branches and in the matrix. */
export function changeBranch(
  { start, column, g, b }: AdmittanceMatrix, { from, to, y }: Branches, branch: number, values: Float64Array,
): void {
  const ends = [[from[branch], from[branch]], [from[branch], to[branch]], [to[branch], from[branch]], [to[branch], to[branch]]];
  ends.forEach(([row, wanted], part) => {
    let at = start[row];
    while (column[at] !== wanted) at++;
    g[at] += values[2 * part] - y[8 * branch + 2 * part];
    b[at] += values[2 * part + 1] - y[8 * branch + 2 * part + 1];
  });
  y.set(values, 8 * branch);
}
