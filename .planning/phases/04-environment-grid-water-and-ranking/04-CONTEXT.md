# Phase 4: Environment, Grid/Water and Ranking - Context

**Gathered:** 2026-11-20
**Status:** Ready for planning

<domain>
## Phase Boundary

David gets a readable picture of conditions where he is: current weather and a rain countdown with a radar overlay (ENV-01, ENV-02), air quality (ENV-03), fire danger (ENV-05), pollen / thunderstorm asthma risk (ENV-06), the Victorian grid mix, spot price and solar share (CTX-04) and Melbourne Water storage (CTX-05). The most urgent items rise to a ranked "next" strip (HUD-06), slow-changing conditions show as colour-banded chips that escalate only on thresholds (HUD-07), and layers can be toggled with the choice persisting (HUD-08).

Not in this phase: emergency incidents and the pre-empting banner (Phase 5), planes, satellites and ships (Phase 5), weather forecasts beyond the next few hours, notifications pushed to the phone, historical charts.

</domain>

<decisions>
## Implementation Decisions

### Rain and weather (ENV-01, ENV-02)
- **D-01:** Rain countdown uses the **Open-Meteo 15-minute forecast** (keyless). Wording is honest about precision: `rain in ~30 min`, `rain ends in ~45 min`. No radar nowcasting.
- **D-02:** Radar is a **map overlay of the latest BOM radar frame** (refreshed every 5-6 min), fetched by the server and drawn faintly on the map. **No animation loop.**
- **D-03:** Rain shows **only when it matters**: a rain countdown appears when rain is expected within the next 2-3 hours or it is raining now. Dry days show only current weather, no "no rain" line.
- **D-04:** Current weather is a **small readout**: temperature + condition + feels-like (e.g. `18° cloudy · feels 16°`). Wind appears only when strong. No full weather panel.

### Condition chips (HUD-07, ENV-03, ENV-05, ENV-06)
- **D-05:** Chips sit in **one thin row under the title bar**, scrolling sideways if they overflow.
- **D-06:** **Only non-normal chips are shown.** A chip appears when its condition is above its normal band (e.g. air not good, fire danger High or worse, thunderstorm asthma warning, UV high). Calm days show no chips. Tapping the row opens the full list of all conditions with their current bands.
- **D-07:** **Red only for the top official bands:** air quality very poor or worse, fire danger Extreme or Catastrophic, a thunderstorm asthma warning, UV extreme. Every lower band is blue/white with its band label. Blood red stays scarce.
- **D-08:** **Grid and water are never chips and never red.** Grid mix, rooftop solar share and water storage are plain info rows in the drawer; the spot-price interval is a drawer row with a countdown to the next interval.

