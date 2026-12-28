export type Complex = readonly [real: number, imaginary: number];

export const add = (a: Complex, b: Complex): Complex => [a[0] + b[0], a[1] + b[1]];
export const subtract = (a: Complex, b: Complex): Complex => [a[0] - b[0], a[1] - b[1]];
export const times = (a: Complex, b: Complex): Complex => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
export const scale = (a: Complex, factor: number): Complex => [a[0] * factor, a[1] * factor];
export const inverse = ([real, imaginary]: Complex): Complex =>
  scale([real, -imaginary], 1 / (real * real + imaginary * imaginary));
