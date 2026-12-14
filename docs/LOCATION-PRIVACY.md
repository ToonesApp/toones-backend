# Location Privacy

CS450 Capstone, Fall 2026. Issue: [#42](https://github.com/ToonesApp/toones-backend/issues/42). Last updated: Dec 13, 2026.

## Why

Every Toone is pinned where it was recorded, and the recorder uses the phone's GPS. Before this change the API sent that exact GPS point, usually accurate to a few metres, to every signed-in user. Someone who records a Toone at home was publishing their home address to everyone on the app.

A pin only needs to show the neighborhood a sound came from, not the exact door.

## What We Do

| Who is looking | What they get |
|---|---|
| The person who uploaded the Toone | The exact spot, so their own pins land where they recorded them |
| Everyone else | The spot rounded to 3 decimal places: about 111 m north-south, less east-west away from the equator |

- **Exact coordinates are still stored.** The uploader keeps their real location, and the rounding can be made coarser later without losing data.
- **Rounding happens in one place**, `src/lib/location.ts`, and is applied in `publicSound` in `src/routes/sounds.ts`, the only function that returns Toone coordinates. Profiles and notifications don't include coordinates.
- **Nearby search can't be used to get around the rounding.** Without a limit, someone could search a 1-metre circle, move it around, and see when a Toone appears, finding its exact spot. So the search centre is rounded to the same 3 decimals, and the radius is rounded to whole kilometres with a minimum of 1 km. The app searches 100 km, so it behaves as before.

## Example

| | Longitude | Latitude |
|---|---|---|
| Recorded (stored, and shown to the uploader) | -74.005974 | 40.712776 |
| Shown to everyone else | -74.006 | 40.713 |

## Limits

- **About 100 m is a city block.** In a quiet area that can still narrow things to a few houses. Coarser rounding (2 decimals, about 1 km), as #42 suggests, is a one-line change: `PUBLIC_COORDINATE_DECIMALS` in `src/lib/location.ts`.
- **The place name is not rounded.** It is whatever the uploader's app labelled the spot (`placeName`).
- **Visibility controls** (public or friends-only Toones) are a separate feature, [#14](https://github.com/ToonesApp/toones-backend/issues/14).

## Tests

LOC-01 to LOC-05 in [`TESTING.md`](TESTING.md). Before this change, LOC-03 and LOC-05 fail.
