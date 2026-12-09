---
phase: 05-hazards-sky-and-bay
plan: 10
subsystem: web-map
tags: [maplibre, tags, planes, ships, cards]
requires: [05-05, 05-06, 05-08, 05-09]
provides: ["plane and ship tags (glide, ageing, caps)", "planeCardContent / shipCardContent / shipTypeWord / shipTagWord", "MapHandle.fitLayer", "TagLayer.renderedPoints"]
affects: [05-12]
key-files:
  modified:
    - web/src/map/sky-card.ts
    - web/src/map/sky-card.test.ts
    - web/src/map/tags.ts
    - web/src/map/tags.test.ts
    - web/src/map/map.ts
    - web/src/map/map.test.ts
    - web/src/map/types.ts
    - web/public/icons.svg
    - web/src/styles/tags.css
    - web/src/styles/tokens.css
    - web/src/app.test.ts
decisions:
  - "Vehicle glide/age path generalised to a per-layer MOVE table {max, jumpM, fadeS, removeS, tsKey}; transit constants unchanged"
  - "Plane and ship cards read their source from the summary item (planes `detail.source`, ships `detail.source_name`) captured in TagLayer.update"
  - "adsb.fi card caveat is `Source: adsb.fi` (no ODbL); adsb.lol stays `Source: adsb.lol (ODbL)`"
metrics:
  completed: 2026-12-10
---

# Phase 5 Plan 10: Planes and ships on the map Summary

Blue plane and ship tags (heli glyph, track rotation via `--rot`, glide, fade/remove by their own timestamps, cap 8 each) with safe cards, plus `fitLayer` to frame them with David.

## Commits
- 2d68ab3: plane and ship card content
- af77584: tags, glide/ageing/caps, sprites, CSS, `--tag-sky`
- 1db5249: `fitLayer`, planes/ships added to `TAG_LAYERS`, `renderedPoints`, app.test mocks

## Behaviour
- Plane tag `QFA401 · 3,200 m` (id: callsign, reg, type, `Aircraft`); `--rot` set with `style.setProperty` on the glyph svg, never for heli. Order before cap: heli, lowest altitude, nearest, id. Jump 20 km, fade 90 s, remove 120 s from `pos_ts`.
- Ship tag: name or type word, never the id; 8 nearest; jump 2 km, fade 10 min, remove 30 min from `seen_ts`.
- Cards use closed field lists (no owner, hex, MMSI, IMO, call sign, destination). Heading words from `DIR_WORDS`.
- Handoffs honoured: adsb.fi card caveat has no ODbL; ships show vessels only when the server sends them (state `ok`), the `bay:ships` summary is never a tag.
- `fitLayer(layerId)`: fitBounds over rendered tags plus David with drawer padding, `duration` 0 under reduced motion; if `cameraForBounds` zoom is under 11 it eases to zoom 11 on the centre instead; false and no move when nothing is rendered; turns follow off.

## Deviations from Plan
- [Rule 3 - Blocking] `web/src/app.test.ts`: four `createMap` mocks gained `fitLayer: vi.fn(() => false)` because `MapHandle.fitLayer` is now required (tsc failed otherwise). File not in `files_modified`.
- [Rule 3 - Blocking] `TAG_LAYERS` in map.ts gained `planes` and `ships`; without it the tags never received those items.
- `map.test.ts` FakeMap gained `cameraForBounds`.
- The drawer attribution footer (`Aircraft: adsb.fi`, no "(ODbL)") belongs to 05-12; only the card caveat is done here.

## Verification
- `npx vitest run src/map/sky-card.test.ts`: 11 passed.
- `npx vitest run src/map/tags.test.ts src/map/sky-card.test.ts`: 77 passed.
- `npx vitest run src/map/map.test.ts`: 62 passed.
- Full `npx vitest run`: 46 files, 630 tests passed.
- `npm --prefix web run build`: succeeded (tsc clean).
- grep ownOp|mmsi|ImoNumber|CallSign in sky-card.ts: none; `setAttribute("style"` in tags.ts: none; 3 plane/heli/ship symbols in icons.svg; `--tag-sky` in tokens.css and tags.css.

## Known Stubs
None.

## Self-Check: PASSED
