#!/usr/bin/env python3
"""QQQ / SPY / KOSPI / BTC 일별 종가를 Yahoo Finance에서 받아 data/prices.json 으로 저장.

정적 호스팅(GitHub Pages)에서 CORS 없이 쓰기 위해, 브라우저가 아니라 이 스크립트가
데이터를 미리 받아 JSON 파일로 커밋한다.

사용법:
    python3 scripts/fetch_prices.py            # 기본 6개월
    python3 scripts/fetch_prices.py --range 1y
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import pathlib
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "prices.json"

SERIES = [
    # key,       yahoo symbol, 표시 이름,        통화
    ("QQQ", "QQQ", "QQQ · 나스닥100 ETF", "USD"),
    ("SPY", "SPY", "SPY · S&P500 ETF", "USD"),
    ("KOSPI", "^KS11", "KOSPI · 코스피", "KRW"),
    ("BTC", "BTC-USD", "BTC · 비트코인", "USD"),
]

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
HOSTS = ["query2.finance.yahoo.com", "query1.finance.yahoo.com"]


def yahoo_chart(symbol: str, rng: str) -> dict:
    """야후 차트 API. 호스트를 번갈아 쓰고 429에는 길게 쉰다."""
    last_err = None
    for attempt in range(6):
        host = HOSTS[attempt % len(HOSTS)]
        url = (
            f"https://{host}/v8/finance/chart/"
            + urllib.parse.quote(symbol)
            + f"?range={rng}&interval=1d"
        )
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": UA,
                "Accept": "application/json,text/plain,*/*",
                "Accept-Language": "en-US,en;q=0.9",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            last_err = exc
            if exc.code == 429:
                time.sleep(4 * (attempt + 1))
            else:
                time.sleep(1.5 * (attempt + 1))
        except Exception as exc:  # noqa: BLE001
            last_err = exc
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"{symbol}: {last_err}")


def parse_series(payload: dict, tz_name: str) -> tuple[list[str], list[float]]:
    result = payload["chart"]["result"][0]
    stamps = result.get("timestamp") or []
    quote = result["indicators"]["quote"][0]
    closes = quote.get("close") or []
    adj = (result["indicators"].get("adjclose") or [{}])[0].get("adjclose")

    dates: list[str] = []
    values: list[float] = []
    for i, ts in enumerate(stamps):
        raw = None
        if i < len(closes) and closes[i] is not None:
            raw = closes[i]
        elif adj and i < len(adj) and adj[i] is not None:
            raw = adj[i]
        if raw is None:
            continue
        # 야후 timestamp는 해당 거래소 세션의 UTC 시각이다. 날짜 라벨은 거래소 현지 날짜를 쓴다.
        # (한국장 09:00 KST = 00:00 UTC → 그대로 UTC date가 현지 날짜와 같다)
        day = dt.datetime.fromtimestamp(ts, tz=dt.timezone.utc).strftime("%Y-%m-%d")
        dates.append(day)
        values.append(round(float(raw), 4))

    # 중복 날짜는 마지막 값만 남긴다.
    dedup: dict[str, float] = {}
    for d, v in zip(dates, values):
        dedup[d] = v
    ordered = sorted(dedup.items())
    return [d for d, _ in ordered], [v for _, v in ordered]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--range", default="6mo", help="yahoo range: 1mo/3mo/6mo/1y …")
    args = ap.parse_args()

    out: dict = {
        "generated_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "Yahoo Finance chart API v8 (interval=1d, close)",
        "range": args.range,
        "series": {},
    }

    failed: list[str] = []
    for key, symbol, name, currency in SERIES:
        try:
            payload = yahoo_chart(symbol, args.range)
            dates, closes = parse_series(payload, "utc")
            if not dates:
                raise RuntimeError("no bars")
            out["series"][key] = {
                "symbol": symbol,
                "name": name,
                "currency": currency,
                "dates": dates,
                "close": closes,
                "last_date": dates[-1],
                "last_close": closes[-1],
                "bars": len(dates),
            }
            print(f"  {key:6s} {len(dates):4d} bars  last {dates[-1]}  {closes[-1]}")
            time.sleep(2.0)
        except Exception as exc:  # noqa: BLE001
            failed.append(f"{key}: {exc}")
            print(f"  {key:6s} FAILED  {exc}", file=sys.stderr)

    if not out["series"]:
        print("no series collected", file=sys.stderr)
        return 1

    # 기존 파일이 있으면 실패한 심볼은 이전 데이터를 유지한다(부분 실패에 강하게).
    if OUT.exists() and failed:
        try:
            prev = json.loads(OUT.read_text(encoding="utf-8"))
            for key in ("QQQ", "SPY", "KOSPI", "BTC"):
                if key not in out["series"] and key in prev.get("series", {}):
                    out["series"][key] = prev["series"][key]
                    print(f"  {key:6s} kept previous ({prev['series'][key]['last_date']})")
        except Exception:  # noqa: BLE001
            pass

    if failed:
        out["warnings"] = failed

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size = OUT.stat().st_size
    print(f"wrote {OUT.relative_to(ROOT)} ({size/1024:.1f} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
