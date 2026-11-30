# X 리테일 센티먼트 대시보드

X(트위터)의 **리테일 투자자 댓글 심리**를 0~100 지수로 만들어 **QQQ · SPY · KOSPI · BTC** 가격과 겹쳐 보는 무료 정적 대시보드입니다.

- 사이트: https://buchucha.github.io/x-retail-sentiment/
- 서버·DB·빌드 없음: HTML/CSS/JS + JSON 파일만으로 GitHub Pages에서 동작합니다.

## 화면 구성

| 영역 | 내용 |
|---|---|
| 게이지 4종 | 종합 / 미장 / 국장 / 크립토 (0~100, 공포·중립·탐욕) |
| 가격 차트 | QQQ·SPY·KOSPI·BTC 다중 선택, `수익률 %`(기간 첫 값 = 0%) 또는 `원값` |
| 센티먼트 차트 | 0~100, 게이지 선택, 20/80 · 10/90 기준선 토글 |
| 기간 | 2주 / 1개월 / 3개월 |

## 데이터 갱신

### 1) 센티먼트 — `data/sentiment.json` (하루 1행)

```json
{
  "status": "live",
  "updated_at": "2026-12-01T08:10:00+09:00",
  "series": [
    {
      "date": "2026-11-30",
      "composite": 42.5,
      "us": 38.0,
      "kr": 47.2,
      "btc": 55.1,
      "sample_count": 24,
      "volume_flag": false,
      "note": ""
    }
  ]
}
```

- **필수 키는 `date` 하나**입니다. 나머지가 없으면 그 선만 그려지지 않습니다.
- 최상위가 배열이어도 그대로 읽습니다(`[ {...}, {...} ]`).
- 파일을 커밋하면 새로고침만으로 반영되고, 게이지·배너가 자동으로 "실데이터"로 바뀝니다.
- 현재 파일은 `status: "pending"` + `series: []` 인 **빈 템플릿**입니다. 화면의 "예시 데이터로 미리보기"는 가상 숫자이며 실데이터가 아닙니다.

### 2) 가격 — `data/prices.json`

```bash
python3 scripts/fetch_prices.py          # 기본 6개월
python3 scripts/fetch_prices.py --range 3mo
```

Yahoo Finance 일별 종가를 받아 `data/prices.json`을 다시 씁니다. 실패한 심볼은 기존 데이터를 유지합니다.
(브라우저에서 직접 야후를 호출하면 CORS에 막히므로, 데이터는 이 스크립트로 미리 받아 파일로 커밋합니다.)

## 지수 산식 (파일럿 검증 후 확정)

1. **표본** — 원글 계정 무관, 댓글 많은 인기글(`min_replies`·`min_faves`)에서 리테일 댓글 전수 수집. 봇·스팸·원글 작성자 제외, 계정당 1건.
2. **분류** — 긍정/중립/부정 3분류. 개인 비난과 시장 비관은 분리(`Off_Topic_Noise`).
3. **원지수** — `50 + 50 × (긍정 − 부정) / (긍정 + 부정)` → 0~100.
4. **정규화** — 롤링 90일 로버스트 z + 로지스틱 (파일럿 단계에서는 원지수 그대로).
5. **댓글량** — 지수에 더하지 않고 `volume_flag`로만 병기.
6. **종합** — 미장·국장·크립토 표본수 가중 평균.

## 구성 종목

- **미장**: `$SPY` `$QQQ` `$TQQQ` `$SQQQ` `$QLD` `$VIX` `$SOXL` `$SOXS`
- **국장**: SK하이닉스(000660) · 삼성전자(005930)
- **크립토**: `$BTC`

## 파일 구조

```
index.html              화면
assets/styles.css       스타일(다크/라이트)
assets/app.js           데이터 로딩·차트
assets/chart.umd.min.js Chart.js 4.4.1 (MIT, CDN 없이 동작하도록 번들)
data/prices.json      가격(스크립트 생성)
data/sentiment.json   센티먼트(수동/파이프라인 갱신)
scripts/fetch_prices.py
```

가격은 지연 데이터이며, 이 지수는 투자 판단의 단독 근거가 아닙니다.
