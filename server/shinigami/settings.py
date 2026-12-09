"""Runtime settings (env prefix SHINIGAMI_)."""

from functools import lru_cache
from pathlib import Path

from pydantic import AliasChoices, Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="SHINIGAMI_", env_file=".env", extra="ignore", populate_by_name=True
    )

    static_dir: Path = REPO_ROOT / "web" / "dist"
    db_path: Path = REPO_ROOT / "var" / "shinigami.db"
    places_path: Path = REPO_ROOT / "var" / "places.toml"
    tiles_path: Path = REPO_ROOT / "var" / "tiles" / "greater-melbourne.pmtiles"
    cameras_path: Path = REPO_ROOT / "var" / "cameras.json"
    transit_stops_path: Path = REPO_ROOT / "var" / "transit_stops.json"
    # PTV credentials use the un-prefixed names from .env.example; both optional (D-18, D-19).
    ptv_devid: SecretStr | None = Field(
        None, validation_alias=AliasChoices("PTV_DEVID", "SHINIGAMI_PTV_DEVID")
    )
    ptv_key: SecretStr | None = Field(
        None, validation_alias=AliasChoices("PTV_KEY", "SHINIGAMI_PTV_KEY")
    )
    # EPA Victoria key (D-17): optional; selects the EPA air source when set.
    epa_api_key: SecretStr | None = Field(
        None, validation_alias=AliasChoices("EPA_API_KEY", "SHINIGAMI_EPA_API_KEY")
    )
    # OpenElectricity key (D-17): optional; keyless mix is tried first.
    openelectricity_api_key: SecretStr | None = Field(
        None,
        validation_alias=AliasChoices(
            "OPENELECTRICITY_API_KEY", "SHINIGAMI_OPENELECTRICITY_API_KEY"
        ),
    )
    # aisstream.io key: optional; ships stay `no_key` without it. AISSTREAM_KEY is the legacy name
    # older docs used.
    aisstream_api_key: SecretStr | None = Field(
        None,
        validation_alias=AliasChoices(
            "AISSTREAM_API_KEY", "SHINIGAMI_AISSTREAM_API_KEY", "AISSTREAM_KEY"
        ),
    )
    contact_email: str = ""
    default_lat: float = -37.8136
    default_lon: float = 144.9631
    version: str = "0.1.0"


@lru_cache
def get_settings() -> Settings:
    return Settings()
