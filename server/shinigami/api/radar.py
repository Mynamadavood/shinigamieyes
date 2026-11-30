"""Recoloured BOM radar frames from memory, same-origin (CSP img-src 'self')."""

from fastapi import APIRouter, HTTPException, Path, Request, Response

router = APIRouter()

FRAME = "public, max-age=86400, immutable"
CAL = "public, max-age=3600"


@router.get("/api/radar/{name}.png")
def radar_image(request: Request, name: str = Path(pattern=r"^(\d{12}|cal)$")) -> Response:
    # Nothing is recorded here. Exact in-memory key lookup: no path is built from the request.
    data = request.app.state.radar.frames.get(name)
    if data is None:
        raise HTTPException(status_code=404)
    return Response(
        content=data,
        media_type="image/png",
        headers={"Cache-Control": CAL if name == "cal" else FRAME},
    )
