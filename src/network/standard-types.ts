// Written by tools/reference/standard_types.py from pandapower 3.5.6. The licence is in THIRD-PARTY-NOTICES.
// NAYY 4x120 SE, 490-AL1/64-ST1A 220.0, 679-AL1/86-ST1A 220.0, 490-AL1/64-ST1A 380.0, 679-AL1/86-ST1A 380.0
// are corrected. The script says why.

/** Standard cables and overhead lines. vnKv is the grid voltage that a type is made for. */
export const lineTypes = {
  "NAYY 4x50 SE": { kind: "cable", vnKv: 1, rOhmPerKm: 0.642, xOhmPerKm: 0.083, cNfPerKm: 210, maxIKa: 0.142, neutralPercent: 100 },
  "NAYY 4x120 SE": { kind: "cable", vnKv: 1, rOhmPerKm: 0.253, xOhmPerKm: 0.08, cNfPerKm: 264, maxIKa: 0.242, neutralPercent: 100 },
  "NAYY 4x150 SE": { kind: "cable", vnKv: 1, rOhmPerKm: 0.208, xOhmPerKm: 0.08, cNfPerKm: 261, maxIKa: 0.27, neutralPercent: 100 },
  "NA2XS2Y 1x95 RM/25 12/20 kV": { kind: "cable", vnKv: 20, rOhmPerKm: 0.313, xOhmPerKm: 0.132, cNfPerKm: 216, maxIKa: 0.252 },
  "NA2XS2Y 1x185 RM/25 12/20 kV": { kind: "cable", vnKv: 20, rOhmPerKm: 0.161, xOhmPerKm: 0.117, cNfPerKm: 273, maxIKa: 0.362 },
  "NA2XS2Y 1x240 RM/25 12/20 kV": { kind: "cable", vnKv: 20, rOhmPerKm: 0.122, xOhmPerKm: 0.112, cNfPerKm: 304, maxIKa: 0.421 },
  "NA2XS2Y 1x95 RM/25 6/10 kV": { kind: "cable", vnKv: 10, rOhmPerKm: 0.313, xOhmPerKm: 0.123, cNfPerKm: 315, maxIKa: 0.249 },
  "NA2XS2Y 1x185 RM/25 6/10 kV": { kind: "cable", vnKv: 10, rOhmPerKm: 0.161, xOhmPerKm: 0.11, cNfPerKm: 406, maxIKa: 0.358 },
  "NA2XS2Y 1x240 RM/25 6/10 kV": { kind: "cable", vnKv: 10, rOhmPerKm: 0.122, xOhmPerKm: 0.105, cNfPerKm: 456, maxIKa: 0.416 },
  "NA2XS2Y 1x150 RM/25 12/20 kV": { kind: "cable", vnKv: 20, rOhmPerKm: 0.206, xOhmPerKm: 0.116, cNfPerKm: 250, maxIKa: 0.319 },
  "NA2XS2Y 1x120 RM/25 12/20 kV": { kind: "cable", vnKv: 20, rOhmPerKm: 0.253, xOhmPerKm: 0.119, cNfPerKm: 230, maxIKa: 0.283 },
  "NA2XS2Y 1x70 RM/25 12/20 kV": { kind: "cable", vnKv: 20, rOhmPerKm: 0.443, xOhmPerKm: 0.132, cNfPerKm: 190, maxIKa: 0.22 },
  "NA2XS2Y 1x150 RM/25 6/10 kV": { kind: "cable", vnKv: 10, rOhmPerKm: 0.206, xOhmPerKm: 0.11, cNfPerKm: 360, maxIKa: 0.315 },
  "NA2XS2Y 1x120 RM/25 6/10 kV": { kind: "cable", vnKv: 10, rOhmPerKm: 0.253, xOhmPerKm: 0.113, cNfPerKm: 340, maxIKa: 0.28 },
  "NA2XS2Y 1x70 RM/25 6/10 kV": { kind: "cable", vnKv: 10, rOhmPerKm: 0.443, xOhmPerKm: 0.123, cNfPerKm: 280, maxIKa: 0.217 },
  "N2XS(FL)2Y 1x120 RM/35 64/110 kV": { kind: "cable", vnKv: 110, rOhmPerKm: 0.153, xOhmPerKm: 0.166, cNfPerKm: 112, maxIKa: 0.366 },
  "N2XS(FL)2Y 1x185 RM/35 64/110 kV": { kind: "cable", vnKv: 110, rOhmPerKm: 0.099, xOhmPerKm: 0.156, cNfPerKm: 125, maxIKa: 0.457 },
  "N2XS(FL)2Y 1x240 RM/35 64/110 kV": { kind: "cable", vnKv: 110, rOhmPerKm: 0.075, xOhmPerKm: 0.149, cNfPerKm: 135, maxIKa: 0.526 },
  "N2XS(FL)2Y 1x300 RM/35 64/110 kV": { kind: "cable", vnKv: 110, rOhmPerKm: 0.06, xOhmPerKm: 0.144, cNfPerKm: 144, maxIKa: 0.588 },
  "15-AL1/3-ST1A 0.4": { kind: "overhead", vnKv: 1, rOhmPerKm: 1.8769, xOhmPerKm: 0.35, cNfPerKm: 11, maxIKa: 0.105 },
  "24-AL1/4-ST1A 0.4": { kind: "overhead", vnKv: 1, rOhmPerKm: 1.2012, xOhmPerKm: 0.335, cNfPerKm: 11.25, maxIKa: 0.14 },
  "48-AL1/8-ST1A 0.4": { kind: "overhead", vnKv: 1, rOhmPerKm: 0.5939, xOhmPerKm: 0.3, cNfPerKm: 12.2, maxIKa: 0.21 },
  "94-AL1/15-ST1A 0.4": { kind: "overhead", vnKv: 1, rOhmPerKm: 0.306, xOhmPerKm: 0.29, cNfPerKm: 13.2, maxIKa: 0.35 },
  "34-AL1/6-ST1A 10.0": { kind: "overhead", vnKv: 10, rOhmPerKm: 0.8342, xOhmPerKm: 0.36, cNfPerKm: 9.7, maxIKa: 0.17 },
  "48-AL1/8-ST1A 10.0": { kind: "overhead", vnKv: 10, rOhmPerKm: 0.5939, xOhmPerKm: 0.35, cNfPerKm: 10.1, maxIKa: 0.21 },
  "70-AL1/11-ST1A 10.0": { kind: "overhead", vnKv: 10, rOhmPerKm: 0.4132, xOhmPerKm: 0.339, cNfPerKm: 10.4, maxIKa: 0.29 },
  "94-AL1/15-ST1A 10.0": { kind: "overhead", vnKv: 10, rOhmPerKm: 0.306, xOhmPerKm: 0.33, cNfPerKm: 10.75, maxIKa: 0.35 },
  "122-AL1/20-ST1A 10.0": { kind: "overhead", vnKv: 10, rOhmPerKm: 0.2376, xOhmPerKm: 0.323, cNfPerKm: 11.1, maxIKa: 0.41 },
  "149-AL1/24-ST1A 10.0": { kind: "overhead", vnKv: 10, rOhmPerKm: 0.194, xOhmPerKm: 0.315, cNfPerKm: 11.25, maxIKa: 0.47 },
  "34-AL1/6-ST1A 20.0": { kind: "overhead", vnKv: 20, rOhmPerKm: 0.8342, xOhmPerKm: 0.382, cNfPerKm: 9.15, maxIKa: 0.17 },
  "48-AL1/8-ST1A 20.0": { kind: "overhead", vnKv: 20, rOhmPerKm: 0.5939, xOhmPerKm: 0.372, cNfPerKm: 9.5, maxIKa: 0.21 },
  "70-AL1/11-ST1A 20.0": { kind: "overhead", vnKv: 20, rOhmPerKm: 0.4132, xOhmPerKm: 0.36, cNfPerKm: 9.7, maxIKa: 0.29 },
  "94-AL1/15-ST1A 20.0": { kind: "overhead", vnKv: 20, rOhmPerKm: 0.306, xOhmPerKm: 0.35, cNfPerKm: 10, maxIKa: 0.35 },
  "122-AL1/20-ST1A 20.0": { kind: "overhead", vnKv: 20, rOhmPerKm: 0.2376, xOhmPerKm: 0.344, cNfPerKm: 10.3, maxIKa: 0.41 },
  "149-AL1/24-ST1A 20.0": { kind: "overhead", vnKv: 20, rOhmPerKm: 0.194, xOhmPerKm: 0.337, cNfPerKm: 10.5, maxIKa: 0.47 },
  "184-AL1/30-ST1A 20.0": { kind: "overhead", vnKv: 20, rOhmPerKm: 0.1571, xOhmPerKm: 0.33, cNfPerKm: 10.75, maxIKa: 0.535 },
  "243-AL1/39-ST1A 20.0": { kind: "overhead", vnKv: 20, rOhmPerKm: 0.1188, xOhmPerKm: 0.32, cNfPerKm: 11, maxIKa: 0.645 },
  "48-AL1/8-ST1A 110.0": { kind: "overhead", vnKv: 110, rOhmPerKm: 0.5939, xOhmPerKm: 0.46, cNfPerKm: 8, maxIKa: 0.21 },
  "70-AL1/11-ST1A 110.0": { kind: "overhead", vnKv: 110, rOhmPerKm: 0.4132, xOhmPerKm: 0.45, cNfPerKm: 8.4, maxIKa: 0.29 },
  "94-AL1/15-ST1A 110.0": { kind: "overhead", vnKv: 110, rOhmPerKm: 0.306, xOhmPerKm: 0.44, cNfPerKm: 8.65, maxIKa: 0.35 },
  "122-AL1/20-ST1A 110.0": { kind: "overhead", vnKv: 110, rOhmPerKm: 0.2376, xOhmPerKm: 0.43, cNfPerKm: 8.5, maxIKa: 0.41 },
  "149-AL1/24-ST1A 110.0": { kind: "overhead", vnKv: 110, rOhmPerKm: 0.194, xOhmPerKm: 0.41, cNfPerKm: 8.75, maxIKa: 0.47 },
  "184-AL1/30-ST1A 110.0": { kind: "overhead", vnKv: 110, rOhmPerKm: 0.1571, xOhmPerKm: 0.4, cNfPerKm: 8.8, maxIKa: 0.535 },
  "243-AL1/39-ST1A 110.0": { kind: "overhead", vnKv: 110, rOhmPerKm: 0.1188, xOhmPerKm: 0.39, cNfPerKm: 9, maxIKa: 0.645 },
  "305-AL1/39-ST1A 110.0": { kind: "overhead", vnKv: 110, rOhmPerKm: 0.0949, xOhmPerKm: 0.38, cNfPerKm: 9.2, maxIKa: 0.74 },
  "490-AL1/64-ST1A 110.0": { kind: "overhead", vnKv: 110, rOhmPerKm: 0.059, xOhmPerKm: 0.37, cNfPerKm: 9.75, maxIKa: 0.96 },
  "679-AL1/86-ST1A 110.0": { kind: "overhead", vnKv: 110, rOhmPerKm: 0.042, xOhmPerKm: 0.36, cNfPerKm: 9.95, maxIKa: 1.15 },
  "490-AL1/64-ST1A 2-bundle 220.0": { kind: "overhead", vnKv: 220, rOhmPerKm: 0.0295, xOhmPerKm: 0.285, cNfPerKm: 12.6, maxIKa: 1.92 },
  "679-AL1/86-ST1A 2-bundle 220.0": { kind: "overhead", vnKv: 220, rOhmPerKm: 0.021, xOhmPerKm: 0.275, cNfPerKm: 13.1, maxIKa: 2.3 },
  "490-AL1/64-ST1A 4-bundle 380.0": { kind: "overhead", vnKv: 380, rOhmPerKm: 0.01475, xOhmPerKm: 0.253, cNfPerKm: 14, maxIKa: 3.84 },
  "679-AL1/86-ST1A 4-bundle 380.0": { kind: "overhead", vnKv: 380, rOhmPerKm: 0.0105, xOhmPerKm: 0.25, cNfPerKm: 14.6, maxIKa: 4.6 },
} as const;

