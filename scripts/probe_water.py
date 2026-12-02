"""One-off probe of the Melbourne Water storage API (D-23).

Prints only status, content type, size and a key/type outline: never values.
Run on the CT: ssh shinigami 'python3 -' < scripts/probe_water.py
"""

import datetime
import json
import urllib.error
import urllib.request

# The page's widget reads data-api-url (".../water-storage") and appends "/levels/day" for the summary.
URL = "https://api.melbournewater.com.au/water-storage/levels/day"
CAP = 1_000_000


def outline(v, depth=0, pad=""):
    if isinstance(v, dict):
        if depth >= 3:
            print(f"{pad}dict[{len(v)}]")
            return
        for k, sub in v.items():
            kind = type(sub).__name__
            if isinstance(sub, (dict, list)):
                print(f"{pad}{k}: {kind}" + (f"[{len(sub)}]" if isinstance(sub, list) else ""))
                outline(sub, depth + 1, pad + "  ")
            else:
                print(f"{pad}{k}: {leaf(sub)}")
    elif isinstance(v, list):
        if v and depth < 3:
            print(f"{pad}[0]:")
            outline(v[0], depth + 1, pad + "  ")
    else:
        print(f"{pad}{leaf(v)}")


def leaf(v):
    if isinstance(v, bool):
        return "bool"
    if isinstance(v, (int, float)):
        return "num"
    if v is None:
        return "null"
    return "str"


def main():
    day = (datetime.date.today() - datetime.timedelta(days=1)).isoformat()
    req = urllib.request.Request(
        f"{URL}?searchDate={day}",
        headers={"User-Agent": "ShinigamiEyes/0.1.0 (private)", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            status, ctype, body = r.status, r.headers.get("Content-Type", ""), r.read(CAP + 1)
    except urllib.error.HTTPError as e:
        print(f"status={e.code} type={e.headers.get('Content-Type', '')} bytes=0")
        return
    except Exception as e:  # noqa: BLE001
        print(f"error={type(e).__name__}")
        return
    print(f"status={status} type={ctype} bytes={len(body)}")
    try:
        data = json.loads(body[:CAP])
    except ValueError:
        print("not-json")
        return
    outline(data)


if __name__ == "__main__":
    main()
