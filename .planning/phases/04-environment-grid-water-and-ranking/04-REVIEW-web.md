---
phase: 04-environment-grid-water-and-ranking
reviewed: 2026-12-05T00:00:00Z
depth: standard
scope: web (diff 5be82d9..HEAD)
files_reviewed: 34
files_reviewed_list:
  - web/public/icons.svg
  - web/src/app.test.ts
  - web/src/app.ts
  - web/src/chips.test.ts
  - web/src/chips.ts
  - web/src/format.test.ts
  - web/src/format.ts
  - web/src/map/map.test.ts
  - web/src/map/map.ts
  - web/src/map/radar.test.ts
  - web/src/map/radar.ts
  - web/src/model.test.ts
  - web/src/model.ts
  - web/src/rank.test.ts
  - web/src/rank.ts
  - web/src/styles/app.css
  - web/src/styles/hud.css
  - web/src/styles/location.css
  - web/src/styles/map.css
  - web/src/styles/tokens.css
  - web/src/toggles.test.ts
  - web/src/toggles.ts
  - web/src/ui/chips-row.ts
  - web/src/ui/conditions-sheet.test.ts
  - web/src/ui/conditions-sheet.ts
  - web/src/ui/layers-sheet.test.ts
  - web/src/ui/layers-sheet.ts
  - web/src/ui/location-strip.ts
  - web/src/ui/next-list.test.ts
  - web/src/ui/next-list.ts
  - web/src/ui/readouts.test.ts
  - web/src/ui/readouts.ts
  - web/src/ui/shell.test.ts
  - web/src/ui/shell.ts
findings:
  critical: 1
  warning: 11
  info: 6
  total: 18
status: issues_found
---

# Phase 4: Code Review Report (web)

**Reviewed:** 2026-12-05
**Depth:** standard
**Files Reviewed:** 34
**Status:** issues_found

## Narrative Findings (AI reviewer)

## Summary

**Privacy holds.** `applyToggles` only removes layers, and it runs on the held profile after `stripExactLayers`. Every path into `profile` goes through the camera-off gate first: the cached boot path, `refetch`, stream `onLayer`, the places-list re-check and `scheduleSave`. Toggles never touch what gets stored. `rowVisible` and `visibleChips` keep red items visible, and they can only see layers that survived stripping, so a Home or camera-off place never gets cameras or transit back. No finding in this area.

**CSP and XSS also hold.** No `innerHTML` and no inline `style` attributes were added; the only `style.setProperty` calls are in `drawer.ts`, which predates this phase. Upstream strings reach the page through `textContent` or `createTextNode`, and band, district, unit and site values pass through closed allow-lists. The Melbourne Water link is the hard-coded `WATER_URL` constant and opens only when tapped. The radar overlay only accepts URLs starting with `/api/radar/`.

**The main problem is layout.** The 240px peek budget leaves out the footer and the credits line, so slot 3 of the strip is clipped at peek (CR-01-W). The remaining issues are behaviour bugs:
- a rain row flashes the red expiry pulse
- saved toggles are lost when IndexedDB is slow at boot
- the camera readout shows misleading text when Cameras is off
- PTV attribution is missing when red transit rows still show
- the radar uses two different clocks
- two sheets let focus escape their focus trap

## Critical Issues

### CR-01-W: Peeked drawer cannot show the 3-slot strip; slot 3 (and part of slot 2) is clipped

