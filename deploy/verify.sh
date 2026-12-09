#!/usr/bin/env bash
# Smoke verifier for the Shinigami Eyes deployment.
#   verify.sh --local                 run INSIDE the LXC as root
#   verify.sh --remote <https-url>    run from the dev PC (Git Bash) or the LXC
# Prints PASS/FAIL/SKIP lines and a final JSON summary line; exit 1 if any FAIL.
# Later-plan endpoints SKIP while they 404:
#   /api/profile = 01-04, /api/stream = 01-08, /api/places = 01-09.
# Never prints coordinates or secrets.
set -euo pipefail
# gq: grep that reads all of its input. `grep -q` exits on the first match, so a
# large captured body piped from printf gets SIGPIPE and, under pipefail, the
# whole test reads as "no match" (a false FAIL, or a missed leak).
gq() { grep "$@" >/dev/null; }

PASS=0
FAIL=0
SKIP=0
P95_MS=null

pass() { echo "PASS $1"; PASS=$((PASS + 1)); }
fail() { echo "FAIL $1${2:+ ($2)}"; FAIL=$((FAIL + 1)); }
skip() { echo "SKIP $1${2:+ ($2)}"; SKIP=$((SKIP + 1)); }

# check <name> <command...> : PASS if the command succeeds
check() {
  local name="$1"; shift
  if "$@" >/dev/null 2>&1; then pass "$name"; else fail "$name"; fi
}

http_code() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$1" 2>/dev/null || echo 000; }

# in 100.64.0.0/10 (CGNAT, Tailscale range): 100.64.x.x - 100.127.x.x
in_cgnat() {
  local ip="$1" a b
  a="${ip%%.*}"; b="${ip#*.}"; b="${b%%.*}"
  [[ "$a" =~ ^[0-9]+$ && "$b" =~ ^[0-9]+$ ]] || return 1
  [ "$a" -eq 100 ] && [ "$b" -ge 64 ] && [ "$b" -le 127 ]
}

