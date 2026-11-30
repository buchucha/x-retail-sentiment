#!/usr/bin/env python3
"""QQQ / SPY / KOSPI / BTC 일별 OHLCV를 Yahoo Finance에서 받아 data/prices.json 으로 저장.

정적 호스팅(GitHub Pages)에서 CORS 없이 쓰기 위해, 브라우저가 아니라 이 스크립트가
데이터를 미리 받아 JSON 파일로 커밋한다.

저장 구조(자산별):
    dates[]  : YYYY-MM-DD
    open[] high[] low[] close[] : float (같은 인덱스)
    volume[] : int
    close[]  : 기존 버전과 호환용으로 유지 (캔들 없이 선만 그리는 소비자 대비)

사용법:
    python3 scripts/fetch_prices.py            # 기본 2년(일봉 ~500봉 → 주봉 ~104봉, 월봉 ~24봉)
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


def parse_series(payload: dict) -> list[dict]:
    """일별 OHLCV 봉 리스트를 날짜 오름차순으로 반환한다."""
    result = payload["chart"]["result"][0]
    stamps = result.get("timestamp") or []
    quote = result["indicators"]["quote"][0]
    cols = {k: quote.get(k) or [] for k in ("open", "high", "low", "close", "volume")}
    adj = (result["indicators"].get("adjclose") or [{}])[0].get("adjclose") or []

    bars: dict[str, dict] = {}
    for i, ts in enumerate(stamps):
        close = cols["close"][i] if i < len(cols["close"]) else None
        if close is None and i < len(adj):
            close = adj[i]
        if close is None:
            continue

        def pick(name: str, fallback: float) -> float:
            arr = cols[name]
            v = arr[i] if i < len(arr) else None
            return float(v) if v is not None else fallback

        close_f = float(close)
        # 야후 timestamp는 해당 거래소 세션의 UTC 시각이다. 날짜 라벨은 거래소 현지 날짜를 쓴다.
        # (한국장 09:00 KST = 00:00 UTC → 그대로 UTC date가 현지 날짜와 같다)
        day = dt.datetime.fromtimestamp(ts, tz=dt.timezone.utc).strftime("%Y-%m-%d")
        vol = cols["volume"][i] if i < len(cols["volume"]) else None
        bars[day] = {
            "date": day,
            "open": round(pick("open", close_f), 4),
            "high": round(pick("high", close_f), 4),
            "low": round(pick("low", close_f), 4),
            "close": round(close_f, 4),
            "volume": int(vol) if vol else 0,
        }

    return [bars[d] for d in sorted(bars)]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--range", default="2y", help="yahoo range: 1mo/3mo/6mo/1y/2y …")
    args = ap.parse_args()

    out: dict = {
        "generated_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "Yahoo Finance chart API v8 (interval=1d, OHLCV)",
        "range": args.range,
        "series": {},
    }

    failed: list[str] = []
    for key, symbol, name, currency in SERIES:
        try:
            payload = yahoo_chart(symbol, args.range)
            bars = parse_series(payload)
            if not bars:
                raise RuntimeError("no bars")
            out["series"][key] = {
                "symbol": symbol,
                "name": name,
                "currency": currency,
                "dates": [b["date"] for b in bars],
                "open": [b["open"] for b in bars],
                "high": [b["high"] for b in bars],
                "low": [b["low"] for b in bars],
                "close": [b["close"] for b in bars],
                "volume": [b["volume"] for b in bars],
                "last_date": bars[-1]["date"],
                "last_close": bars[-1]["close"],
                "bars": len(bars),
            }
            print(
                f"  {key:6s} {len(bars):4d} bars  last {bars[-1]['date']}  "
                f"O {bars[-1]['open']} H {bars[-1]['high']} L {bars[-1]['low']} C {bars[-1]['close']} V {bars[-1]['volume']}"
            )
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
            for key, _symbol, _name, _cur in SERIES:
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
