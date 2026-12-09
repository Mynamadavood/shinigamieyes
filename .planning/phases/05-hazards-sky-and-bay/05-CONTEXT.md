# Phase 5: Hazards, Sky and Bay - Context

**Gathered:** 2026-12-06
**Status:** Ready for planning

<domain>
## Phase Boundary

David is warned of nearby emergencies and can see what is overhead and in the bay: VicEmergency incidents near him with distance and direction (HAZ-01), a pre-empting banner for a nearby warning (HAZ-02), an honest "feed down / feed age" state that never claims "all clear" (HAZ-03), planes overhead with callsign, altitude and type (SKY-01), countdowns to visible ISS and bright satellite passes (SKY-02), and ships in Port Phillip with name, type and last seen (SKY-03).

Not in this phase: radio scanning or audio (later), push notifications to the phone, flight history or tracking of a specific aircraft over time, ship routes/history, evacuation routing.

</domain>

<decisions>
## Implementation Decisions

### Hazards (HAZ-01..03)
- **D-01:** Show VicEmergency incidents and warnings (fires, floods, storms, other) **within about 20 km**, each with distance and compass direction. **Planned burns** show but are **never red**.
- **D-02:** The **red hazard banner** pre-empts everything when a **Watch and Act or Emergency Warning** covers David's location or is within about 10 km. **Advice** level stays a normal row. The banner is **dismissable**, but **comes back if the warning level rises**.
- **D-03:** Feed down or old: a **dim drawer row** (`Hazards feed · 12 min old` / `unavailable`) plus a **small corner note**. **Never "all clear"** and never an empty-means-safe state. Red only if the last known data had a nearby warning. No extra banner for a stale feed.

### Sky and bay (SKY-01..03)
- **D-04:** Planes: aircraft **within about 15 km** as **small blue tags** (callsign + altitude); tap for type and route if known. **Capped** so they never crowd the map; **helicopters and low fliers first**. Planes are vehicles, not people: show callsign/registration/type only, no owner or passenger data.
- **D-05:** Satellites: **only passes visible to the eye** (dark sky, satellite sunlit, high enough), for the **ISS plus the few brightest** (e.g. Tiangong, Hubble). Countdown to the next pass with the direction to look.
- **D-06:** Ships need an **aisstream.io key, which David does not have yet**. Build ships against recorded/schema-derived fixtures now; the layer switches on when David adds `AISSTREAM_API_KEY` to `/etc/shinigami/.env` himself. The app runs with a "no key" state meanwhile. The key stays server-side only (aisstream forbids browser connections).

### Places and toggles
- **D-07:** **Saved places (not Home): hazards yes; planes, satellites and ships no** (those are "above me now", live location only). Home follows the existing rules (no location-revealing layers; cell-centre values only).
- **D-08:** Toggles: a **Hazards** family switch (red warnings and the banner still always show) and one new **"Sky & bay"** switch for planes, satellites and ships.

### Decided after research (2026-12-09)
- **D-09:** aisstream.io announces shutdown on 2026-12-31 and no free live Australian AIS feed exists. **Build the ship layer ready but mark SKY-03 partial:** a source-agnostic ship store and parser, map tags, fixtures, and an honest `ship feed offline` / `no key` state. A later source (e.g. a self-hosted RTL-SDR AIS receiver) plugs in without UI work. aisstream may be wired as one optional source while it lives; it is never the only path.
- **D-10:** David approved the `sgp4` package (MIT, no dependencies) for satellite passes. CelesTrak elements are fetched at most every 6 h and persisted, so restarts never re-download (CelesTrak returns 403 on repeats). `websockets` (already installed) becomes an explicit dependency.
- **D-11:** No Watch and Act / Emergency Warning was live during research: build against synthetic fixtures; an unknown warning level shows as a visible, non-red row (never hidden). David saves a real sample when one appears.
- **D-12:** Planes: adsb.lol now limits 500 requests/day. Poll every 60 s **only while a phone is viewing**, cap at 450/day, query the **cell centre** (never raw GPS), automatic fallback to adsb.fi. Never show owner/operator or year fields.
- **D-13:** Saved places get hazards but not planes/satellites/ships: add a `live_only` provider gate (separate from `exact_location_only`, which would wrongly allow planes at camera-enabled saved places). Toggle families are `hazards` and a new `skybay` (the existing `sky` family stays Sun/UV).