/** pandapower's names for lines that mix the data of one conductor and of a bundle, and the name of the corrected line. */
export const renamedLineTypes = {
  "490-AL1/64-ST1A 220.0": "490-AL1/64-ST1A 2-bundle 220.0",
  "679-AL1/86-ST1A 220.0": "679-AL1/86-ST1A 2-bundle 220.0",
  "490-AL1/64-ST1A 380.0": "490-AL1/64-ST1A 4-bundle 380.0",
  "679-AL1/86-ST1A 380.0": "679-AL1/86-ST1A 4-bundle 380.0",
} as const;

/** Standard transformers. */
export const transformerTypes = {
  "160 MVA 380/110 kV": { snMva: 160, vnHvKv: 380, vnLvKv: 110, vkPercent: 12.2, vkrPercent: 0.25, pfeKw: 60, i0Percent: 0.06, shiftDegree: 0, tapSide: "hv", tapNeutral: 0, tapMin: -9, tapMax: 9, tapStepPercent: 1.5 },
  "100 MVA 220/110 kV": { snMva: 100, vnHvKv: 220, vnLvKv: 110, vkPercent: 12, vkrPercent: 0.26, pfeKw: 55, i0Percent: 0.06, shiftDegree: 0, tapSide: "hv", tapNeutral: 0, tapMin: -9, tapMax: 9, tapStepPercent: 1.5 },
  "63 MVA 110/20 kV": { snMva: 63, vnHvKv: 110, vnLvKv: 20, vkPercent: 18, vkrPercent: 0.32, pfeKw: 22, i0Percent: 0.04, shiftDegree: 150, tapSide: "hv", tapNeutral: 0, tapMin: -9, tapMax: 9, tapStepPercent: 1.5, vectorGroup: "YNd5" },
  "40 MVA 110/20 kV": { snMva: 40, vnHvKv: 110, vnLvKv: 20, vkPercent: 16.2, vkrPercent: 0.34, pfeKw: 18, i0Percent: 0.05, shiftDegree: 150, tapSide: "hv", tapNeutral: 0, tapMin: -9, tapMax: 9, tapStepPercent: 1.5, vectorGroup: "YNd5" },
  "25 MVA 110/20 kV": { snMva: 25, vnHvKv: 110, vnLvKv: 20, vkPercent: 12, vkrPercent: 0.41, pfeKw: 14, i0Percent: 0.07, shiftDegree: 150, tapSide: "hv", tapNeutral: 0, tapMin: -9, tapMax: 9, tapStepPercent: 1.5, vectorGroup: "YNd5" },
  "63 MVA 110/10 kV": { snMva: 63, vnHvKv: 110, vnLvKv: 10, vkPercent: 18, vkrPercent: 0.32, pfeKw: 22, i0Percent: 0.04, shiftDegree: 150, tapSide: "hv", tapNeutral: 0, tapMin: -9, tapMax: 9, tapStepPercent: 1.5, vectorGroup: "YNd5" },
  "40 MVA 110/10 kV": { snMva: 40, vnHvKv: 110, vnLvKv: 10, vkPercent: 16.2, vkrPercent: 0.34, pfeKw: 18, i0Percent: 0.05, shiftDegree: 150, tapSide: "hv", tapNeutral: 0, tapMin: -9, tapMax: 9, tapStepPercent: 1.5, vectorGroup: "YNd5" },
  "25 MVA 110/10 kV": { snMva: 25, vnHvKv: 110, vnLvKv: 10, vkPercent: 12, vkrPercent: 0.41, pfeKw: 14, i0Percent: 0.07, shiftDegree: 150, tapSide: "hv", tapNeutral: 0, tapMin: -9, tapMax: 9, tapStepPercent: 1.5, vectorGroup: "YNd5" },
  "0.25 MVA 20/0.4 kV": { snMva: 0.25, vnHvKv: 20, vnLvKv: 0.4, vkPercent: 6, vkrPercent: 1.44, pfeKw: 0.8, i0Percent: 0.32, shiftDegree: 150, tapSide: "hv", tapNeutral: 0, tapMin: -2, tapMax: 2, tapStepPercent: 2.5, vectorGroup: "Yzn5" },
  "0.4 MVA 20/0.4 kV": { snMva: 0.4, vnHvKv: 20, vnLvKv: 0.4, vkPercent: 6, vkrPercent: 1.425, pfeKw: 1.35, i0Percent: 0.3375, shiftDegree: 150, tapSide: "hv", tapNeutral: 0, tapMin: -2, tapMax: 2, tapStepPercent: 2.5, vectorGroup: "Dyn5" },
  "0.63 MVA 20/0.4 kV": { snMva: 0.63, vnHvKv: 20, vnLvKv: 0.4, vkPercent: 6, vkrPercent: 1.206, pfeKw: 1.65, i0Percent: 0.2619, shiftDegree: 150, tapSide: "hv", tapNeutral: 0, tapMin: -2, tapMax: 2, tapStepPercent: 2.5, vectorGroup: "Dyn5" },
  "0.25 MVA 10/0.4 kV": { snMva: 0.25, vnHvKv: 10, vnLvKv: 0.4, vkPercent: 4, vkrPercent: 1.2, pfeKw: 0.6, i0Percent: 0.24, shiftDegree: 150, tapSide: "hv", tapNeutral: 0, tapMin: -2, tapMax: 2, tapStepPercent: 2.5, vectorGroup: "Dyn5" },
  "0.4 MVA 10/0.4 kV": { snMva: 0.4, vnHvKv: 10, vnLvKv: 0.4, vkPercent: 4, vkrPercent: 1.325, pfeKw: 0.95, i0Percent: 0.2375, shiftDegree: 150, tapSide: "hv", tapNeutral: 0, tapMin: -2, tapMax: 2, tapStepPercent: 2.5, vectorGroup: "Dyn5" },
  "0.63 MVA 10/0.4 kV": { snMva: 0.63, vnHvKv: 10, vnLvKv: 0.4, vkPercent: 4, vkrPercent: 1.0794, pfeKw: 1.18, i0Percent: 0.1873, shiftDegree: 150, tapSide: "hv", tapNeutral: 0, tapMin: -2, tapMax: 2, tapStepPercent: 2.5, vectorGroup: "Dyn5" },
} as const;

