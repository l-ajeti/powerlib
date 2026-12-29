import type { Line, ThreeWindingTransformer, Transformer } from "./equipment.ts";

/**
 * Whether the limit of a line or transformer is a real one. pandapower writes 99,999 kA where none is known, and grids
 * converted from MATPOWER write exactly 9,900 MVA, or 99.999 or 9,999 for transformers.
 */
export function hasLimit(item: Line, kv: number): boolean;
export function hasLimit(item: Transformer | ThreeWindingTransformer): boolean;
export function hasLimit(item: Line | Transformer | ThreeWindingTransformer, kv = 0): boolean {
  if ("snMva" in item) return !isPlaceholder(item.snMva);
  if ("snHvMva" in item) return ![item.snHvMva, item.snMvMva, item.snLvMva].some(isPlaceholder);
  return item.maxIKa !== undefined && item.maxIKa < 90_000 && !isPlaceholder(Math.sqrt(3) * kv * item.maxIKa);
}
const isPlaceholder = (mva: number): boolean => mva === 99.999 || mva === 9999 || Math.abs(mva / 9900 - 1) < 0.001;