### Carried forward (still binding)
- Everything shown has a name and a countdown; zero-padded countdowns, expiry pulse, stale dimming (Phase 1).
- Blood red is scarce: hazards at warning level and the banner only; planes, satellites and ships are blue.
- The ranked strip (Phase 4): red items take slot 1; the hazard banner sits above everything.
- The phone never calls a third party; all feeds go through the server (HUD-10). No upstream call in `/api/profile` (PLAT-04); global feeds are polled.
- Saved-place coordinates never reach the phone; non-exact providers get the cell centre. Nothing identifies or tracks people.
- CSP `style-src 'self'`, no innerHTML, no CDN assets. `deploy/verify.sh` checks use the `gq` helper.

### Claude's Discretion
- Plane source (adsb.lol primary per CLAUDE.md, OpenSky fallback), polling cadence and cache within rate limits; tag cap and ordering details.
- Satellite element source (CelesTrak, fetched at most every few hours) and the pass calculation library (needs David's approval if a new package such as skyfield/sgp4 is required).
- Hazard distance/direction for saved places measured from the cell centre; how polygon warnings are tested for "covers or within 10 km".
- Banner copy, dismiss behaviour storage, and the corner note wording.
- Ship display (tags vs rows) within the Sky & bay family, and "last seen" ageing.

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

- `CLAUDE.md` — constraints and the Data Source Verification table (VicEmergency, adsb.lol, OpenSky, CelesTrak, aisstream.io rows)
- `.planning/PROJECT.md`, `.planning/REQUIREMENTS.md` (HAZ-01..03, SKY-01..03), `.planning/ROADMAP.md`
- `.planning/research/STACK.md`, `.planning/research/PITFALLS.md`, `.planning/research/ARCHITECTURE.md`
- `.planning/phases/04-environment-grid-water-and-ranking/04-CONTEXT.md`, `04-UI-SPEC.md`, `04-REVIEW-FIX.md` — strip ranking, toggles, chips, VicEmergency conditions provider, shared capped fetch (`providers/net.py`)
- `.planning/phases/03-transit/03-CONTEXT.md` and `03-UI-SPEC.md` — moving vehicle markers, tag budget, key-optional provider pattern
- `.planning/phases/02-3d-map-hero-and-surveillance/02-UI-SPEC.md` — tags, cards, readouts

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- `server/shinigami/providers/vic_conditions.py` already polls the VicEmergency events feed (fire danger + asthma); incidents can reuse that fetch.
- `server/shinigami/providers/net.py` `get_capped` — shared streaming, size-capped https fetch.
- `server/shinigami/transit/` + `providers/transit.py` — key-optional provider with a `no_key` state, moving vehicle markers (web `map/tags.ts` glide/fade) to reuse for planes and ships.
- `web/src/rank.ts`, `toggles.ts`, `chips.ts`, `ui/offgrid-banner.ts` (banner pattern), `ui/readouts.ts` (corner note).

### Integration Points
- New providers registered in `main.py`; `/api/health` and `deploy/verify.sh` gain checks.
- The hazard banner must sit above the strip and the existing OFF-GRID banner rules.
- Toggles: add `hazards` and `sky` families to `toggles.ts`, red exempt.

</code_context>

<specifics>
## Specific Ideas

- Hazard row: `Grass fire · 6.2 km NE · Watch and Act`.
- Feed row: `Hazards feed · 12 min old`.
- Plane tag: `QFA401 · 3,200 m`.
- Pass row: `ISS visible in 01:42:10 · look NW`.

</specifics>

<deferred>
## Deferred Ideas

- Push notifications for warnings.
- Flight or ship history/trails.
- Radio scanner / audio link-outs (later phase).

### Reviewed Todos (not folded)
- Voice memo capture: unrelated; stays in the backlog.

</deferred>

---

*Phase: 5-Hazards, Sky and Bay*
*Context gathered: 2026-12-06*
