import { expect, test } from "vitest";
import { neutralPercentIn } from "../../src/files/cable-name.ts";

test.each([
  // Four equal wires, or five with one for protection. A screen as in "4x95/50" protects too.
  ["NAYY 4x150", 100], ["NAYY 4x50 SE", 100], ["NAYY 4x150SE 0.6/1kV", 100], ["NAYY-J 4x150 SE", 100], ["NFA2X 4x70", 100],
  ["NA2XY 4 x 95 mm²", 100], ["4*240 Al", 100], ["YJV 4X150+1X70", 100], ["NYY-J 5x16 RE", 100], ["2x4x150", 100],
  ["NYCWY 4x95 SM/50", 100], ["4x1x150", 100],
  // A neutral of its own size, which can also be a screen or a rope that carries the others.
  ["NKBA 3x95/50", 53], ["NKBA 3x95/50 0.6/1 kV", 53], ["NYCWY 3x95 SM/50", 53], ["3x95 mm² + 1x50 mm²", 53], ["NEKBA 3x120+70", 58],
  ["3x35/16", 46], ["NAYCWY 3x150 SE/150", 100], ["RZ 3x95/54.6 Al", 57], ["3x70+54,6", 78], ["3x150+2x70", 47],
  ["AMKA 3x35+50", 143], ["2x3x95/50", 53],
])("%s has a neutral with %d%% of a phase", (name, percent) => {
  expect(neutralPercentIn(name)).toBe(percent);
});

test.each([
  "15-AL1/3-ST1A 0.4", "94-AL1/15-ST1A 0.4", "UG1", "4c_70", "35_SAC_XSC", "Cable 4", "", "None", "1.4x150",
  // Nobody knows if there is a neutral.
  "NAYY 3x95", "NAYY 3x95 SE 0.6/1 kV", "3x185sm 0.6/1kV", "3x95/1 kV", "2x16", "1x150",
  // A thin screen is not meant to carry the current of a neutral.
  "NA2XS2Y 1x185 RM/25 12/20 kV", "NA2XSEY 3x95/16", "3x1x150 RM/25", "3x70/12",
  "4x", "3x0/50", "3x50/0",
])("\"%s\" says nothing about the neutral", (name) => {
  expect(neutralPercentIn(name)).toBeUndefined();
});