### The "next" strip (HUD-06)
- **D-09:** The strip is the **top 3-4 rows of the existing drawer** (visible when the drawer is peeked). No new floating element; the rest of the drawer is the full list.
- **D-10:** Ranking is **"soonest that needs action"**: things David must act on soon win (leave-now service, rain starting, a red chip, UV protection ending). Pure info (golden hour, water storage, grid mix) only fills empty slots.
- **D-11:** **Transit takes at most 2 strip slots.** More transit rows stay further down the drawer.
- **D-12:** **Red items always go to slot 1** (leave now, extreme fire danger, thunderstorm asthma warning, stopped service on David's route). Phase 3's single-red-row rule (as built) still applies.

### Layer toggles (HUD-08)
- **D-13:** Toggles are **per family**, about six switches: Cameras, Transit, Vehicles, Radar, Conditions (chips), Sky (sun/UV).
- **D-14:** Switches live in a **bottom sheet opened from a small layers button**, same style as the location sheet.
- **D-15:** Off means **hidden on the phone only**: removed from map, drawer and strip, but the server keeps fetching so turning it back on is instant. The choice is **saved on the phone and survives relaunch**.
- **D-16:** **Red always shows.** A red item still appears in the strip even when its family is switched off.

### Data sources and keys
- **D-17:** David has **neither the EPA Victoria key nor the OpenElectricity key yet.** Build both against recorded or schema-derived fixtures with **keyless fallbacks live now**: Open-Meteo air quality for air, AEMO's public NEM summary (or OpenNEM web data) for grid price and mix. Design so the real EPA and OpenElectricity sources switch on when the keys arrive (same pattern as PTV-first, GTFS-R later). Keys go only in `/etc/shinigami/.env`, added by David himself.
- **D-18:** **Pollen = official thunderstorm asthma warnings only**, from the public VicEmergency feed. No daily pollen count, no scraping.

### Decided after research (2026-11-20)
- **D-19:** Thunderstorm asthma: today's district forecast of **Severe = red chip**; Moderate shows only in the full conditions list; Minor shows nothing. An issued asthma warning incident (if detected) is also red.
- **D-20:** Air quality chip appears **from Poor** (EPA bands); Fair is list-only; red from Very Poor. Air is modelled (Open-Meteo CAMS) until the EPA key arrives, and says so.
- **D-21:** The **Conditions** toggle family covers chips, weather, rain rows, grid and water. Radar keeps its own switch.
- **D-22:** Grid **price and its interval countdown always come from AEMO nemweb** (keyless, official; NEM time is fixed UTC+10). **Fuel mix from OpenElectricity keyless** while it answers, falling back to nemweb's partial mix (demand, wind, solar, rooftop). AEMO's ELEC_NEM_SUMMARY is not used (Cloudflare 403).
- **D-23:** Melbourne Water (CTX-05): the first water task probes `api.melbournewater.com.au/water-storage` from the CT. If it is unusable, water storage is a fail-soft drawer row that links out, and the phase does not block on it.
- **D-24:** Cell-centre precision for weather, air and fire district at saved places is acceptable (same as sun/UV); Home follows the existing rules. Only the slot-1 strip row gets red row styling; the chip row shows every red chip. Grid price rows must never trigger the generic under-15-min red countdown or take corner readouts.

### Carried forward (still binding)
- Everything shown has a name and a countdown; countdown format (zero-padded), expiry pulse and stale dimming as in Phase 1.
- Blood red is scarce; the world is desaturated blue and white.
- The phone never calls a third party; BOM, Open-Meteo, AEMO and VicEmergency calls go through the server (HUD-10). Radar images are served from David's server.
- No upstream call in the `/api/profile` request path; cached data on screen in under 1 s (PLAT-04). Global feeds (radar, grid, water, fire danger, VicEmergency) are polled on a schedule, not per request.
- Saved-place coordinates never reach the phone; non-exact providers get the snapped cell centre for pins. Home never gets location-revealing layers.
- CSP `style-src 'self'`, no innerHTML, no CDN assets.

### Claude's Discretion
- Exact band thresholds and labels per condition (follow the official EPA / CFA / ARPANSA bands).
- Which fire district applies for a location; wording of water storage and grid rows.
- Radar overlay opacity, colour treatment within the blue/white palette, and stale-frame handling.
- Ranking formula details within D-10..D-12, and tie-breaks.
- Layers button icon and placement (must not collide with recenter, readouts or edge pointers).
- Polling cadence and caching per source within the rate limits in CLAUDE.md.
- How weather and conditions behave for saved places (cell-centre values are acceptable; Home follows existing rules).

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Project rules and stack
- `CLAUDE.md` — constraints, stack, Data Source Verification table (BOM, BOM radar, Open-Meteo, EPA Victoria, CFA fire danger, VicEmergency, OpenElectricity / AEMO, Melbourne Water, pollen rows)
- `.planning/PROJECT.md`, `.planning/REQUIREMENTS.md` (ENV-01..03, ENV-05, ENV-06, CTX-04, CTX-05, HUD-06..08), `.planning/ROADMAP.md`

### Research
- `.planning/research/STACK.md`, `.planning/research/PITFALLS.md`, `.planning/research/ARCHITECTURE.md`

### Prior phase decisions
- `.planning/phases/01-foundation-and-flat-hud-slice/01-CONTEXT.md` — countdown format, colours, drawer
- `.planning/phases/02-3d-map-hero-and-surveillance/02-CONTEXT.md` and `02-UI-SPEC.md` — tags, label budget, readouts, sheets
- `.planning/phases/03-transit/03-CONTEXT.md`, `03-UI-SPEC.md`, `03-REVIEW-FIX.md` — drawer transit rows, red-row rule, sheets, Home fail-closed client backstop

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- `server/shinigami/providers/base.py` provider tiers; `uv_window.py` already calls Open-Meteo; `arpansa.py` is a polled global-feed pattern; `transit.py` shows a key-optional provider with a "no key" state.
- `web/src/ui/next-list.ts`, `drawer.ts`, `web/src/model.ts` (`selectVisible`, `cornerRows`, transit row caps) — the strip ranking lands here.
- `web/src/ui/location-sheet.ts`, `disruption-sheet.ts` — bottom-sheet pattern for the layers sheet.
- `web/src/ui/readouts.ts` — corner readout pattern.
- `web/src/app.ts` `stripExactLayers` — toggles must not weaken the Home backstop.

### Integration Points
- New providers registered in `main.py`; `/api/health` and `deploy/verify.sh` gain a check per new layer (use the `gq` helper in verify.sh, never `| grep -q`).
- Radar image served by the backend (same origin) and drawn as a MapLibre image source.
- Toggle state persisted on the phone, following the existing storage pattern.

</code_context>

<specifics>
## Specific Ideas

- Weather readout: `18° cloudy · feels 16°`.
- Rain rows: `rain in ~30 min`, `rain ends in ~45 min`.
- Chip row example: `AIR poor · FIRE high`.

</specifics>

<deferred>
## Deferred Ideas

- Animated radar loop.
- Daily pollen count (Melbourne Pollen scraping or model estimates).
- Real EPA and OpenElectricity sources switch on when keys arrive (designed for in D-17).

### Reviewed Todos (not folded)
- Voice memo capture: a new capability unrelated to this phase; stays in the backlog.

</deferred>

---

*Phase: 4-Environment, Grid/Water and Ranking*
*Context gathered: 2026-11-20*
