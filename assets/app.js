/* X 리테일 센티먼트 대시보드
 * - 차트: TradingView Lightweight Charts v5 (Apache-2.0, 로컬 번들)
 * - 가격: data/prices.json (Yahoo Finance 일별 OHLCV, scripts/fetch_prices.py 로 생성)
 * - 센티먼트: data/sentiment.json (없으면 '수집 대기', 예시 토글로 모양만 미리보기)
 *
 * 상단 = 자산 가격(단일 자산: 캔들스틱 / 복수 자산: 0% 기준 정규화 라인)
 * 하단 = 센티먼트 0~100 (Area + 기준선 20/80 · 10/90 + 공포/탐욕 구간 음영)
 * 두 차트의 타임스케일·십자선은 양방향으로 동기화한다.
 *
 * 주기(일봉/주봉/월봉): 일봉 원자료를 위에서 집계해 두 차트에 같은 버킷 축을 쓴다.
 *   주봉 = ISO 주(월~일) 묶음, time = 그 주의 첫 거래일 / 월봉 = 달력월 묶음, time = 그 달의 첫 거래일
 *   open = 첫날 시가, high = 기간 최고, low = 기간 최저, close = 마지막날 종가, volume = 합계
 *   센티먼트는 같은 버킷의 일별 값을 표본수(sample_count, 게이지별 *_n) 가중 평균한다.
 */