**File:** `web/src/ui/shell.ts:58-61`, `web/src/styles/app.css:102-122`, `web/src/styles/tokens.css:57`
**Issue:** UI-SPEC sizes `--drawer-peek: 240px` as handle 24 + list padding 8 + slot1 72 + 8 + slot2 60 + 8 + slot3 60 = 240. But `.drawer-body` also holds `footer.footer` (`height: var(--lh-body)` = 24px, `flex: none`) and `p.footer-attrib` (18px line + 8px padding = 26px, `flex: none`, visible whenever any credit applies, e.g. weather or grid). `.next-list` is `flex: 1 1 auto; min-height: 0; overflow-y: hidden`, so it shrinks to 240 − 24 − 24 − 26 = 166px. That holds slot 1 (72) and 8 + 60 of slot 2; **slot 3 is fully hidden at peek.** D-09 ("the strip is the top 3 rows visible when peeked") is not met. The 6052609 fix shortened the credits to one line, but they still use space the budget never included. The same thing happens with a band chip in a row's kind line: `.band` is 24px tall inside an 18px line, which makes slots 2 and 3 taller than 60px.
**Fix:** Either move footer and attribution out of the peek area at peek (`.drawer:not(.open) .footer, .drawer:not(.open) .footer-attrib { display: none; }`, shown in full once opened), or raise `--drawer-peek` by the measured footer + credits height (about 50px). Also give `.row-kind .band` `height: var(--lh-label)` (or `line-height` 16px) so band rows keep the 60px row height. Check slot 3 is fully visible on the phone with weather + grid credits present.

## Warnings

### WR-01-W: Rain countdown row vanishes with the red expiry pulse when its forecast time passes

**File:** `web/src/model.ts:143-144`, `web/src/ui/next-list.ts:352-357`
**Issue:** A `weather:rain` item with `kind: rain_start` is not `info_only`. Once `target_ts` passes, `selectVisible` drops it (`expired && !info`), and `NextList.update` then runs `expire()` on it (red flash ×2, dim, collapse). The row stays gone until the next profile refresh (up to the 5-minute client refetch plus server poll latency) sends `rain_end` or `raining`. UI-SPEC line 224 says: "When the target passes, the row rolls to the next state ... by text swap with no expiry pulse". The result is a red flash for a forecast that is only approximate, which goes against "blood red is scarce".
**Fix:** In `selectVisible`, keep an expired `approx` rain row rather than dropping it. Show it as `raining now` (`countdownText` `--` or `now`, `targetMs: null`) until the next frame replaces it. In `NextList.update`, skip `expire()` for `vm.item.detail?.approx === true`, as is already done for `infoOnly`.

### WR-02-W: Saved toggles are discarded when the boot IDB race times out, then overwritten

**File:** `web/src/app.ts:347-353`
**Issue:** `loadToggles()` sits inside the shared 300 ms `withTimeout(Promise.all(...))`. If any of the four IndexedDB reads is slow (common on iOS after a cold start), every family falls back to `DEFAULT_TOGGLES`. The real `toggles:v1` value is never applied later in that session. If David then flips one switch, `saveToggles` writes defaults for the other five families over his saved choices. Families he had switched off come back on for good.
**Fix:** Start `loadToggles()` before the race. When it settles late, apply it unless the user has already changed a toggle:
```ts
const togglesP = loadToggles();
// after boot paint:
void togglesP.then((t) => { if (!userChangedToggles) { toggles = t; strip.setSomeOff(FAMILIES.some((f) => !t[f])); syncMap(); render(); } });
```
and set `userChangedToggles = true` in `applyToggleChange`.

### WR-03-W: Camera readout shows a false reason when the Cameras family is off

**File:** `web/src/app.ts:334`, `web/src/ui/readouts.ts:19-27`
**Issue:** `readouts.update(rows, shown(), now)` passes the toggle-filtered profile. With Cameras off, `cameras_cctv` is missing. At GPS the readout then says "Cameras · not loaded yet" forever; at a camera-enabled saved place it says "Cameras · not shown for saved places". Both are wrong, and the second one looks like the privacy gate fired.
**Fix:** Hide the camera readout when `toggles.cameras === false` (pass the toggles in, or check `familyOf`), or show "Cameras · hidden (layers)".

### WR-04-W: PTV licence credit disappears while red transit rows still show

**File:** `web/src/app.ts:313-323`
**Issue:** `attributionText` checks `shown()?.layers["transit_stops"]`. With Transit off, D-16 keeps red transit rows (LEAVE NOW, service stopped) in the strip, but the PTV licence line is gone, so PTV data appears without its required attribution. The same applies to air: a red air row shown with Conditions off gets no Open-Meteo/CAMS credit.
**Fix:** Work out credits from the rows actually shown: `if (rows.some((r) => r.transit) || L["transit_stops"]) parts.push(PTV_LICENCE)`. Do the same for weather and air via `rows.some((r) => r.item.layer === "air")`.

