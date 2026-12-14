/**
 * Three decimal places is about 111 m north-south (less east-west away from the equator):
 * close enough to show the neighborhood, too coarse to pick out a single house.
 */
export const PUBLIC_COORDINATE_DECIMALS = 3;

/** Nearby searches can't be narrower than this, so a shrinking circle can't pinpoint a Toone. */
export const MIN_SEARCH_RADIUS_KM = 1;

const factor = 10 ** PUBLIC_COORDINATE_DECIMALS;

/** A longitude or latitude rounded to the precision other people are allowed to see. */
export function coarseCoordinate(value: number): number {
  return Math.round(value * factor) / factor;
}

/**
 * A nearby-search radius snapped to whole kilometres, never below the minimum. With the centre also
 * snapped to the public grid, moving the circle edge can't locate a Toone more precisely than its pin.
 */
export function coarseRadiusKm(radiusKm: number): number {
  return Math.max(MIN_SEARCH_RADIUS_KM, Math.round(radiusKm));
}
