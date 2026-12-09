"""Static checks on deploy scripts and units (no SSH, no systemd: text only)."""

import re
import shutil
import subprocess
from pathlib import Path

import pytest

DEPLOY = Path(__file__).resolve().parents[2] / "deploy"


def _text(name: str) -> str:
    return (DEPLOY / name).read_text(encoding="utf-8")


def test_transit_download_is_bounded():
    # review WR-S8: no download timeout meant a stalled transfer hung the deploy forever
    sh = _text("refresh-transit.sh")
    for flag in (
        "--proto '=https'",
        "--proto-redir '=https'",
        "--connect-timeout",
        "--max-time",
        "--speed-limit",
        "--speed-time",
        "--max-filesize",
    ):
        assert flag in sh, flag


def test_transit_unit_has_start_timeout():
    unit = _text("shinigami-transit.service")
    assert re.search(r"^Type=oneshot$", unit, re.MULTILINE)
    assert re.search(r"^TimeoutStartSec=\d+min$", unit, re.MULTILINE)


def test_first_transit_build_wait_is_bounded():
    sh = _text("deploy.sh")
    starts = [ln for ln in sh.splitlines() if "systemctl start shinigami-transit" in ln]
    assert starts and all(re.search(r"\btimeout \d+m systemctl start", ln) for ln in starts)


def test_deploy_reexecs_itself_once_after_pull():
    # review WR-S9: bash keeps running the pre-pull copy of deploy.sh
    sh = _text("deploy.sh")
    before = sh.index('self_before="$(sha256sum deploy/deploy.sh)"')
    pull = sh.index("git pull --ff-only")
    guard = sh.index('[ -z "${SHINIGAMI_DEPLOY_REEXEC:-}" ]')
    reexec = sh.index('SHINIGAMI_DEPLOY_REEXEC=1 exec bash /opt/shinigami/deploy/deploy.sh "$@"')
    build = sh.index("as_svc uv sync")
    assert before < pull < guard < reexec < build
    assert sh.count("exec bash") == 1


@pytest.mark.skipif(shutil.which("bash") is None, reason="bash not available")
@pytest.mark.parametrize("name", ["deploy.sh", "refresh-transit.sh", "verify.sh"])
def test_deploy_scripts_parse(name):
    r = subprocess.run(["bash", "-n", str(DEPLOY / name)], capture_output=True, check=False)
    assert r.returncode == 0, r.stderr


ENV_CHECKS = (
    "env_layers",
    "radar_image",
    "radar_route_404",
    "env_no_third_party",
    "env_no_secrets",
    "grid_fresh",
    "water_state",
    "air_source",
    "hazards_layer",
    "hazards_fresh",
    "sky_layers",
    "place_no_sky",
    "ships_state",
)


def test_verify_never_uses_grep_q():
    # Phase 3 review: `| grep -q` under pipefail gives false FAILs/PASSes (SIGPIPE); use gq
    assert "| grep -q" not in _text("verify.sh")


def test_verify_has_env_checks():
    sh = _text("verify.sh")
    for name in ENV_CHECKS:
        assert re.search(rf"\b(pass|fail|skip) \"?{name}\b", sh), name


def test_env_example_key_names_are_read_by_settings():
    # review WR-S4: an unread key name in .env.example is silently ignored when filled in
    from shinigami.settings import Settings

    aliases = set()
    for f in Settings.model_fields.values():
        aliases.update(getattr(f.validation_alias, "choices", ()))
    names = re.findall(
        r"^# ([A-Z_]+)=$", (DEPLOY.parent / ".env.example").read_text("utf-8"), re.MULTILINE
    )
    for name in names:
        if "EPA" in name or "OPENELECTRICITY" in name or "AISSTREAM" in name:
            assert name in aliases, name


def test_verify_phase5_patterns():
    raw = (DEPLOY / "verify.sh").read_bytes()
    sh = raw.decode("utf-8")
    assert "| grep -q" not in sh
    secret = next(ln for ln in sh.splitlines() if "EPA_API_KEY|" in ln)
    assert "AISSTREAM_API_KEY" in secret
    third = next(ln for ln in sh.splitlines() if "emergency" in ln and "bom" in ln)
    for host in ("adsb", "celestrak", "aisstream"):
        assert host in third, host
    assert bytes([13]) not in raw and bytes([0]) not in raw