### WR-05-W: Radar overlay uses two different clocks

**File:** `web/src/map/map.ts:343, 425, 567`
**Issue:** `updateRadar(Date.now())` runs in `onStyleReady` and `setProfile`, while `startTicker(updateRadar)` passes the server-offset `nowMs()`. If the phone clock and server clock differ, `radarState` computes different ages from one call to the next. The stamp text, the opacity band (0.5/0.3 at 600 s) and stale hiding (1200 s) can then flip between ticks and profile frames.
**Fix:** Import `nowMs` from `../clock` and use it in both places: `updateRadar(nowMs())`.

### WR-06-W: One throw in the radar update stops the radar ticker for good

**File:** `web/src/map/radar.ts:79-104`, `web/src/ticker.ts:7-11`
**Issue:** `startTicker` calls `onTick` and then `schedule()`, with no try/finally. If `RadarOverlay.update` throws, the ticker stops for the rest of the page's life without any sign. Two ways it can throw:
- `addLayer(..., "buildings-3d")` when that layer is missing
- `getSource("radar")` returning undefined after a style reload, because `created` stays true, so `.updateImage` runs on undefined

After that, stale hiding and opacity bands never update.
**Fix:** In `startTicker`, wrap the callback: `try { onTick(nowMs()); } finally { schedule(); }`. In `RadarOverlay.update`, guard `const src = this.map.getSource("radar"); if (!src) { this.created = false; }` before using it.

### WR-07-W: Layers and Conditions sheets let focus escape on Shift+Tab

**File:** `web/src/ui/layers-sheet.ts:202-213`, `web/src/ui/conditions-sheet.ts:308-316`
**Issue:**
- **Layers sheet:** the selector `"button, [tabindex]"` picks up the title (`tabindex=-1`) as `first`. Shift+Tab from the first switch is therefore not trapped, and focus moves into the app behind the `aria-modal` dialog.
- **Conditions sheet:** Shift+Tab from Close is not handled, so it also leaves the dialog, because the title is not in the tab order.
**Fix:** Layers sheet: use `this.sheet.querySelectorAll('button:not([disabled])')` as the focus list. Conditions sheet: also handle `e.shiftKey && cur === this.closeBtn` → `preventDefault()` (Close is the only focusable element, so it keeps focus).

### WR-08-W: Conditions sheet rain text freezes while its countdown ticks; expired targets read 00:00

**File:** `web/src/ui/conditions-sheet.ts:84-88, 141-145, 117-123`
**Issue:**
- **Rain text:** `line2` ("rain in ~30 min") is built once in `render()`. Only the `.dis-countdown` span ticks, so after a few minutes the row shows two different times. The row is also not removed when its target passes while the sheet is open.
- **UV row:** it takes `uv_window.items.find(target_ts !== null)` without checking the target is still ahead, so an expired window shows `00:00`.
- **Fire/asthma tomorrow:** `day_end_ts` has the same problem as the UV row.
**Fix:** Drop the duplicate time from line2 (`rain starts` / `rain ends`) and leave the ticking span to show `~N min`. In `tick()`, re-render if any countdown target has passed. Choose `items.find((i) => i.target_ts !== null && i.target_ts * 1000 > now)`.

### WR-09-W: `AppHandle.setToggles` leaves the "some hidden" indicator and an open sheet stale

**File:** `web/src/app.ts:220, 225-228`
**Issue:** Only the sheet's `onChange` calls `strip.setSomeOff`. The public `setToggles` (the AppHandle API) goes straight to `applyToggleChange`, so the layers button's dot and aria-label ("Layers, some hidden", T-04-14-01) can show the wrong state. An open `LayersSheet` also keeps its own stale copy.
**Fix:** Move `strip.setSomeOff(FAMILIES.some((f) => !t[f]))` into `applyToggleChange`.

### WR-10-W: Radar stamp position ignores drawer height and can sit under the expanded map attribution