(() => {
  'use strict';

  const LWC = window.LightweightCharts;
  const {
    createChart, CandlestickSeries, LineSeries, AreaSeries,
    CrosshairMode, LineStyle, ColorType, TickMarkType,
  } = LWC || {};

  /* ───────────────────────── 상수 ───────────────────────── */
  const ASSETS = [
    { key: 'QQQ',   label: 'QQQ',   color: '#22d3ee' },
    { key: 'SPY',   label: 'SPY',   color: '#a78bfa' },
    { key: 'KOSPI', label: 'KOSPI', color: '#34d399' },
    { key: 'BTC',   label: 'BTC',   color: '#fbbf24' },
  ];
  const GAUGES = [
    { key: 'composite', label: '종합',   color: '#f0b429', tickers: '미장 · 국장 · 크립토 표본수 가중 평균' },
    { key: 'us',        label: '미장',   color: '#4c9aff', tickers: '$SPY $QQQ $TQQQ $SQQQ $QLD $VIX $SOXL $SOXS' },
    { key: 'kr',        label: '국장',   color: '#e8626d', tickers: 'SK하이닉스(000660) · 삼성전자(005930)' },
    { key: 'btc',       label: '크립토', color: '#f7931a', tickers: '$BTC' },
  ];

  const TFS = [          // 차트 주기(캔들 집계 단위)
    { key: 'D', label: '일봉', bars: '일' },
    { key: 'W', label: '주봉', bars: '주' },
    { key: 'M', label: '월봉', bars: '월' },
  ];

  const state = {
    period: 90,          // 14 | 30 | 90 | 'all'
    timeframe: 'D',      // D | W | M  (기본 일봉)
    mode: 'raw',         // raw | pct
    assets: ['QQQ'],
    gauge: 'composite',
    bl2080: true,
    bl1090: false,
    example: false,
  };

  let PRICES = null;
  let SENT = { rows: [], meta: {} };
  let EXAMPLE = [];
  let AXIS = [];               // 두 차트가 함께 쓰는 버킷 축(주기별 time 목록, 오름차순)
  let BUCKETS = new Map();     // anchor(YYYY-MM-DD) → { key, from, to, dates[] }
  let AGG = new Map();         // 자산 key → Map(anchor → 집계 OHLCV)
  let SENTB = new Map();       // anchor → 집계된 센티먼트(게이지별 값·표본 합)

  let priceChart = null;
  let sentChart = null;
  let priceSeries = [];      // 현재 상단 차트에 붙어 있는 시리즈
  let priceAnchor = null;    // 십자선 동기화용 기준 시리즈
  let sentSeries = null;     // 센티먼트 Area
  let sentLines = [];        // 기준선(price line) 핸들
  let tipData = { candle: new Map(), lines: new Map(), days: new Map() }; // time → 툴팁 값

  const $ = (sel) => document.querySelector(sel);
  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /* ───────────────────────── 날짜 유틸 ───────────────────────── */
  const DAY = 86400000;
  const MAX_BAR_SPACING = 48;      // 한 봉의 최대 폭(px) — 봉 수가 적을 때 과도하게 늘어나지 않게
  const parseDay = (d) => Date.parse(d + 'T00:00:00Z');
  const addDays = (d, n) => new Date(parseDay(d) + n * DAY).toISOString().slice(0, 10);
  const mmdd = (d) => `${d.slice(5, 7)}.${d.slice(8, 10)}`;
  const ymd = (d) => d.replace(/-/g, '.');
  const WD = ['일', '월', '화', '수', '목', '금', '토'];
  const wd = (d) => WD[new Date(parseDay(d)).getUTCDay()];   // 2026-10-20 → 화
  const ymdWd = (d) => `${ymd(d)} (${wd(d)})`;               // 2026.10.20 (화)

  // Lightweight Charts 가 돌려주는 time(BusinessDay | string | timestamp)을 YYYY-MM-DD 로
  function timeKey(t) {
    if (t === null || t === undefined) return null;
    if (typeof t === 'string') return t.slice(0, 10);
    if (typeof t === 'number') return new Date(t * 1000).toISOString().slice(0, 10);
    if (typeof t === 'object' && 'year' in t) {
      return `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`;
    }
    return null;
  }

  /* ───────────────────────── 데이터 로드 ───────────────────────── */
  async function loadJSON(path) {
    try {
      const res = await fetch(`${path}?v=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      console.warn('[dashboard] 불러오기 실패:', path, err);
      return null;
    }
  }

  /* ─────────────── Google Sheets 연동 (data/sheets_registry.json) ───────────────
   * 월별 워크북의 '일별_지수' 탭을 공개 CSV(gviz)로 병렬로 읽어, 유효표본 > 0 인
   * 날짜만 data/sentiment.json 위에 덮어쓴다. 시트가 비었거나(라벨링 전) 네트워크·
   * CSV 해석이 실패하면 조용히 넘어가고 기존 sentiment.json 만으로 그린다.
   */
  const SHEETS_REGISTRY_URL = 'data/sheets_registry.json';
  const SHEET_STATE = { months: 0, loaded: 0, days: 0, added: 0, updated: 0, failed: [], note: '' };
  let userToggledExample = false;

  // RFC4180에 가까운 최소 CSV 파서 (따옴표·줄바꿈 포함 셀 처리)
  function parseCSV(text) {
    const rows = [];
    let row = [], field = '', inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inQuotes) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
        } else field += c;
      } else if (c === '"') {
        inQuotes = true;
      } else if (c === ',') {
        row.push(field); field = '';
      } else if (c === '\n') {
        row.push(field); rows.push(row); row = []; field = '';
      } else if (c !== '\r') {
        field += c;
      }
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
  }

  function sheetCsvUrl(reg, m) {
    const tpl = (reg && reg.csv_url_template) ||
      'https://docs.google.com/spreadsheets/d/{spreadsheet_id}/gviz/tq?tqx=out:csv&sheet={sheet_tab}';
    return tpl
      .replace('{spreadsheet_id}', m.spreadsheet_id)
      .replace('{sheet_tab}', encodeURIComponent((reg && reg.sheet_tab) || '일별_지수'));
  }

  // '일별_지수' CSV → 지수 행. 유효표본이 0인 날(= 아직 라벨링 전)은 버린다.
  function rowsFromSheetCsv(text) {
    const table = parseCSV(text);
    if (table.length < 2) return [];
    const head = table[0].map((h) => String(h || '').trim());
    const col = (name) => head.indexOf(name);
    const iDate = col('날짜(KST)'), iValid = col('유효표본');
    if (iDate < 0 || iValid < 0) return [];
    const iTotal = col('총수집'), iNoise = col('노이즈');
    const iComp = col('종합지수'), iUs = col('미장지수'), iKr = col('국장지수'), iBtc = col('크립토지수');

    const out = [];
    for (let r = 1; r < table.length; r++) {
      const row = table[r];
      if (!row || !row.length) continue;
      const date = String(row[iDate] || '').trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const valid = num(row[iValid]);
      if (valid == null || valid <= 0) continue;            // 값 없는 날은 무시
      const at = (i) => (i >= 0 ? num(row[i]) : null);
      const us = at(iUs), kr = at(iKr), btc = at(iBtc);
      if (us == null && kr == null && btc == null) continue;
      const total = at(iTotal), noise = at(iNoise);
      out.push({
        date,
        composite: at(iComp),
        us, kr, btc,
        sample_count: valid,
        volume_flag: false,
        note: `구글시트 연동 · 유효표본 ${valid}건` + (total != null ? ` (총수집 ${total} / 노이즈 ${noise ?? 0})` : ''),
        origin: 'sheet',
      });
    }
    return out;
  }

  // 시트 행을 기존 시계열 위에 덮어쓴다 — 비어 있는 값은 기존 값을 유지
  function mergeSentimentRows(baseRows, sheetRows) {
    const byDate = new Map(baseRows.map((r) => [r.date, r]));
    let added = 0, updated = 0;
    for (const r of sheetRows) {
      const prev = byDate.get(r.date);
      if (!prev) { byDate.set(r.date, r); added++; continue; }
      const next = { ...prev };
      for (const k of ['composite', 'us', 'kr', 'btc']) if (r[k] != null) next[k] = r[k];
      next.sample_count = r.sample_count != null ? r.sample_count : prev.sample_count;
      next.note = r.note || prev.note;
      byDate.set(r.date, next);
      updated++;
    }
    return { rows: [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1)), added, updated };
  }

  async function loadSheetRows() {
    const reg = await loadJSON(SHEETS_REGISTRY_URL);
    if (!reg) { SHEET_STATE.note = 'registry 없음'; return []; }
    const months = Array.isArray(reg) ? reg : (reg.months || []);
    SHEET_STATE.months = months.length;
    const got = await Promise.all(months.map(async (m) => {
      if (!m || !m.spreadsheet_id) return null;
      try {
        const res = await fetch(sheetCsvUrl(reg, m), { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rows = rowsFromSheetCsv(await res.text());
        SHEET_STATE.loaded++;
        return rows;
      } catch (err) {
        SHEET_STATE.failed.push(m.month || m.spreadsheet_id);
        console.warn('[dashboard] 시트 CSV 불러오기 실패:', m.month || m.spreadsheet_id, err);
        return null;
      }
    }));
    return got.filter(Boolean).flat();
  }

  async function applySheets() {
    let rows = [];
    try {
      rows = await loadSheetRows();
    } catch (err) {
      console.warn('[dashboard] 시트 연동 건너뜀:', err);
      return;
    }
    if (!rows.length) {
      console.info(`[dashboard] 시트 연동: ${SHEET_STATE.loaded}/${SHEET_STATE.months}개월 읽음 · 라벨링된 날 0일 (기존 데이터 유지)`);
      renderStatus();
      return;
    }
    const merged = mergeSentimentRows(SENT.rows, rows);
    SHEET_STATE.days = rows.length;
    SHEET_STATE.added = merged.added;
    SHEET_STATE.updated = merged.updated;
    SENT = { rows: merged.rows, meta: { ...SENT.meta, sheets_merged: rows.length } };
    if (hasReal() && state.example && !userToggledExample) {
      state.example = false;
      $('#exampleBtn2').hidden = true;
    }
    console.info(`[dashboard] 시트 연동: ${SHEET_STATE.loaded}/${SHEET_STATE.months}개월 읽음 · 유효 ${rows.length}일 (신규 ${merged.added} / 갱신 ${merged.updated})`);
    refresh();
  }

  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function normalizeSentiment(raw) {
    if (!raw) return { rows: [], meta: {} };
    const meta = Array.isArray(raw) ? {} : raw;
    let rows = Array.isArray(raw) ? raw : (raw.series || raw.data || raw.days || []);
    if (!Array.isArray(rows)) rows = [];

    const byDate = new Map();
    for (const r of rows) {
      if (!r || typeof r.date !== 'string') continue;
      const date = r.date.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      byDate.set(date, {
        date,
        composite: num(r.composite ?? r.total),
        us: num(r.us ?? r.us_market ?? r.usMarket),
        kr: num(r.kr ?? r.kr_market ?? r.krMarket),
        btc: num(r.btc ?? r.crypto),
        sample_count: num(r.sample_count ?? r.samples ?? r.count),
        volume_flag: Boolean(r.volume_flag ?? r.volume ?? false),
        // 게이지별 표본수 — 주봉/월봉 가중 평균의 가중치(없으면 sample_count 로 대체)
        us_n: num(r.us_n ?? r.us_samples),
        kr_n: num(r.kr_n ?? r.kr_samples),
        btc_n: num(r.btc_n ?? r.btc_samples),
        note: typeof r.note === 'string' ? r.note : '',
      });
    }
    return { rows: [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1)), meta };
  }

  /* ───────────────────────── 예시(가상) 데이터 ───────────────────────── */
  function makeExample() {
    const priceDates = [];
    if (PRICES) for (const k in PRICES.series) priceDates.push(...PRICES.series[k].dates);
    if (!priceDates.length) return [];
    priceDates.sort();
    const end = priceDates[priceDates.length - 1];
    const n = 14;

    let seed = 20261130;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };

    const rows = [];
    let us = 46, kr = 52, btc = 58;
    for (let i = 0; i < n; i++) {
      const d = addDays(end, -(n - 1 - i));
      const wave = Math.sin((i / n) * Math.PI * 1.7) * 5;
      us = clamp(us + (rnd() - 0.52) * 9 + wave * 0.35, 6, 94);
      kr = clamp(kr + (rnd() - 0.5) * 8 - wave * 0.25, 6, 94);
      btc = clamp(btc + (rnd() - 0.48) * 11 + wave * 0.2, 4, 96);
      const composite = clamp(us * 0.45 + kr * 0.3 + btc * 0.25, 0, 100);
      rows.push({
        date: d,
        composite: Math.round(composite * 10) / 10,
        us: Math.round(us * 10) / 10,
        kr: Math.round(kr * 10) / 10,
        btc: Math.round(btc * 10) / 10,
        sample_count: 12 + Math.round(rnd() * 26),
        volume_flag: i === 8 || i === 11,
        note: '',
      });
    }
    return rows;
  }

  const activeRows = () => (state.example ? EXAMPLE : SENT.rows);
  const hasReal = () => SENT.rows.length > 0;

  /* ───────────────────────── 주기(일/주/월) 버킷 ───────────────────────── */
  const tfInfo = () => TFS.find((t) => t.key === state.timeframe) || TFS[0];
  const tfLabel = () => tfInfo().label;

  // ISO 주(월요일 시작)의 월요일 — 주 버킷 식별자
  function isoMonday(d) {
    const t = parseDay(d);
    const dow = (new Date(t).getUTCDay() + 6) % 7; // 월=0 … 일=6
    return new Date(t - dow * DAY).toISOString().slice(0, 10);
  }

  // 어떤 날짜가 속한 버킷 식별자(일봉은 날짜 그대로)
  function bucketKey(d) {
    if (state.timeframe === 'W') return isoMonday(d);
    if (state.timeframe === 'M') return d.slice(0, 8) + '01';
    return d;
  }

  /* ───────────────────────── 축 구성 ─────────────────────────
   * 기간 안의 모든 날짜(가격 전 종목 + 센티먼트)를 주기 버킷으로 묶고,
   * 각 버킷의 time 은 그 버킷에서 가장 이른 거래일(YYYY-MM-DD)을 쓴다.
   * 상단 캔들·하단 센티먼트가 같은 축(anchor)을 공유하므로 십자선·줌이 정확히 맞는다.
   */
  function buildAxis() {
    const set = new Set();
    if (PRICES) for (const k in PRICES.series) (PRICES.series[k].dates || []).forEach((d) => set.add(d));
    activeRows().forEach((r) => set.add(r.date));
    const all = [...set].sort();
    if (!all.length) return { axis: [], buckets: new Map(), bucketOf: new Map() };

    let daily = all;
    if (state.period !== 'all') {
      const last = all[all.length - 1];
      const cutoff = addDays(last, -(state.period - 1));
      daily = all.filter((d) => d >= cutoff);
    }

    const groups = new Map();
    for (const d of daily) {
      const key = bucketKey(d);
      let g = groups.get(key);
      if (!g) { g = { key, dates: [] }; groups.set(key, g); }
      g.dates.push(d);
    }

    const buckets = new Map();
    const bucketOf = new Map();
    const isWeekday = (d) => {
      const w = new Date(parseDay(d)).getUTCDay();
      return w !== 0 && w !== 6;
    };
    // 주식시장(QQQ·SPY·KOSPI)이 실제로 거래한 날 — 연츄 첫 평일이 휴장(1/1 등)이면 다음 거래일을 쓴다
    const equityDates = new Set();
    if (PRICES) {
      for (const k of ['QQQ', 'SPY', 'KOSPI']) {
        const s = PRICES.series && PRICES.series[k];
        if (s) (s.dates || []).forEach((d) => equityDates.add(d));
      }
    }
    for (const g of groups.values()) {
      // 차트의 time = 그 주/월의 첫 거래일. BTC 주말 시세·휴장일 때문에 축이 밀리는 것을 막는다
      const anchor = g.dates.find((d) => equityDates.has(d) && isWeekday(d))
        || g.dates.find(isWeekday)
        || g.dates[0];
      buckets.set(anchor, {
        key: g.key,
        from: g.dates[0],
        to: g.dates[g.dates.length - 1],
        dates: g.dates,
      });
      g.dates.forEach((d) => bucketOf.set(d, anchor));
    }

    return { axis: [...buckets.keys()].sort(), buckets, bucketOf };
  }

  // 한 종목의 일봉을 현재 주기로 집계: open=첫날 시가, high/low=기간 최고/최저, close=마지막날 종가
  function aggregateSeries(key) {
    const out = new Map();
    const s = PRICES && PRICES.series ? PRICES.series[key] : null;
    if (!s) return out;
    const idx = new Map((s.dates || []).map((d, i) => [d, i]));
    for (const anchor of AXIS) {
      const b = BUCKETS.get(anchor);
      if (!b) continue;
      let open = null, high = -Infinity, low = Infinity, close = null, volume = 0, n = 0;
      let first = null, last = null;
      for (const d of b.dates) {
        const i = idx.get(d);
        if (i === undefined) continue;
        const c = s.close[i];
        if (c == null) continue;
        const o = s.open && s.open[i] != null ? s.open[i] : c;
        const h = s.high && s.high[i] != null ? s.high[i] : c;
        const l = s.low && s.low[i] != null ? s.low[i] : c;
        if (!n) { open = o; first = d; }
        if (h > high) high = h;
        if (l < low) low = l;
        close = c;
        last = d;
        volume += (s.volume && s.volume[i]) || 0;
        n++;
      }
      if (!n) continue;
      out.set(anchor, { open, high, low, close, volume, days: n, from: first, to: last });
    }
    return out;
  }

  // 센티먼트를 같은 버킷으로 집계 — 표본수 가중 평균(가중치 없으면 단순 평균)
  function aggregateSentiment() {
    const out = new Map();
    const byDate = new Map(activeRows().map((r) => [r.date, r]));
    const weightOf = (r, gk) => {
      const own = gk === 'us' ? r.us_n : gk === 'kr' ? r.kr_n : gk === 'btc' ? r.btc_n : null;
      const w = own != null && own > 0 ? own : r.sample_count;
      return w != null && w > 0 ? w : 0;
    };

    for (const anchor of AXIS) {
      const b = BUCKETS.get(anchor);
      if (!b) continue;
      const acc = {};
      for (const g of GAUGES) acc[g.key] = { wsum: 0, wv: 0, plain: 0, n: 0 };
      let samples = 0, days = 0, volumeFlag = false;

      for (const d of b.dates) {
        const r = byDate.get(d);
        if (!r) continue;
        days++;
        if (r.sample_count != null) samples += r.sample_count;
        if (r.volume_flag) volumeFlag = true;
        for (const g of GAUGES) {
          const v = r[g.key];
          if (v == null) continue;
          const a = acc[g.key];
          const w = weightOf(r, g.key);
          a.n++;
          a.plain += v;
          if (w) { a.wsum += w; a.wv += v * w; }
        }
      }

      if (!days) continue;
      const row = { date: anchor, from: b.from, to: b.to, days, sample_count: samples, volume_flag: volumeFlag };
      for (const g of GAUGES) {
        const a = acc[g.key];
        row[g.key] = a.n ? (a.wsum > 0 ? a.wv / a.wsum : a.plain / a.n) : null;
        row[`${g.key}_days`] = a.n;
      }
      out.set(anchor, row);
    }
    return out;
  }

  // 현재 주기·기간으로 두 차트가 쓸 데이터를 모두 준비
  function prepareData() {
    const built = buildAxis();
    AXIS = built.axis;
    BUCKETS = built.buckets;
    AGG = new Map();
    for (const key in (PRICES && PRICES.series) || {}) AGG.set(key, aggregateSeries(key));
    SENTB = aggregateSentiment();
  }

  /* ───────────────────────── 게이지 ───────────────────────── */
  const fearThreshold = () => (state.bl1090 && !state.bl2080 ? 10 : 20);
  const greedThreshold = () => (state.bl1090 && !state.bl2080 ? 90 : 80);

  function zoneLabel(v) {
    if (v == null) return '수집 대기';
    if (v < fearThreshold()) return '공포';
    if (v > greedThreshold()) return '탐욕';
    return '중립';
  }

  function zoneColor(v) {
    if (v == null) return cssVar('--muted');
    if (v < fearThreshold()) return cssVar('--fear');
    if (v > greedThreshold()) return cssVar('--greed');
    return cssVar('--text');
  }

  function paintZones() {
    const f = fearThreshold();
    const g = greedThreshold();
    document.querySelectorAll('.gauge').forEach((svg) => {
      const fear = svg.querySelector('.g-fear');
      const greed = svg.querySelector('.g-greed');
      [fear, greed].forEach((p) => p.setAttribute('pathLength', '100'));
      fear.setAttribute('stroke-dasharray', `${f} 100`);
      fear.setAttribute('stroke-dashoffset', '0');
      greed.setAttribute('stroke-dasharray', `${100 - g} 100`);
      greed.setAttribute('stroke-dashoffset', `${-g}`);
    });
  }

  function latestValues() {
    const rows = activeRows();
    const out = {};
    for (const g of GAUGES) {
      let value = null;
      let row = null;
      for (let i = rows.length - 1; i >= 0; i--) {
        const v = rows[i][g.key];
        if (v != null) { value = v; row = rows[i]; break; }
      }
      out[g.key] = { value, row };
    }
    return out;
  }

  function renderGauges() {
    const vals = latestValues();
    const tagText = state.example ? '예시' : hasReal() ? '실데이터' : '대기';
    const tagClass = state.example ? 'example' : hasReal() ? 'live' : '';

    for (const g of GAUGES) {
      const card = document.querySelector(`.gauge-card[data-gauge="${g.key}"]`);
      const { value, row } = vals[g.key];
      const live = value != null;

      card.classList.toggle('is-live', live);
      card.classList.toggle('is-pending', !live);

      const needle = card.querySelector('.g-needle');
      needle.style.transform = `rotate(${live ? (value / 100) * 180 - 90 : -90}deg)`;

      const valEl = $(`#val-${g.key}`);
      valEl.textContent = live ? value.toFixed(1) : '—';
      valEl.className = live ? '' : 'pending';
      valEl.style.color = live ? zoneColor(value) : '';

      $(`#state-${g.key}`).textContent = live ? zoneLabel(value) : '수집 대기';

      const samples = row && row.sample_count != null ? `표본 ${row.sample_count}건` : '표본 —';
      const asof = row ? ymd(row.date).slice(5) : '';
      $(`#n-${g.key}`).textContent = live ? `${samples}${asof ? ` · ${asof}` : ''}` : '표본 —';

      const tag = $(`#tag-${g.key}`);
      tag.textContent = tagText;
      tag.className = `tag ${tagClass}`.trim();
    }
  }

  /* ───────────────────────── 배너·상태 ───────────────────────── */
  function sumSamples(rows) {
    const total = rows.reduce((acc, r) => acc + (r.sample_count || 0), 0);
    return total ? total.toLocaleString('ko-KR') : '—';
  }

  function fmtMetaTime(v) {
    if (!v) return '—';
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return String(v);
    return d.toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  function renderBanner() {
    const banner = $('#banner');
    const pill = $('#dataStatusPill');
    const btn = $('#exampleBtn');
    const rows = activeRows();

    banner.className = 'banner';
    pill.className = 'pill';

    if (state.example) {
      banner.classList.add('banner-example');
      pill.classList.add('pill-example');
      pill.textContent = '예시(가상) 데이터';
      $('#bannerTitle').textContent = '예시 데이터(가상)를 표시 중입니다';
      $('#bannerText').innerHTML =
        '차트 모양을 확인하기 위한 <b>가상 숫자</b>입니다. 실제 X 댓글 라벨링 결과가 아니며, 파일럿 데이터가 들어오면 실데이터로 자동 전환됩니다.';
      btn.hidden = false;
      btn.textContent = '예시 데이터 끄기';
      btn.setAttribute('aria-pressed', 'true');
    } else if (hasReal()) {
      banner.classList.add('banner-live');
      pill.classList.add('pill-live');
      pill.textContent = '실데이터';
      const last = rows[rows.length - 1];
      $('#bannerTitle').textContent = `실데이터 표시 중 · 최근 ${rows.length}일`;
      $('#bannerText').innerHTML =
        `${ymd(rows[0].date)} ~ ${ymd(last.date)} · 댓글 표본 합계 ${sumSamples(rows)}건 · 마지막 갱신 ${fmtMetaTime(SENT.meta.updated_at)}` +
        (SHEET_STATE.days ? ` · 구글시트 ${SHEET_STATE.loaded}개월 연동(유효 ${SHEET_STATE.days}일 반영)` : '');
      btn.hidden = true;
    } else {
      banner.classList.add('banner-pending');
      pill.classList.add('pill-pending');
      pill.textContent = '센티먼트 수집 중';
      $('#bannerTitle').textContent = '센티먼트 지수는 아직 실제 데이터가 아닙니다';
      $('#bannerText').innerHTML =
        '비루(<span class="mono">@bilu6</span>) 협업으로 최근 2주치 300건 파일럿을 수집·라벨링하는 중입니다. 위 카드와 아래 가격 차트의 <b>가격은 실데이터</b>이고, 센티먼트 영역은 <b>대기 상태</b>입니다.';
      btn.hidden = false;
      btn.textContent = '예시 데이터로 미리보기';
      btn.setAttribute('aria-pressed', 'false');
    }

    $('#sentEmpty').hidden = hasReal() || state.example;
  }

  function renderStatus() {
    const keys = PRICES ? Object.keys(PRICES.series) : [];
    let minD = '—', maxD = '—', bars = 0;
    if (keys.length) {
      const dates = [];
      keys.forEach((k) => dates.push(...(PRICES.series[k].dates || [])));
      dates.sort();
      minD = dates[0];
      maxD = dates[dates.length - 1];
      bars = Math.max(...keys.map((k) => PRICES.series[k].bars || PRICES.series[k].dates.length));
    }
    const ohlc = keys.length && PRICES.series[keys[0]].high ? 'OHLCV' : '종가';
    $('#priceStatus').textContent = keys.length
      ? `${keys.length}종 ${ymd(minD)} ~ ${ymd(maxD)} · 일봉 ${bars}봉 · ${ohlc} · ${tfLabel()} ${AXIS.length}봉 표시`
      : '가격 데이터 없음';

    if (hasReal()) {
      const rows = SENT.rows;
      const sheetNote = SHEET_STATE.days
        ? ` · 시트 ${SHEET_STATE.loaded}개월 중 유효 ${SHEET_STATE.days}일 병합`
        : (SHEET_STATE.months ? ' · 시트 연동 대기(라벨링 전)' : '');
      $('#sentStatus').textContent = `실데이터 ${rows.length}일 · ${ymd(rows[0].date)} ~ ${ymd(rows[rows.length - 1].date)}${sheetNote}`;
    } else if (state.example) {
      $('#sentStatus').textContent = `예시(가상) ${EXAMPLE.length}일 · 실제 라벨링 결과 아님`;
    } else {
      $('#sentStatus').textContent = '없음 · 파일럿 2주치 수집 대기(비루 @bilu6)';
    }

    const gen = PRICES && PRICES.generated_at ? new Date(PRICES.generated_at) : null;
    $('#refreshAt').textContent = gen
      ? gen.toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      : '—';

    const box = $('#keyTickers');
    box.innerHTML = '';
    for (const g of GAUGES) {
      const row = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = g.label;
      const span = document.createElement('span');
      span.textContent = g.tickers;
      row.append(strong, span);
      box.append(row);
    }
  }

  /* ───────────────────────── 컨트롤 ───────────────────────── */
  function buildChips() {
    const assetBox = $('#assetChips');
    assetBox.innerHTML = '';
    for (const a of ASSETS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.dataset.key = a.key;
      b.style.setProperty('--c', a.color);
      b.innerHTML = `<i class="swatch"></i>${a.label}`;
      b.addEventListener('click', () => {
        const i = state.assets.indexOf(a.key);
        if (i >= 0) {
          if (state.assets.length === 1) return; // 최소 1개 유지
          state.assets.splice(i, 1);
          if (state.assets.length === 1) state.mode = 'raw';
        } else {
          state.assets.push(a.key);
          if (state.assets.length >= 2) state.mode = 'pct'; // 복수 자산 = 정규화 라인
        }
        syncChips();
        refresh();
      });
      assetBox.append(b);
    }

    const gaugeBox = $('#gaugeChips');
    gaugeBox.innerHTML = '';
    for (const g of GAUGES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.dataset.key = g.key;
      b.style.setProperty('--c', g.color);
      b.innerHTML = `<i class="swatch"></i>${g.label}`;
      b.addEventListener('click', () => {
        state.gauge = g.key;
        syncChips();
        refresh();
      });
      gaugeBox.append(b);
    }
    document.querySelectorAll('#priceModeSeg button').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === state.mode);
    });
    syncChips();
  }

  function syncChips() {
    document.querySelectorAll('#assetChips .chip').forEach((c) => {
      const on = state.assets.includes(c.dataset.key);
      c.classList.toggle('on', on);
      c.classList.toggle('off', !on);
      c.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('#gaugeChips .chip').forEach((c) => {
      const on = c.dataset.key === state.gauge;
      c.classList.toggle('on', on);
      c.classList.toggle('off', !on);
      c.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('#priceModeSeg button').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === state.mode);
    });
    document.querySelectorAll('#tfSeg button').forEach((b) => {
      b.classList.toggle('active', b.dataset.tf === state.timeframe);
    });
    $('#priceHint').textContent = state.mode === 'raw' ? '캔들 · 자산 1개' : '기간 시작 = 0%';
  }

  /* ───────────────────────── 시리즈 데이터 ───────────────────────── */
  const isCandle = () => state.assets.length === 1 && state.mode === 'raw';
  const selectedAssets = () => (state.mode === 'raw' ? state.assets.slice(0, 1) : state.assets);

  function seriesOf(key) {
    const bars = AGG.get(key) || null;
    if (!bars) return null;
    // 기간 첫 봉의 종가를 0% 기준으로 쓴다(일봉/주봉/월봉 공통 규칙)
    let base = null;
    for (const d of AXIS) {
      const b = bars.get(d);
      if (b) { base = b.close; break; }
    }
    return { bars, base };
  }

  // 캔들: { time, open, high, low, close } (해당 주/월에 그 종목 거래가 없으면 whitespace)
  function candleData(key) {
    const ref = seriesOf(key);
    if (!ref) return [];
    const { bars, base } = ref;
    const norm = state.mode === 'pct' && base;
    const f = (v) => (norm ? (v / base - 1) * 100 : v);
    const out = [];
    for (const d of AXIS) {
      const b = bars.get(d);
      if (!b) { out.push({ time: d }); continue; }
      out.push({
        time: d,
        open: round4(f(b.open)),
        high: round4(f(b.high)),
        low: round4(f(b.low)),
        close: round4(f(b.close)),
      });
    }
    return out;
  }

  // 라인: 정규화 수익률(%) — 복수 자산 비교(주봉/월봉은 집계 종가 기준)
  function lineData(key) {
    const ref = seriesOf(key);
    if (!ref) return [];
    const { bars, base } = ref;
    if (!base) return [];
    const out = [];
    for (const d of AXIS) {
      const b = bars.get(d);
      out.push(!b ? { time: d } : { time: d, value: round4((b.close / base - 1) * 100) });
    }
    return out;
  }

  // 센티먼트: 현재 주기 버킷 값(일봉 = 그날 값, 주봉/월봉 = 표본수 가중 평균)
  function sentData() {
    const out = [];
    for (const d of AXIS) {
      const r = SENTB.get(d);
      const v = r ? r[state.gauge] : null;
      out.push(v == null ? { time: d } : { time: d, value: Math.round(v * 100) / 100 });
    }
    return out;
  }

  const round4 = (v) => Math.round(v * 10000) / 10000;

  function hexToRgba(hex, alpha) {
    const h = String(hex).replace('#', '').trim();
    if (h.length !== 3 && h.length !== 6) return `rgba(136,136,136,${alpha})`;
    const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }

  function priceFormatFor(key, pct) {
    if (pct) return { type: 'custom', formatter: (v) => `${v.toFixed(1)}%`, minMove: 0.1 };
    if (key === 'BTC') return { type: 'custom', formatter: (v) => Math.round(v).toLocaleString('en-US'), minMove: 1 };
    if (key === 'KOSPI') {
      return {
        type: 'custom',
        formatter: (v) => v.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        minMove: 0.01,
      };
    }
    return { type: 'price', precision: 2, minMove: 0.01 };
  }

  /* ───────────────────────── 차트 생성 ───────────────────────── */
  function baseOptions() {
    const grid = cssVar('--grid');
    const muted = cssVar('--muted');
    const border = cssVar('--border');
    const dim = cssVar('--text-dim');
    return {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: muted,
        fontFamily: getComputedStyle(document.body).fontFamily,
        fontSize: 11,
        attributionLogo: true,
      },
      grid: {
        vertLines: { color: grid, style: LineStyle.Dotted },
        horzLines: { color: grid, style: LineStyle.Dotted },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: dim, width: 1, style: LineStyle.Dashed, labelBackgroundColor: cssVar('--panel-2') },
        horzLine: { color: dim, width: 1, style: LineStyle.Dashed, labelBackgroundColor: cssVar('--panel-2') },
      },
      rightPriceScale: {
        borderColor: border,
        textColor: muted,
        minimumWidth: 68,
        scaleMargins: { top: 0.08, bottom: 0.08 },
      },
      timeScale: {
        borderColor: border,
        textColor: muted,
        timeVisible: false,
        secondsVisible: false,
        rightOffset: 1,
        barSpacing: 7,
        minBarSpacing: 0.4,
        fixLeftEdge: true,
        fixRightEdge: false,
        tickMarkFormatter: (time, type) => {
          const d = timeKey(time);
          if (!d) return '';
          const [y, m, day] = d.split('-');
          if (state.timeframe === 'M') {
            return type === TickMarkType.Year || Number(m) === 1 ? y : `${Number(m)}월`;
          }
          if (state.timeframe === 'W') {
            if (type === TickMarkType.Year) return y;
            if (type === TickMarkType.Month) return `${Number(m)}월`;
            return `${Number(m)}.${Number(day)}`;
          }
          if (type === TickMarkType.Year) return y;
          if (type === TickMarkType.Month) return `${Number(m)}월`;
          if (type === TickMarkType.DayOfMonth) return `${Number(day)}일`;
          return `${Number(m)}.${Number(day)}`;
        },
      },
      localization: {
        locale: 'ko-KR',
        timeFormatter: (time) => {
          const d = timeKey(time);
          return d ? ymdWd(d) : '';        // 십자선 날짜 라벨: 2026.10.20 (화)
        },
      },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
    };
  }

  function initCharts() {
    priceChart = createChart($('#priceChart'), baseOptions());
    sentChart = createChart($('#sentChart'), baseOptions());
    sentChart.applyOptions({ timeScale: { rightOffset: 1, barSpacing: 7 } });

    linkTimeScales(priceChart, sentChart);
    priceChart.subscribeCrosshairMove((param) => onCrosshair('price', param));
    sentChart.subscribeCrosshairMove((param) => onCrosshair('sent', param));
  }

  // ── 타임스케일 양방향 동기화 ──────────────────────────────
  function linkTimeScales(a, b) {
    let lock = 0;
    const mirror = (from, to) => (range) => {
      if (!range || performance.now() < lock) return;
      const cur = to.timeScale().getVisibleLogicalRange();
      if (cur && Math.abs(cur.from - range.from) < 0.01 && Math.abs(cur.to - range.to) < 0.01) return;
      lock = performance.now() + 40;
      try { to.timeScale().setVisibleLogicalRange(range); } catch (_) { /* 범위 밖 */ }
    };
    a.timeScale().subscribeVisibleLogicalRangeChange(mirror(a, b));
    b.timeScale().subscribeVisibleLogicalRangeChange(mirror(b, a));
  }

  // ── 십자선 양방향 동기화 + 툴팁 ────────────────────────────
  let crossLock = 0;

  function onCrosshair(source, param) {
    const other = source === 'price' ? sentChart : priceChart;
    const otherSeries = source === 'price' ? sentSeries : priceAnchor;
    const key = param && param.time !== undefined ? timeKey(param.time) : null;
    const hasPoint = !!(param && param.point);

    if (performance.now() >= crossLock) {
      crossLock = performance.now() + 40;
      if (!hasPoint || !key || !other || !otherSeries) {
        if (other) other.clearCrosshairPosition();
      } else {
        const anchor = source === 'price'
          ? (sentValueAt(key) ?? 50)
          : (priceValueAt(key) ?? 50);
        try {
          other.setCrosshairPosition(anchor, param.time, otherSeries);
        } catch (_) { /* 시리즈 없음 */ }
      }
    }

    if (!hasPoint || !key) {
      $('#tip').hidden = true;
      return;
    }
    renderTip(key);
    positionTip(param, source);
  }

  function sentValueAt(key) {
    const r = SENTB.get(key);
    return r && r[state.gauge] != null ? r[state.gauge] : null;
  }

  // 툴팁 날짜 머리 — 날짜 옆에 요일을 함께. 주/월봉은 그 봉의 기준일(첫 평일)을 쓰고 주봉은 끝일까지 보여준다
  function tipHeader(key) {
    const bucket = BUCKETS.get(key);
    if (state.timeframe === 'D' || !bucket) return ymdWd(key);
    if (state.timeframe === 'W') return `${ymdWd(key)} ~ ${mmdd(bucket.to)} (${wd(bucket.to)})`;
    return ymdWd(key);
  }

  function tipSub(key) {
    const b = BUCKETS.get(key);
    if (state.timeframe === 'D' || !b) return '';
    const bar = tipData.days.get(key);
    return `<div class="tip-sub">${tfLabel()}${bar ? ` · ${bar}거래일` : ''}</div>`;
  }

  function priceValueAt(key) {
    const bar = tipData.candle.get(key);
    if (bar) return bar.close;
    const first = (tipData.lines.get(key) || [])[0];
    return first ? first.value : null;
  }

  function renderTip(key) {
    const tip = $('#tip');
    const rows = [];

    if (isCandle()) {
      const b = tipData.candle.get(key);
      if (!b) { tip.hidden = true; return; }
      const fmt = (v) => rawPrice(b.key, v);
      rows.push(`<div class="row"><span>시가</span><b>${fmt(b.open)}</b></div>`);
      rows.push(`<div class="row"><span>고가</span><b>${fmt(b.high)}</b></div>`);
      rows.push(`<div class="row"><span>저가</span><b>${fmt(b.low)}</b></div>`);
      rows.push(`<div class="row"><span>종가</span><b>${fmt(b.close)}</b></div>`);
    } else {
      for (const t of tipData.lines.get(key) || []) {
        rows.push(`<div class="row"><span>${t.label}</span><b>${fmtPct(t.value)}</b></div>`);
      }
    }

    const sentRow = SENTB.get(key);
    const g = GAUGES.find((x) => x.key === state.gauge);
    if (sentRow && sentRow[g.key] != null) {
      const label = state.timeframe === 'D'
        ? `${g.label} 지수`
        : `${g.label} ${state.timeframe === 'W' ? '주' : '월'} 평균`;
      rows.push(`<div class="row"><span>${label}</span><b>${sentRow[g.key].toFixed(1)}</b></div>`);
      if (sentRow.sample_count != null && sentRow.sample_count > 0) {
        const suffix = state.timeframe === 'D' ? '건' : `건 · ${sentRow[g.key + '_days'] || sentRow.days}일 합`;
        rows.push(`<div class="row"><span>댓글 표본</span><b>${sentRow.sample_count}${suffix}</b></div>`);
      }
      if (sentRow.volume_flag) rows.push('<div class="flag">⚡ 댓글량 급증일 포함</div>');
    }

    if (!rows.length) { tip.hidden = true; return; }
    tip.innerHTML = `<div class="tip-date">${tipHeader(key)}</div>${tipSub(key)}${rows.join('')}`;
    tip.hidden = false;
  }

  function positionTip(param, source) {
    const tip = $('#tip');
    const host = source === 'price' ? $('#priceChart') : $('#sentChart');
    const stack = $('#chartStack');
    if (!host || !stack) return;
    const hr = host.getBoundingClientRect();
    const sr = stack.getBoundingClientRect();
    const px = hr.left - sr.left + param.point.x;
    const py = hr.top - sr.top + param.point.y;
    const w = tip.offsetWidth || 170;
    const h = tip.offsetHeight || 120;
    let left = px + 16;
    if (left + w > sr.width - 4) left = px - w - 16;
    const top = clamp(py, h / 2 + 4, Math.max(h / 2 + 4, sr.height - h / 2 - 4));
    tip.style.left = `${Math.max(4, left)}px`;
    tip.style.top = `${top}px`;
  }

  const fmtPct = (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)}%`;
  function rawPrice(key, v) {
    if (key === 'BTC') return `$${Math.round(v).toLocaleString('en-US')}`;
    if (key === 'KOSPI') return v.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  /* ───────────────────────── 상단 가격 차트 ───────────────────────── */
  function clearPriceSeries() {
    priceSeries.forEach((s) => { try { priceChart.removeSeries(s); } catch (_) { /* 이미 제거 */ } });
    priceSeries = [];
    priceAnchor = null;
    tipData = { candle: new Map(), lines: new Map(), days: new Map() };
  }

  function renderPrice() {
    if (!priceChart) return;
    clearPriceSeries();
    const pct = state.mode === 'pct';
    const multi = state.assets.length >= 2;

    // 툴팁용 값 맵
    const candleTips = new Map();
    const lineTips = new Map();
    const barDays = new Map();
    if (isCandle()) {
      const key = state.assets[0];
      for (const b of candleData(key)) {
        if (b.close === undefined) continue;
        candleTips.set(b.time, { ...b, key });
      }
      // 주봉/월봉 툴팁에 "N거래일"을 표시하려면 그 종목 기준 봉 수를 쓴다
      for (const [d, b] of AGG.get(key) || []) barDays.set(d, b.days);
    } else {
      for (const key of selectedAssets()) {
        const a = ASSETS.find((x) => x.key === key);
        const ref = seriesOf(key);
        if (!ref) continue;
        const { bars, base } = ref;
        if (!base) continue;
        for (const d of AXIS) {
          const b = bars.get(d);
          if (!b) continue;
          const list = lineTips.get(d) || [];
          list.push({ label: a ? a.label : key, value: (b.close / base - 1) * 100 });
          lineTips.set(d, list);
        }
      }
    }
    tipData = { candle: candleTips, lines: lineTips, days: barDays };

    if (isCandle()) {
      const key = state.assets[0];
      const a = ASSETS.find((x) => x.key === key) || { color: '#22d3ee', label: key };
      const up = '#26a69a';
      const down = '#ef5350';
      const s = priceChart.addSeries(CandlestickSeries, {
        upColor: up,
        downColor: down,
        borderUpColor: up,
        borderDownColor: down,
        wickUpColor: up,
        wickDownColor: down,
        borderVisible: false,
        priceLineVisible: false,
        lastValueVisible: true,
        priceFormat: priceFormatFor(key, pct),
      });
      s.setData(candleData(key));
      priceSeries.push(s);
      priceAnchor = s;
      $('#priceTitle').textContent = `가격 · ${a.label} ${tfLabel()} 캔들 (시·고·저·종)${pct ? ' · 기간 시작 = 0%' : ''}`;
    } else {
      for (const key of selectedAssets()) {
        const a = ASSETS.find((x) => x.key === key);
        if (!a) continue;
        const s = priceChart.addSeries(LineSeries, {
          color: a.color,
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: multi,
          crosshairMarkerVisible: false,
          priceFormat: priceFormatFor(key, true),
        });
        s.setData(lineData(key));
        priceSeries.push(s);
      }
      priceAnchor = priceSeries[priceSeries.length - 1] || null;
      const names = selectedAssets().map((k) => (ASSETS.find((x) => x.key === k) || {}).label || k).join(' / ');
      $('#priceTitle').textContent = `가격 · ${tfLabel()} 수익률 % (${names})`;
    }

    if (priceChart.timeScale().getVisibleLogicalRange() == null) applyFullRange();
  }

  /* ───────────────────────── 하단 센티먼트 차트 ───────────────────────── */
  function clearSentSeries() {
    if (!sentChart) return;
    sentLines = [];
    if (sentSeries) {
      try { sentChart.removeSeries(sentSeries); } catch (_) { /* 이미 제거 */ }
    }
    sentSeries = null;
  }

  function renderSent() {
    if (!sentChart) return;
    clearSentSeries();
    const g = GAUGES.find((x) => x.key === state.gauge);
    const real = activeRows().some((r) => r[state.gauge] != null);

    sentSeries = sentChart.addSeries(AreaSeries, {
      lineColor: g.color,
      lineWidth: 2,
      topColor: hexToRgba(g.color, real ? 0.3 : 0.12),
      bottomColor: hexToRgba(g.color, 0.02),
      priceLineVisible: false,
      lastValueVisible: real,
      crosshairMarkerVisible: true,
      crosshairMarkerRadius: 4,
      crosshairMarkerBorderColor: cssVar('--panel'),
      priceFormat: { type: 'price', precision: 0, minMove: 1 },
      autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }),
    });
    sentSeries.setData(sentData());
    applyBaselines();

    $('#sentTitle').textContent = `센티먼트 지수 0~100 · ${g.label}${state.timeframe === 'D' ? '' : ` · ${tfLabel()} 평균`}`;
    const bucketCount = AXIS.filter((d) => {
      const r = SENTB.get(d);
      return r && r[state.gauge] != null;
    }).length;
    $('#sentHint').textContent = state.example
      ? `예시(가상) ${activeRows().length}일 · ${tfLabel()} ${bucketCount}개`
      : hasReal()
        ? `실데이터 ${SENT.rows.length}일 · ${tfLabel()} ${bucketCount}개`
        : '파일럿 수집 중';

    if (sentChart.timeScale().getVisibleLogicalRange() == null) applyFullRange();
  }

  function applyBaselines() {
    if (!sentSeries) return;
    for (const line of sentLines) {
      try { sentSeries.removePriceLine(line); } catch (_) { /* 이미 제거 */ }
    }
    sentLines = [];
    const fear = cssVar('--fear');
    const greed = cssVar('--greed');
    const add = (price, color, lineStyle, title) => {
      sentLines.push(sentSeries.createPriceLine({
        price, color, lineWidth: 1, lineStyle, axisLabelVisible: true, title,
      }));
    };
    if (state.bl2080) {
      add(20, fear, LineStyle.Dashed, '공포');
      add(80, greed, LineStyle.Dashed, '탐욕');
    }
    if (state.bl1090) {
      add(10, fear, LineStyle.Dotted, '극공포');
      add(90, greed, LineStyle.Dotted, '극탐욕');
    }
  }

  // 공포/탐욕 구간 음영 — 차트 위에 얇은 그라디언트 오버레이
  function updateZoneOverlay() {
    const el = $('#zoneOverlay');
    if (!el || !sentChart) return;
    const f = fearThreshold();
    const g = greedThreshold();
    const w = sentChart.timeScale().width();
    const axisH = sentChart.timeScale().height();
    const total = Math.max(0, ($('#sentChart').clientHeight || 0) - axisH);
    el.style.width = `${w}px`;
    el.style.height = `${total}px`;
    const fear = hexToRgba(cssVar('--fear'), 0.12);
    const fear0 = hexToRgba(cssVar('--fear'), 0);
    const greed = hexToRgba(cssVar('--greed'), 0.10);
    const greed0 = hexToRgba(cssVar('--greed'), 0);
    el.style.background = `linear-gradient(to bottom,${greed} 0%,${greed} ${100 - g}%,${greed0} ${100 - g}%,${fear0} ${100 - f}%,${fear} ${100 - f}%,${fear} 100%)`;
  }

  /* ───────────────────────── 테마 ───────────────────────── */
  function applyTheme() {
    if (!priceChart || !sentChart) return;
    const grid = cssVar('--grid');
    const muted = cssVar('--muted');
    const border = cssVar('--border');
    const dim = cssVar('--text-dim');
    const opts = {
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: muted,
        fontFamily: getComputedStyle(document.body).fontFamily,
        fontSize: 11,
      },
      grid: {
        vertLines: { color: grid, style: LineStyle.Dotted },
        horzLines: { color: grid, style: LineStyle.Dotted },
      },
      crosshair: {
        vertLine: { color: dim, labelBackgroundColor: cssVar('--panel-2') },
        horzLine: { color: dim, labelBackgroundColor: cssVar('--panel-2') },
      },
      rightPriceScale: { borderColor: border, textColor: muted },
      timeScale: { borderColor: border, textColor: muted },
    };
    priceChart.applyOptions(opts);
    sentChart.applyOptions(opts);
  }

  /* ───────────────────────── 전체 렌더 ───────────────────────── */
  function applyFullRange() {
    const n = AXIS.length;
    if (!n) return;
    const from = -0.5;
    let to = n - 0.5;
    // 봉이 몇 개 없을 때(예: 월봉 + 3개월) 캔들이 화면을 꽉 채우지 않도록 최대 봉폭을 둔다
    const w = priceChart ? priceChart.timeScale().width() : 0;
    if (w > 0 && w / n > MAX_BAR_SPACING) to = from + w / MAX_BAR_SPACING;
    const range = { from, to };
    try { priceChart.timeScale().setVisibleLogicalRange(range); } catch (_) { /* 클램프 */ }
    try { sentChart.timeScale().setVisibleLogicalRange(range); } catch (_) { /* 클램프 */ }
  }

  function refresh() {
    if (!PRICES || !priceChart) return;
    prepareData();
    $('#tip').hidden = true;      // 주기·기간을 바꾸면 이전 툴팁이 남지 않게
    paintZones();
    renderGauges();
    renderBanner();
    renderStatus();
    renderPrice();
    renderSent();
    requestAnimationFrame(() => {
      applyFullRange();
      updateZoneOverlay();
    });
    renderLegend();
    $('#chartNote').textContent =
      `가격: Yahoo Finance 일별 OHLCV(지연) · ` +
      (state.timeframe === 'D' ? '일봉 원자료' : `${tfLabel()}: 일봉 집계(시=첫날, 고·저=기간, 종=마지막날)`) +
      ' · ' +
      (state.mode === 'pct' ? '기간 첫 종가 = 0%' : '선택 자산 원값') +
      ' · ' +
      (state.example ? '센티먼트는 예시(가상) 값' : hasReal() ? '센티먼트 실데이터' : '센티먼트 파일럿 대기');
  }

  function renderLegend() {
    const box = $('#chartLegend');
    box.innerHTML = '';
    if (isCandle()) {
      const a = ASSETS.find((x) => x.key === state.assets[0]);
      const s = document.createElement('span');
      s.innerHTML = `<i style="border-color:#26a69a"></i>${a ? a.label : ''} 상승봉`;
      box.append(s);
      const d = document.createElement('span');
      d.innerHTML = `<i style="border-color:#ef5350"></i>하락봉`;
      box.append(d);
    } else {
      for (const key of selectedAssets()) {
        const a = ASSETS.find((x) => x.key === key);
        if (!a) continue;
        const s = document.createElement('span');
        s.innerHTML = `<i style="border-color:${a.color}"></i>${a.label}`;
        box.append(s);
      }
    }
    const g = GAUGES.find((x) => x.key === state.gauge);
    const s = document.createElement('span');
    s.innerHTML = `<i style="border-color:${g.color};${state.example ? 'border-top-style:dashed' : ''}"></i>${g.label} 지수${state.example ? ' (예시)' : ''}`;
    box.append(s);
    const fear = cssVar('--fear');
    const greed = cssVar('--greed');
    if (state.bl2080) {
      const b = document.createElement('span');
      b.innerHTML = `<i style="border-color:${fear};border-top-style:dashed"></i>20/80`;
      box.append(b);
    }
    if (state.bl1090) {
      const b = document.createElement('span');
      b.innerHTML = `<i style="border-color:${greed};border-top-style:dotted"></i>10/90`;
      box.append(b);
    }
  }

  /* ───────────────────────── 이벤트 ───────────────────────── */
  function wireControls() {
    $('#periodSeg').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-period]');
      if (!b) return;
      state.period = b.dataset.period === 'all' ? 'all' : Number(b.dataset.period);
      [...$('#periodSeg').children].forEach((c) => c.classList.toggle('active', c === b));
      refresh();
    });

    $('#priceModeSeg').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-mode]');
      if (!b) return;
      state.mode = b.dataset.mode;
      if (state.mode === 'raw' && state.assets.length > 1) state.assets = [state.assets[0]];
      syncChips();
      refresh();
    });

    $('#tfSeg').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tf]');
      if (!b || state.timeframe === b.dataset.tf) return;
      state.timeframe = b.dataset.tf;
      syncChips();
      refresh();
    });

    $('#bl2080').addEventListener('change', (e) => { state.bl2080 = e.target.checked; refresh(); });
    $('#bl1090').addEventListener('change', (e) => { state.bl1090 = e.target.checked; refresh(); });

    const toggleExample = () => {
      userToggledExample = true;
      state.example = !state.example;
      $('#exampleBtn2').textContent = state.example ? '예시 데이터 끄기' : '예시 데이터로 모양 미리보기';
      refresh();
    };
    $('#exampleBtn').addEventListener('click', toggleExample);
    $('#exampleBtn2').addEventListener('click', toggleExample);

    $('#themeBtn').addEventListener('click', () => {
      const cur = document.documentElement.dataset.theme;
      const next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem('xsent-theme', next); } catch (_) { /* private mode */ }
      paintZones();
      applyTheme();
      refresh();
    });

    window.addEventListener('resize', () => {
      requestAnimationFrame(updateZoneOverlay);
    });
  }

  /* ───────────────────────── 시작 ───────────────────────── */
  async function boot() {
    try {
      const saved = localStorage.getItem('xsent-theme');
      if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;
    } catch (_) { /* ignore */ }

    wireControls();

    const [prices, sentiment] = await Promise.all([
      loadJSON('data/prices.json'),
      loadJSON('data/sentiment.json'),
    ]);

    PRICES = prices;
    SENT = normalizeSentiment(sentiment);

    if (!PRICES || !Object.keys(PRICES.series || {}).length) {
      $('#bannerTitle').textContent = '가격 데이터를 불러오지 못했습니다';
      $('#bannerText').textContent = 'data/prices.json 이 없거나 손상되었습니다. scripts/fetch_prices.py 를 실행해 다시 생성하세요.';
      return;
    }

    if (!createChart) {
      $('#bannerTitle').textContent = '차트 라이브러리를 불러오지 못했습니다';
      $('#bannerText').textContent = 'TradingView Lightweight Charts 번들(assets/lightweight-charts.standalone.production.js)을 찾지 못했습니다. 새로고침하거나 번들 파일을 확인해 주세요.';
      return;
    }

    EXAMPLE = makeExample();
    initCharts();
    buildChips();

    // 상태 확인용 읽기 전용 핸들(콘솔 없이 검증할 때 사용)
    window.__xsent = {
      state,
      charts: () => ({ priceChart, sentChart }),
      sheets: () => ({ ...SHEET_STATE, failed: SHEET_STATE.failed.slice() }),
      data: () => ({
        timeframe: state.timeframe,
        period: state.period,
        mode: state.mode,
        axis: AXIS.slice(),
        candles: candleData(state.assets[0]),
        sent: sentData(),
        bars: [...(AGG.get(state.assets[0]) || new Map())].map(([d, b]) => ({ d, ...b })),
      }),
    };

    if (hasReal()) {
      state.example = false;
      $('#exampleBtn2').hidden = true;
    }

    applyTheme();
    refresh();

    // 월별 Google Sheets('일별_지수') 자동 병합 — 늦게 도착해도 위 렌더링은 그대로 둔다
    applySheets();
  }

  boot();
})();