# PLAT-04 on the host: p95 of 20 sequential /api/profile requests <= 300 ms.
# In --remote mode this includes Tailscale RTT (conservative upper bound).
profile_p95() {
  local base="$1" path="/api/profile" code body id times p95
  code="$(http_code "$base/api/places")"
  if [ "$code" = "200" ]; then
    body="$(curl -s --max-time 10 "$base/api/places" || true)"
    id="$(printf '%s' "$body" | sed -n 's/.*"id" *: *"\([^"]*\)".*/\1/p' | head -n1)"
    [ -n "$id" ] && path="/api/profile?place=$id"
  fi
  code="$(http_code "$base$path")"
  if [ "$code" = "404" ]; then skip profile_p95 "/api/profile not built yet"; return 0; fi
  if [ "$code" != "200" ]; then fail profile_p95 "HTTP $code"; return 0; fi
  curl -s -o /dev/null --max-time 10 "$base$path" || true # warm-up
  times="$(for _ in $(seq 1 20); do curl -s -o /dev/null -w '%{time_total}\n' --max-time 10 "$base$path"; done | sort -n)"
  p95="$(printf '%s\n' "$times" | sed -n '19p' | awk '{printf "%d", $1 * 1000 + 0.5}')"
  P95_MS="$p95"
  if [ "$p95" -le 300 ]; then pass "profile_p95 ${p95}ms"; else fail "profile_p95 ${p95}ms > 300ms"; fi
}

# HUD-10: own vector tiles. SKIP while the extract is not provisioned (02-06).
TILES_STATE=skip
tiles_checks() {
  local base="$1" body hdrs code x y
  body="$(curl -s --max-time 10 "$base/api/health" 2>/dev/null || true)"
  if printf '%s' "$body" | gq '"tiles" *: *"ok"'; then TILES_STATE=ok; pass tiles_health
  elif printf '%s' "$body" | gq '"tiles" *: *"missing"'; then skip tiles_health "tiles not provisioned (02-06)"
  elif printf '%s' "$body" | gq '"tiles"'; then TILES_STATE=bad; fail tiles_health
  else skip tiles_health "health has no tiles field yet"; fi

  # z15 tile of the public default point (Melbourne CBD), slippy-map maths
  read -r x y < <(python3 -c 'import math; la,lo=math.radians(-37.8136),144.9631; n=2**15; print(int((lo+180)/360*n), int((1-math.asinh(math.tan(la))/math.pi)/2*n))' 2>/dev/null || echo "0 0")
  x="${x//[^0-9]/}"; y="${y//[^0-9]/}"   # Windows Python ends lines with CR
  hdrs="$(curl -s -D - -o /dev/null -H "Accept-Encoding: gzip" --max-time 10 "$base/tiles/15/$x/$y.mvt" 2>/dev/null | tr -d '\r' || true)"
  code="$(printf '%s' "$hdrs" | head -n1 | awk '{print $2}')"
  if [ "$code" = "200" ] && printf '%s' "$hdrs" | gq -i '^content-encoding: *gzip'; then pass tile_cbd
  elif [ "$TILES_STATE" = "skip" ]; then skip tile_cbd "tiles not provisioned"
  else fail tile_cbd "HTTP ${code:-none}"; fi
}

# HUD-10 / 02-13: the map is served by David's own server and talks to no third party.
CDN_HOSTS='tiles\.openfreemap\.org|protomaps\.github\.io|api\.maptiler\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|demotiles\.maplibre\.org|api\.mapbox\.com|unpkg\.com|cdn\.jsdelivr\.net'

# dist_grep <name> <dir> : FAIL if a known CDN host is referenced in the built PWA
dist_grep() {
  local name="$1" dir="$2" hits
  hits="$(grep -rEl "$CDN_HOSTS" "$dir" 2>/dev/null || true)"
  if [ -z "$hits" ]; then pass "$name"; else fail "$name" "CDN host referenced in $(printf '%s' "$hits" | head -n1)"; fi
  # CSP font-src is 'self' only: a font inlined as a data: URL is silently blocked.
  hits="$(grep -rl 'data:font/' "$dir" 2>/dev/null || true)"
  if [ -z "$hits" ]; then pass dist_no_inline_fonts; else fail dist_no_inline_fonts "data: font in $(printf '%s' "$hits" | head -n1)"; fi
}

hud10_checks() {
  local base="$1" mode="$2" hdrs csp code body id font here devdist
  font="${GLYPH_FONT:-JetBrainsMono-Regular}"

  hdrs="$(curl -sI --max-time 10 "$base/" 2>/dev/null | tr -d '\r' || true)"
  csp="$(printf '%s' "$hdrs" | grep -i '^content-security-policy:' || true)"
  if [ -z "$csp" ]; then fail csp_no_blob "no CSP header"
  elif printf '%s' "$csp" | gq -iE 'blob:|https:'; then fail csp_no_blob "blob: or https: in CSP"
  else pass csp_no_blob; fi

  code="$(http_code "$base/glyphs/${font// /%20}/0-255.pbf")"
  if [ "$code" = "200" ]; then pass glyph_0_255; else fail glyph_0_255 "HTTP $code"; fi

  # public CBD default point only
  code="$(http_code "$base/api/profile?lat=-37.8136&lon=144.9631")"
  if [ "$code" = "404" ]; then skip cameras_layers "/api/profile not built yet"
  elif [ "$code" != "200" ]; then fail cameras_layers "HTTP $code"
  else
    body="$(curl -s --max-time 10 "$base/api/profile?lat=-37.8136&lon=144.9631" 2>/dev/null || true)"
    if printf '%s' "$body" | gq '"cameras_cctv"' && printf '%s' "$body" | gq '"cameras_road"'; then pass cameras_layers
    else fail cameras_layers "cameras_cctv/cameras_road missing"; fi
  fi

  # review WR-S8: the layers above exist (as "pending") even with no dataset, so ask
  # health whether the camera store actually loaded, and how old the data is.
  local cams age
  cams="$(curl -s --max-time 10 "$base/api/health" 2>/dev/null | tr -d '\r' | grep -oE '"cameras" *: *\{[^}]*\}' || true)"
  if [ -z "$cams" ]; then fail cameras_loaded "health has no cameras field"
  elif ! printf '%s' "$cams" | gq -E '"loaded" *: *true'; then fail cameras_loaded "camera dataset not loaded (run shinigami-data.service)"
  else
    age="$(printf '%s' "$cams" | sed -n 's/.*"age_days" *: *\([0-9][0-9]*\).*/\1/p')"
    if [ -z "$age" ]; then fail cameras_loaded "dataset has no build time"
    elif [ "$age" -gt 14 ]; then fail cameras_loaded "dataset is ${age} days old"
    else pass "cameras_loaded age=${age}d"; fi
  fi

  # D-21/D-24: transit. Same CBD point, same health body; never print bodies.
  local tbody hbody tstops tage tptv
  tbody="$(curl -s --max-time 10 "$base/api/profile?lat=-37.8136&lon=144.9631" 2>/dev/null | tr -d '\r' || true)"
  hbody="$(curl -s --max-time 10 "$base/api/health" 2>/dev/null | tr -d '\r' || true)"
  code="$(http_code "$base/api/profile?lat=-37.8136&lon=144.9631")"
  if [ "$code" = "404" ]; then skip transit_layers "/api/profile not built yet"
  elif printf '%s' "$tbody" | gq '"transit_stops"'; then pass transit_layers
  else fail transit_layers "transit_stops missing"; fi

  tstops="$(printf '%s' "$hbody" | grep -oE '"stops" *: *\{[^}]*\}' | head -n1 || true)"
  if [ -z "$tstops" ]; then fail transit_loaded "health has no transit stops field"
  elif ! printf '%s' "$tstops" | gq -E '"loaded" *: *true'; then fail transit_loaded "transit store not loaded (run shinigami-transit.service)"
  else
    tage="$(printf '%s' "$tstops" | sed -n 's/.*"age_days" *: *\([0-9][0-9]*\).*/\1/p')"
    if [ -z "$tage" ]; then fail transit_loaded "store has no build time"
    elif [ "$tage" -gt 14 ]; then fail transit_loaded "store is ${tage} days old"
    else pass "transit_loaded age=${tage}d"; fi
  fi

  tptv="$(printf '%s' "$hbody" | sed -n 's/.*"ptv" *: *"\([a-z_]*\)".*/\1/p' | head -n1)"
  case "$tptv" in
    no_key) skip transit_ptv "PTV key not set" ;;
    ok|idle) pass transit_ptv ;;
    error) fail transit_ptv "PTV state error" ;;
    *) fail transit_ptv "health has no ptv state" ;;
  esac

  if printf '%s\n%s' "$hbody" "$tbody" | gq -iE 'signature=|devid|timetableapi'; then fail transit_no_secrets "key material pattern in health/profile"
  else pass transit_no_secrets; fi

  # Phase 4 (D-17, D-22, D-23): environment layers, radar route, key hygiene. Never print bodies.
  local lid miss="" rpath rhdr rcode gage wstate asrc
  for lid in weather air vic_conditions radar grid water; do
    if ! printf '%s' "$tbody" | gq "\"$lid\""; then miss="$lid"; break; fi
  done
  if [ -z "$miss" ]; then pass env_layers; else fail env_layers "layer $miss missing from profile"; fi

  rpath="$(printf '%s' "$tbody" | sed -n 's/.*\(\/api\/radar\/[0-9]\{12\}\.png\).*/\1/p')"
  if [ -z "$rpath" ]; then skip radar_image "no radar frame yet"
  else
    rhdr="$(curl -s -D - -o /dev/null --max-time 10 "$base$rpath" 2>/dev/null | tr -d '\r' || true)"
    if printf '%s' "$rhdr" | gq -E '^HTTP/[0-9.]+ 200' \
      && printf '%s' "$rhdr" | gq -iE '^content-type: *image/png' \
      && printf '%s' "$rhdr" | gq -iE '^cache-control:.*immutable'; then pass radar_image
    else fail radar_image "radar frame not 200 image/png immutable"; fi
  fi

  code="$(http_code "$base/api/radar/000000000000.png")"
  rcode="$(http_code "$base/api/radar/..%2Fetc%2Fpasswd.png")"
  if { [ "$code" = "404" ] || [ "$code" = "422" ]; } && { [ "$rcode" = "404" ] || [ "$rcode" = "422" ]; }; then pass radar_route_404
  else fail radar_route_404 "unknown frame HTTP $code, traversal HTTP $rcode"; fi

  if printf '%s\n%s' "$hbody" "$tbody" | gq -iE 'https?://[^" ]*(bom\.gov\.au|open-meteo\.com|nemweb|aemo\.com|openelectricity|melbournewater|emergency\.vic|adsb\.lol|adsb\.fi|celestrak|aisstream)'; then
    fail env_no_third_party "third-party upstream URL in health/profile"
  else pass env_no_third_party; fi

  if printf '%s\n%s' "$hbody" "$tbody" | gq -iE 'EPA_API_KEY|OPENELECTRICITY_API_KEY|AISSTREAM_API_KEY|Bearer '; then
    fail env_no_secrets "key material pattern in health/profile"
  else pass env_no_secrets; fi

  # review WR-S3: age_s is the age of the newest AEMO interval, not of the last poll
  local up
  gage="$(printf '%s' "$hbody" | sed -n 's/.*"grid" *: *{[^}]*"age_s" *: *\([0-9][0-9]*\).*/\1/p')"
  up="$(printf '%s' "$hbody" | sed -n 's/.*"uptime_s" *: *\([0-9][0-9]*\).*/\1/p')"
  if [ -z "$gage" ] && [ "${up:-0}" -gt 300 ]; then fail grid_fresh "no grid data ${up}s after start"
  elif [ -z "$gage" ]; then skip grid_fresh "grid not polled yet (just restarted?)"
  elif [ "$gage" -gt 900 ]; then fail grid_fresh "grid is ${gage}s old"
  else pass "grid_fresh age=${gage}s"; fi

  # Phase 5 (HAZ-01/03, SKY-01..03): hazards, sky and bay. Names, ages and states only.
  local hage sstate
  if printf '%s' "$tbody" | gq '"hazards"' && printf '%s' "$tbody" | gq '"haz:feed"'; then pass hazards_layer
  else fail hazards_layer "hazards layer or haz:feed missing from profile"; fi

  hage="$(printf '%s' "$hbody" | sed -n 's/.*"hazards" *: *{[^}]*"age_s" *: *\([0-9][0-9]*\).*/\1/p')"
  if [ -z "$hage" ] && [ "${up:-0}" -gt 300 ]; then fail hazards_fresh "no hazards data ${up}s after start"
  elif [ -z "$hage" ]; then skip hazards_fresh "hazards not polled yet (just restarted?)"
  elif [ "$hage" -gt 600 ]; then fail hazards_fresh "hazards feed is ${hage}s old"
  else pass "hazards_fresh age=${hage}s"; fi

  miss=""
  for lid in planes satellites; do
    if ! printf '%s' "$tbody" | gq "\"$lid\""; then miss="$miss $lid"; fi
  done
  if [ -z "$miss" ]; then pass sky_layers; else fail sky_layers "missing from live profile:$miss"; fi

  sstate="$(printf '%s' "$hbody" | sed -n 's/.*"ships" *: *{[^}]*"state" *: *"\([a-z_]*\)".*/\1/p')"
  case "$sstate" in
    ok|connecting|source_offline) pass "ships_state ${sstate}" ;;
    no_key) skip ships_state "no AIS key (D-09)" ;;
    *) fail ships_state "ships state '${sstate}'" ;;
  esac

  wstate="$(printf '%s' "$hbody" | sed -n 's/.*"water" *: *{[^}]*"state" *: *"\([a-z_]*\)".*/\1/p')"
  case "$wstate" in
    ok) pass water_state ;;
    unavailable) skip water_state "Melbourne Water link-out (D-23)" ;;
    error) fail water_state "water state error" ;;
    *) fail water_state "health has no water state" ;;
  esac

  asrc="$(printf '%s' "$hbody" | sed -n 's/.*"air" *: *{[^}]*"source" *: *"\([a-z_]*\)".*/\1/p')"
  case "$asrc" in
    model|epa) pass air_source ;;
    *) fail air_source "air source '${asrc}'" ;;
  esac

  code="$(http_code "$base/api/places")"
  local lines="" line pid nocam_ids="" cam_ids="" bad=""
  if [ "$code" = "200" ]; then
    lines="$(curl -s --max-time 10 "$base/api/places" 2>/dev/null | tr -d '\r' | sed 's/},{/}\n{/g' || true)"
  fi
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    pid="$(printf '%s' "$line" | sed -n 's/.*"id" *: *"\([^"]*\)".*/\1/p')"
    [ -z "$pid" ] && continue
    if printf '%s' "$line" | gq -E '"cameras" *: *false'; then nocam_ids="$nocam_ids $pid"
    elif printf '%s' "$line" | gq -E '"cameras" *: *true'; then cam_ids="$cam_ids $pid"; fi
  done <<EOF_PLACES
$lines
EOF_PLACES
  # review WR-S7: on the CT, an existing places.toml with an empty /api/places means the
  # server is reading the wrong file (or none), so Home's camera gate is untested: FAIL.
  if [ -z "$nocam_ids$cam_ids" ] && [ "$mode" = "local" ] && [ -f /etc/shinigami/places.toml ]; then
    fail place_no_cameras "/etc/shinigami/places.toml exists but /api/places is empty"
  elif [ -z "$nocam_ids$cam_ids" ]; then skip place_no_cameras "no saved places"
  elif [ -z "$nocam_ids" ]; then fail place_no_cameras "no camera-free place (home expected)"
  else
    for pid in $nocam_ids; do
      body="$(curl -s --max-time 10 "$base/api/profile?place=$pid" 2>/dev/null || true)"
      if printf '%s' "$body" | gq -E 'cameras_|transit_|distance_m'; then bad="$bad $pid"; fi
    done
    if [ -n "$bad" ]; then fail place_no_cameras "camera data for:$bad"; else pass place_no_cameras; fi
  fi
  if [ -z "$cam_ids" ]; then skip place_cameras "no camera-enabled saved places"
  else
    bad=""
    for pid in $cam_ids; do
      body="$(curl -s --max-time 10 "$base/api/profile?place=$pid" 2>/dev/null || true)"
      if printf '%s' "$body" | gq '"cameras_cctv"' && printf '%s' "$body" | gq '"cameras_road"'         && printf '%s' "$body" | gq -E '"location" *: *\{[^}]*"lat" *: *null'         && printf '%s' "$body" | gq -E '"location" *: *\{[^}]*"lon" *: *null'; then :
      else bad="$bad $pid"; fi
    done
    if [ -n "$bad" ]; then fail place_cameras "bad camera profile for:$bad"; else pass place_cameras; fi
  fi

  # D-07/D-13: planes, satellites and ships are live-point layers; no saved place gets them
  if [ -z "$nocam_ids$cam_ids" ]; then skip place_no_sky "no saved places"
  else
    bad=""
    for pid in $nocam_ids $cam_ids; do
      body="$(curl -s --max-time 10 "$base/api/profile?place=$pid" 2>/dev/null || true)"
      if printf '%s' "$body" | gq -E '"(planes|satellites|ships)"'; then bad="$bad $pid"; fi
    done
    if [ -n "$bad" ]; then fail place_no_sky "sky/bay layers for:$bad"; else pass place_no_sky; fi
  fi

  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  devdist="$here/../web/dist"
  if [ "$mode" = "local" ]; then
    if [ -d /opt/shinigami/web/dist ]; then dist_grep dist_no_cdn_hosts /opt/shinigami/web/dist
    else skip dist_no_cdn_hosts "/opt/shinigami/web/dist not found"; fi
  elif [ -d "$devdist" ]; then dist_grep dist_no_cdn_hosts "$devdist"
  else skip dist_no_cdn_hosts "web/dist not built on this machine"; fi
}

verify_local() {
  local base=http://127.0.0.1:8000 listeners fqdn out i ok

  check unit_enabled systemctl is-enabled --quiet shinigami
  check unit_active systemctl is-active --quiet shinigami
  if [ "$(systemctl show shinigami -p Restart 2>/dev/null)" = "Restart=always" ]; then pass restart_always; else fail restart_always; fi

  listeners="$(ss -ltnH 2>/dev/null || true)"
  if printf '%s\n' "$listeners" | awk '{print $4}' | gq -x '127.0.0.1:8000'; then pass bind_loopback; else fail bind_loopback; fi
  if printf '%s\n' "$listeners" | awk '{print $4}' | gq -E '^(0\.0\.0\.0|\[::\]|\*):8000$'; then fail bind_not_wildcard; else pass bind_not_wildcard; fi

  if curl -fsS --max-time 5 "$base/api/health" 2>/dev/null | gq '"ok"'; then pass health_local; else fail health_local; fi

  out="$(tailscale serve status 2>&1 || true)"
  if printf '%s' "$out" | gq 'tailnet only' && printf '%s' "$out" | gq '127.0.0.1:8000'; then pass serve_tailnet_only; else fail serve_tailnet_only; fi

  out="$(tailscale funnel status 2>&1 || true)"
  if printf '%s' "$out" | gq 'Funnel on'; then fail funnel_off; else pass funnel_off; fi

  fqdn="$(tailscale status --json 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"])' 2>/dev/null || true)"
  echo "INFO fqdn=${fqdn:-unknown}"
  case "$fqdn" in shinigami.*) pass frozen_hostname ;; *) fail frozen_hostname "got '${fqdn:-none}'" ;; esac

  # PLAT-07: restart after SIGKILL
  systemctl kill -s SIGKILL shinigami || true
  ok=0
  for i in $(seq 1 15); do
    sleep 1
    if systemctl is-active --quiet shinigami && curl -fsS --max-time 2 "$base/api/health" >/dev/null 2>&1; then ok=1; break; fi
  done
  if [ "$ok" -eq 1 ]; then pass restart_after_sigkill; else fail restart_after_sigkill; fi

  # upstream DNS: address search needs nominatim to resolve from the CT
  if getent ahostsv4 nominatim.openstreetmap.org >/dev/null 2>&1; then pass dns_upstream
  else fail dns_upstream "nominatim.openstreetmap.org does not resolve (tailscale set --accept-dns=false)"; fi

  # privilege boundary (review CR-01): root runs git + deploy scripts, so they must not
  # be writable by the service user; the running service sees /opt read-only.
  owner_ok=1
  for p in /opt/shinigami /opt/shinigami/.git /opt/shinigami/deploy /opt/shinigami/deploy/deploy.sh; do
    [ "$(stat -c '%U' "$p" 2>/dev/null)" = "root" ] || owner_ok=0
  done
  if [ "$owner_ok" -eq 1 ]; then pass repo_root_owned; else fail repo_root_owned "re-run deploy.sh"; fi
  if [ "$(systemctl show -p ProtectSystem --value shinigami 2>/dev/null)" = "strict" ]; then
    pass sandbox_protect_system
  else
    fail sandbox_protect_system
  fi

  # journald hygiene: no coordinates logged
  if journalctl -u shinigami --since "-24h" --no-pager 2>/dev/null | gq -E 'lat=|lon=|-3[0-9]\.[0-9]{4,}'; then
    fail journald_no_coords
  else
    pass journald_no_coords
  fi

  for f in /etc/shinigami/.env /etc/shinigami/places.toml; do
    if [ "$(stat -c '%a' "$f" 2>/dev/null || echo none)" = "640" ]; then pass "mode640 $f"; else fail "mode640 $f"; fi
  done

  tiles_checks "$base"
  hud10_checks "$base" local
  profile_p95 "$base"
}