/** Standard transformers with three windings. */
export const threeWindingTransformerTypes = {
  "63/25/38 MVA 110/20/10 kV": { snHvMva: 63, snMvMva: 25, snLvMva: 38, vnHvKv: 110, vnMvKv: 20, vnLvKv: 10, vkHvPercent: 10.4, vkMvPercent: 10.4, vkLvPercent: 10.4, vkrHvPercent: 0.28, vkrMvPercent: 0.32, vkrLvPercent: 0.35, pfeKw: 35, i0Percent: 0.89, shiftMvDegree: 0, shiftLvDegree: 0, tapSide: "hv", tapNeutral: 0, tapMin: -10, tapMax: 10, tapStepPercent: 1.2 },
  "63/25/38 MVA 110/10/10 kV": { snHvMva: 63, snMvMva: 25, snLvMva: 38, vnHvKv: 110, vnMvKv: 10, vnLvKv: 10, vkHvPercent: 10.4, vkMvPercent: 10.4, vkLvPercent: 10.4, vkrHvPercent: 0.28, vkrMvPercent: 0.32, vkrLvPercent: 0.35, pfeKw: 35, i0Percent: 0.89, shiftMvDegree: 0, shiftLvDegree: 0, tapSide: "hv", tapNeutral: 0, tapMin: -10, tapMax: 10, tapStepPercent: 1.2 },
} as const;

export type LineTypeName = keyof typeof lineTypes;
export type TransformerTypeName = keyof typeof transformerTypes;
export type ThreeWindingTransformerTypeName = keyof typeof threeWindingTransformerTypes;
