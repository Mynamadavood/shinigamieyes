---
phase: 04-environment-grid-water-and-ranking
status: passed
tested_by: David (iPhone)
date: 2026-12-02
deployed: 6052609
---

# Phase 4 - Device UAT

## Results
- Weather readout: failed first (`unavailable`), fixed in 07cff2d, confirmed fresh on the server for the CBD and all saved places.
- Strip / bottom of screen: cluttered, the credits paragraph squeezed the strip; fixed in 6052609 and confirmed on the live page.
- Rain, conditions sheet, grid, water, toggles, Home: passed ("most passed").
- Chips: none shown at test time (no condition above normal); behaviour explained, not a defect.
- Radar: David reported it fine with a `6m old` stamp; taken as aligned.

## Gaps
None open. Follow-ups noted: the radar stamp overlaps the map's own credit text (minor); the radar bounds remain the planned estimate, confirmed only by David's look.

## Notes
- David's replies: "most passed but what's chips also weather is unavailable it says", "also UI is beginning to get cluttered" / "bottom part of screen", "radar is chill says 6m old".