verify_remote() {
  local url="${1%/}" host ip hdrs n ok i code body ans

  host="${url#https://}"; host="${host%%/*}"
  if [[ "$url" == https://* && "$host" =~ ^shinigami\.[a-z0-9-]+\.ts\.net$ ]]; then
    pass hostname_shape
  else
    fail hostname_shape "expected https://shinigami.<tailnet>.ts.net"
    return 0
  fi

  ok=0
  for i in $(seq 1 12); do # warm-up: first request may wait on cert issuance
    if curl -fsS --max-time 10 "$url/api/health" >/dev/null 2>&1; then ok=1; break; fi
    sleep 5
  done
  if [ "$ok" -eq 1 ]; then pass health_tls; else fail health_tls "no response in 60 s"; return 0; fi

  ip="$(curl -s -o /dev/null -w '%{remote_ip}' --max-time 10 "$url/api/health" 2>/dev/null || true)"
  if in_cgnat "$ip"; then pass tailnet_ip; else fail tailnet_ip "remote_ip not in 100.64.0.0/10"; fi

  hdrs="$(curl -sI --max-time 10 "$url/" | tr -d '\r')"
  if printf '%s' "$hdrs" | gq -i '^content-security-policy:'; then pass csp_header; else fail csp_header; fi

  hdrs="$(curl -sI --max-time 10 "$url/sw.js" | tr -d '\r')"
  if printf '%s' "$hdrs" | gq -i '^cache-control:.*no-cache'; then pass sw_no_cache; else fail sw_no_cache; fi

  if [ "$(http_code "$url/manifest.webmanifest")" = "200" ]; then pass manifest; else fail manifest; fi

  # SSE through serve must be unbuffered
  n="$(curl -sN --max-time 6 "$url/api/_sse_probe?n=60" 2>/dev/null | grep -c '^event: tick' || true)"
  if [ "${n:-0}" -ge 3 ]; then pass sse_unbuffered; else fail sse_unbuffered "ticks=${n:-0}"; fi

  # public DNS must not resolve to a routable address
  ans="$(curl -s --max-time 10 "https://dns.google/resolve?name=${host}&type=A" | grep -oE '"data" *: *"[0-9.]+"' | grep -oE '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+' || true)"
  ok=1
  for ip in $ans; do in_cgnat "$ip" || ok=0; done
  if [ "$ok" -eq 1 ]; then pass public_dns_not_routable; else fail public_dns_not_routable; fi

  # later-plan endpoints
  code="$(http_code "$url/api/profile")"
  if [ "$code" = "404" ]; then skip profile_sun "01-04"
  elif curl -s --max-time 10 "$url/api/profile" | gq '"sun"'; then pass profile_sun
  else fail profile_sun; fi

  code="$(http_code "$url/api/stream")"
  if [ "$code" = "404" ]; then skip stream_hello "01-08"
  # capture first: under pipefail, curl's timeout/SIGPIPE exit would mask a grep match
  elif sse="$(curl -sN --max-time 4 "$url/api/stream" 2>/dev/null || true)"; printf '%s' "$sse" | gq '^event: hello'; then pass stream_hello
  else fail stream_hello; fi

  code="$(http_code "$url/api/places")"
  if [ "$code" = "404" ]; then skip places_no_coords "01-09"
  elif [ "$code" = "200" ]; then
    body="$(curl -s --max-time 10 "$url/api/places")"
    if printf '%s' "$body" | gq '"lat"'; then fail places_no_coords; else pass places_no_coords; fi
  else fail places_no_coords "HTTP $code"; fi

  # type-ahead proxy (Photon); fixed query so the server cache absorbs repeat runs
  code="$(http_code "$url/api/suggest?q=flinders%20street")"
  if [ "$code" = "404" ]; then skip suggest_photon "not deployed"
  elif [ "$code" = "200" ]; then pass suggest_photon
  else fail suggest_photon "HTTP $code"; fi

  tiles_checks "$url"
  hud10_checks "$url" remote
  profile_p95 "$url"
}

MODE="${1:-}"
case "$MODE" in
  --local) verify_local ;;
  --remote)
    [ -n "${2:-}" ] || { echo "usage: verify.sh --remote <https-url>" >&2; exit 2; }
    verify_remote "$2" ;;
  *) echo "usage: verify.sh --local | --remote <https-url>" >&2; exit 2 ;;
esac

echo "{\"mode\":\"${MODE#--}\",\"pass\":$PASS,\"fail\":$FAIL,\"skip\":$SKIP,\"p95_ms\":$P95_MS}"
[ "$FAIL" -eq 0 ]
