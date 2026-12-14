import { describe, expect, it } from "vitest";

import { MIN_SEARCH_RADIUS_KM, coarseCoordinate, coarseRadiusKm } from "../../../src/lib/location.js";

describe("coarseCoordinate", () => {
  it("[LOC-01] should round to 3 decimal places (about 100 m), north/south and east/west alike", () => {
    expect(coarseCoordinate(40.712776)).toBe(40.713);
    expect(coarseCoordinate(-74.005974)).toBe(-74.006);
    expect(coarseCoordinate(180)).toBe(180);
    expect(coarseCoordinate(-90)).toBe(-90);
  });
});

describe("coarseRadiusKm", () => {
  it("[LOC-02] should snap to whole kilometres and never go below the minimum", () => {
    expect(coarseRadiusKm(100)).toBe(100);
    expect(coarseRadiusKm(2.4)).toBe(2);
    expect(coarseRadiusKm(0.05)).toBe(MIN_SEARCH_RADIUS_KM);
    expect(coarseRadiusKm(0.000001)).toBe(MIN_SEARCH_RADIUS_KM);
  });
});
