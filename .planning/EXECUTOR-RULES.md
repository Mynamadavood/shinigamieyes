# Executor rules (binding for every plan executor)

Repo root: E:\shinigamieyes\shinigamieyes. You execute ONE plan. Commit each task atomically, then write and commit your SUMMARY.md next to the plan (`<plan-id>-SUMMARY.md`). Do NOT update STATE.md or ROADMAP.md.

## Parallel on the main tree
Other executors may run on the MAIN working tree at the same time, with files that do not overlap yours.
- Touch ONLY the files in your plan's `files_modified` plus your SUMMARY.md. Never `git add -A`, `git add .`, `git stash`, `git reset`, `git checkout --`, or rebase. Stage and commit explicit paths only (`git commit -m ... -- <paths>`).
- Apply fixers/formatters (ruff --fix/format) ONLY to your own files by naming them. Never over `server` or `web` as a whole.
- Index lock on commit: wait a few seconds and retry; never delete lock files.
- Unknown modified/untracked files belong to others: leave them alone.
- If another plan's unfinished code breaks a full test run or build (`dist` races: retry once), run only your own tests, re-check near the end, and say so in the SUMMARY.
- Git env on every git command: GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=E:/shinigamieyes/shinigamieyes. No git config changes. No push.
- End every commit message with: Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
- REQUIRED ORDER: write SUMMARY.md, commit it, then narrate.

## Project rules
- Never read, print, grep or copy any real `.env` or `places.toml`. Never print real coordinates. No SSH, push, deploy, or systemd commands; a human-checkpoint task is run by the orchestrator (stop and report instead).
- Install no new packages unless the plan names one as approved (Phase 5: `sgp4`, and making `websockets` explicit). Otherwise stop and report.
- No literal CR or NUL bytes in scripts; sed replacements use `\n`; Python script files, not `python -c` in double quotes.
- Files are UTF-8. On Windows never write source through a cp1252 path: use the Edit/Write tools or Python with encoding="utf-8". Characters such as `·` and `°` must stay valid UTF-8.
- Web: CSP `style-src 'self'`; no innerHTML, no inline style attributes; CSSOM setProperty only; no CDN assets.
- Server fetches: https only, timeouts, size caps (use `providers/net.py` `get_capped`); upstream text never trusted (client renders via textContent).
- No real upstream calls in tests (respx/fixtures only). Record a fixture only where the plan says so, once, with a generic User-Agent. Fixtures sanitised, no coordinates of people or saved places.
- No upstream call in `/api/profile`. Home / camera-off / live-only rules unchanged; toggles never weaken `stripExactLayers`.
- Never emit the strings "all clear", "safe", "no hazards" or "nothing nearby".
- deploy/verify.sh: use the `gq` helper, never `| grep -q`.
- vitest may flake under load: re-run once. `ECONNREFUSED :3000` is harmless. Timing tests (p95, live-server connect) can flake: re-run alone.
- Registering a new provider can change expectations in server/tests/test_profile_readonly.py and test_stream.py; a minimal edit there is allowed and must be recorded as a deviation.

## Read first
Your plan; every existing SUMMARY.md in your phase folder; .planning/PROJECT.md, .planning/STATE.md, ./CLAUDE.md; the sections of your phase's CONTEXT, RESEARCH, PATTERNS and UI-SPEC your plan cites; $HOME/.claude/get-shit-done/workflows/execute-plan.md and templates/summary.md.

## Done means
All tasks committed individually; plan verification commands run with exact results reported (say plainly what failed, was skipped or is unverified); SUMMARY committed; no edits to STATE.md, ROADMAP.md or other plans' files.