**File:** `web/src/styles/map.css:111-126`, `web/src/ui/drawer.ts:99`
**Issue:**
- **Wrong anchor:** `--drawer-h` is set on the `.drawer` element only. `.radar-stamp` sits inside `.map-controls`, which is not a descendant, so `var(--drawer-h, …)` always falls back to the peek value. While dragging (not `.open`), the stamp stays at the peek line and the rising drawer covers it or it floats above it.
- **Overlap:** the compact MapLibre attribution, now longer with the BOM radar credit, expands and wraps near the bottom edge at peek + 10px. That can cover the stamp's 16–40px band on a 390px-wide phone.
**Fix:** Set `--drawer-h` on `document.documentElement` (or on the shared `.app` root) so every fixed element can read it. Hide the stamp with `body:has(.drawer.open, .drawer.dragging)`. Either move the stamp above the attribution (`+ 40px`) or add `.maplibregl-ctrl-attrib.maplibregl-compact-show` to the stamp-avoid rule. Check on the phone with the attribution expanded.

### WR-11-W: The 5-minute refetch interval is never cleared and doubles up with resume fetches

**File:** `web/src/app.ts:489-498`
**Issue:** The `setInterval` handle is discarded. Each `boot()` (tests call it repeatedly) leaks an interval that keeps calling `refetch` on old closures. In production, foregrounding fires `visibilitychange` and `pageshow` together, and the interval can land on top of them, so the `inflight`/`queued` logic runs a second full fetch right after the first. The interval also does not restart after a refetch triggered by a resume, so fetches can land seconds apart.
**Fix:** Keep one timer. Reset it in `refetch`'s `finally` with `clearTimeout(t); t = setTimeout(tick, REFETCH_MS)`. Skip a resume refetch if the last success was under 30 s ago. Return a `destroy()` from `boot` (or expose it for tests) that clears the timer and listeners.

## Info

### IN-01-W: `isRed` does not exclude info-only rows

**File:** `web/src/rank.ts:6-8`
**Issue:** D-08 says grid and water are never red. This holds today only because the server sends `severity: 0`. A future grid price-spike severity would make the row red and put it in slot 1.
**Fix:** `if (row.infoOnly) return false;` at the top of `isRed`.

### IN-02-W: An asthma warning and a Severe forecast give two red drawer rows

**File:** `web/src/model.ts:145` (group key)
**Issue:** `chipsFor` merges them into one chip, but `selectVisible` keys rows by `layer|group` (`asthma` and `asthma_warning`), so the drawer shows the same hazard twice.
**Fix:** Hide `vic:asthma` when `vic:asthma_warning` is present.

### IN-03-W: The radar update writes to the DOM every second

**File:** `web/src/map/radar.ts:76-77`
**Issue:** `stampEl.textContent` and `hidden` are set on every tick even when nothing changed, and `stampRect()` forces layout from the pointer-avoid callback. This costs battery on iPhone.
**Fix:** Write only when the value changes, as the rest of the code does.

### IN-04-W: Accessibility details in the list

**File:** `web/src/ui/next-list.ts:55-59, 162`
**Issue:** The water link row is an `<a>` with no `role="listitem"` inside the `role="list"` host. Band rows read as "Fire danger · Central, EXTREME, 8h 12m" with no "ends in", and the label only refreshes once a minute, even when the band changes.
**Fix:** Wrap the link row in a list item. Say "ends in". Include band and severity in `labelKey`.

### IN-05-W: The `#radarcal` debug hook ships in production

**File:** `web/src/map/map.ts:334`
**Issue:** Opening the app with `#radarcal` in the URL swaps in a calibration overlay. The risk is low, but this is debug code in the production bundle.
**Fix:** Gate it on `import.meta.env.DEV`.

### IN-06-W: Water capacity is hard-coded

**File:** `web/src/model.ts:38`
**Issue:** `WATER_TOTAL_GL = "1,812"` will go stale silently if Melbourne Water's total capacity changes.
**Fix:** Have the server send the capacity in `detail`.

---

_Reviewed: 2026-12-05_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
