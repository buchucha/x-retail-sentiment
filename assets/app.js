/* X 리테일 센티먼트 대시보드
 * - 가격: data/prices.json (Yahoo Finance 일별 종가, scripts/fetch_prices.py 로 생성)
 * - 센티먼트: data/sentiment.json (없으면 '수집 대기', 예시 토글로 모양만 미리보기)
 */
(() => {
  'use strict';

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

  const state = {
    period: 90,
    mode: 'pct',
    assets: ['QQQ'],
    gauge: 'composite',
    bl2080: true,
    bl1090: false,
    example: false,
  };

  let PRICES = null;
  let SENT = { rows: [], meta: {} };
  let EXAMPLE = [];
  let AXIS = [];
  let priceChart = null;
  let sentChart = null;
  let hoverIdx = null;
  let pointer = { x: 0, y: 0 };

  const $ = (sel) => document.querySelector(sel);
  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /* ───────────────────────── 날짜 유틸 ───────────────────────── */
  const DAY = 86400000;
  const parseDay = (d) => Date.parse(d + 'T00:00:00Z');
  const addDays = (d, n) => new Date(parseDay(d) + n * DAY).toISOString().slice(0, 10);
  const mmdd = (d) => `${d.slice(5, 7)}.${d.slice(8, 10)}`;
  const ymd = (d) => d.replace(/-/g, '.');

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
        note: typeof r.note === 'string' ? r.note : '',
      });
    }
    return { rows: [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1)), meta };
  }

  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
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

  /* ───────────────────────── 축 구성 ───────────────────────── */
  function buildAxis() {
    const set = new Set();
    if (PRICES) for (const k in PRICES.series) PRICES.series[k].dates.forEach((d) => set.add(d));
    activeRows().forEach((r) => set.add(r.date));
    const all = [...set].sort();
    if (!all.length) return [];
    const last = all[all.length - 1];
    const cutoff = addDays(last, -(state.period - 1));
    return all.filter((d) => d >= cutoff && d <= last);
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
        `${ymd(rows[0].date)} ~ ${ymd(last.date)} · 댓글 표본 합계 ${sumSamples(rows)}건 · 마지막 갱신 ${fmtMetaTime(SENT.meta.updated_at)}`;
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

  function renderStatus() {
    const keys = PRICES ? Object.keys(PRICES.series) : [];
    let minD = '—', maxD = '—', bars = 0;
    if (keys.length) {
      const dates = [];
      keys.forEach((k) => dates.push(...PRICES.series[k].dates));
      dates.sort();
      minD = dates[0];
      maxD = dates[dates.length - 1];
      bars = Math.max(...keys.map((k) => PRICES.series[k].bars || PRICES.series[k].dates.length));
    }
    $('#priceStatus').textContent = keys.length
      ? `${keys.length}종 ${ymd(minD)} ~ ${ymd(maxD)} · ${bars}봉`
      : '가격 데이터 없음';

    if (hasReal()) {
      const rows = SENT.rows;
      $('#sentStatus').textContent = `실데이터 ${rows.length}일 · ${ymd(rows[0].date)} ~ ${ymd(rows[rows.length - 1].date)}`;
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
        if (state.mode === 'raw') {
          state.assets = [a.key];
        } else {
          const i = state.assets.indexOf(a.key);
          if (i >= 0) {
            if (state.assets.length === 1) return; // 최소 1개 유지
            state.assets.splice(i, 1);
          } else {
            state.assets.push(a.key);
          }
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
    $('#priceHint').textContent =
      state.mode === 'pct' ? '기간 시작 = 0%' : '원값 · 자산 1개씩';
  }

  /* ───────────────────────── 차트 ───────────────────────── */
  const axisWidth = () => (window.innerWidth < 560 ? 58 : 70);

  function priceDatasets(labels) {
    const out = [];
    const selected = state.mode === 'raw' ? state.assets.slice(0, 1) : state.assets;

    for (const key of selected) {
      const s = PRICES && PRICES.series[key];
      if (!s) continue;
      const meta = ASSETS.find((a) => a.key === key);
      const map = new Map(s.dates.map((d, i) => [d, s.close[i]]));

      if (state.mode === 'pct') {
        let base = null;
        for (const d of labels) {
          if (map.has(d)) { base = map.get(d); break; }
        }
        if (!base) continue;
        out.push({
          label: meta.label,
          data: labels.map((d) => {
            const v = map.get(d);
            return v == null ? null : (v / base - 1) * 100;
          }),
          borderColor: meta.color,
          backgroundColor: meta.color,
          borderWidth: 2,
          pointRadius: 0,
          pointHoverRadius: 0,
          tension: 0.15,
          spanGaps: false,
        });
      } else {
        out.push({
          label: meta.label,
          data: labels.map((d) => (map.has(d) ? map.get(d) : null)),
          borderColor: meta.color,
          backgroundColor: meta.color,
          borderWidth: 2,
          pointRadius: 0,
          pointHoverRadius: 0,
          tension: 0.15,
          spanGaps: false,
        });
      }
    }
    return out;
  }

  function sentimentDataset(labels) {
    const g = GAUGES.find((x) => x.key === state.gauge);
    const rows = activeRows();
    const map = new Map(rows.map((r) => [r.date, r[g.key]]));
    const data = labels.map((d) => {
      const v = map.get(d);
      return v == null ? null : v;
    });
    if (!data.some((v) => v != null)) return null;

    const ctx = document.createElement('canvas').getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 0, 186);
    grad.addColorStop(0, hexToRgba(g.color, 0.26));
    grad.addColorStop(1, hexToRgba(g.color, 0.01));

    return {
      label: g.label,
      data,
      borderColor: g.color,
      backgroundColor: grad,
      borderWidth: 2.2,
      borderDash: state.example ? [7, 5] : [],
      pointRadius: 0,
      pointHoverRadius: 0,
      tension: 0.25,
      spanGaps: false,
      fill: true,
      order: 1,
    };
  }

  function baselineDatasets(labels) {
    const sets = [];
    if (state.bl2080) {
      sets.push(baseline(labels, 20, cssVar('--fear'), [5, 4], '20'));
      sets.push(baseline(labels, 80, cssVar('--greed'), [5, 4], '80'));
    }
    if (state.bl1090) {
      sets.push(baseline(labels, 10, cssVar('--fear'), [2, 4], '10'));
      sets.push(baseline(labels, 90, cssVar('--greed'), [2, 4], '90'));
    }
    return sets;
  }

  function baseline(labels, value, color, dash, name) {
    return {
      label: `기준 ${name}`,
      data: labels.map(() => value),
      borderColor: color,
      borderWidth: 1,
      borderDash: dash,
      pointRadius: 0,
      pointHoverRadius: 0,
      tension: 0,
      fill: false,
      order: 9,
      isBaseline: true,
    };
  }

  function hexToRgba(hex, alpha) {
    const h = hex.replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }

  const crosshairPlugin = {
    id: 'crosshair',
    afterDatasetsDraw(chart) {
      const idx = chart.$hover;
      if (idx == null || idx < 0) return;
      const { ctx, chartArea, scales } = chart;
      const x = scales.x.getPixelForValue(idx);
      if (!Number.isFinite(x)) return;

      ctx.save();
      ctx.beginPath();
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = cssVar('--text-dim');
      ctx.globalAlpha = 0.5;
      ctx.moveTo(x, chartArea.top);
      ctx.lineTo(x, chartArea.bottom);
      ctx.stroke();
      ctx.restore();

      // 데이터 점 강조
      chart.data.datasets.forEach((ds, i) => {
        if (ds.isBaseline) return;
        const meta = chart.getDatasetMeta(i);
        if (!meta || meta.hidden) return;
        const v = ds.data[idx];
        if (v == null) return;
        const pt = meta.data[idx];
        if (!pt) return;
        ctx.save();
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 3.4, 0, Math.PI * 2);
        ctx.fillStyle = ds.borderColor;
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = cssVar('--panel');
        ctx.stroke();
        ctx.restore();
      });
    },
  };

  function makePriceChart(labels, datasets) {
    const labelColor = cssVar('--muted');
    const gridColor = cssVar('--grid');
    const rawKey = state.assets[0];
    const rawDecimals = rawKey === 'KOSPI' ? 2 : rawKey === 'BTC' ? 0 : 2;

    return new Chart($('#priceChart'), {
      type: 'line',
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'index', intersect: false },
        layout: { padding: { top: 6, right: 4 } },
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
        scales: {
          x: {
            grid: { display: false },
            border: { display: false },
            ticks: { display: false },
          },
          y: {
            position: 'left',
            afterFit(scale) { scale.width = axisWidth(); },
            grid: { color: gridColor, drawTicks: false },
            border: { display: false },
            ticks: {
              color: labelColor,
              font: { size: 10.5 },
              maxTicksLimit: 6,
              padding: 6,
              callback(v) {
                if (state.mode === 'pct') return `${Math.round(v)}%`;
                return Number(v).toLocaleString('en-US', { maximumFractionDigits: rawDecimals });
              },
            },
          },
        },
      },
      plugins: [crosshairPlugin],
    });
  }

  function makeSentChart(labels, datasets) {
    const labelColor = cssVar('--muted');
    const gridColor = cssVar('--grid');
    return new Chart($('#sentChart'), {
      type: 'line',
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'index', intersect: false },
        layout: { padding: { top: 4, right: 4 } },
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
        scales: {
          x: {
            grid: { display: false },
            border: { display: false },
            ticks: {
              color: labelColor,
              font: { size: 10.5 },
              maxTicksLimit: 8,
              maxRotation: 0,
              autoSkip: true,
              callback(v) {
                const label = this.getLabelForValue(v);
                return label ? mmdd(label) : '';
              },
            },
          },
          y: {
            min: 0,
            max: 100,
            position: 'left',
            afterFit(scale) { scale.width = axisWidth(); },
            grid: { color: gridColor, drawTicks: false },
            border: { display: false },
            ticks: {
              stepSize: 20,
              color: labelColor,
              font: { size: 10.5 },
              padding: 6,
            },
          },
        },
      },
      plugins: [crosshairPlugin],
    });
  }

  function renderCharts() {
    if (typeof Chart === 'undefined') return;
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
    Chart.defaults.font.size = 11;

    if (priceChart) { priceChart.destroy(); priceChart = null; }
    if (sentChart) { sentChart.destroy(); sentChart = null; }
    hoverIdx = null;
    $('#tip').hidden = true;

    const labels = AXIS;
    const pds = priceDatasets(labels);
    priceChart = makePriceChart(labels, pds);
    priceChart.$hover = null;
    attachHover(priceChart);

    const sds = [];
    sds.push(...baselineDatasets(labels));
    const sent = sentimentDataset(labels);
    if (sent) sds.push(sent);

    sentChart = makeSentChart(labels, sds);
    sentChart.$hover = null;
    attachHover(sentChart);

    $('#priceTitle').textContent =
      state.mode === 'pct' ? `가격 · 수익률 % (${state.assets.map((k) => ASSETS.find((a) => a.key === k).label).join(' / ')})` : '가격 · 원값';
    const g = GAUGES.find((x) => x.key === state.gauge);
    $('#sentTitle').textContent = `센티먼트 지수 0~100 · ${g.label}`;
    $('#sentHint').textContent = state.example
      ? `예시(가상) ${activeRows().length}일`
      : hasReal()
        ? `실데이터 ${SENT.rows.length}일`
        : '파일럿 수집 중';

    $('#chartNote').textContent =
      `가격 출처: Yahoo Finance 일별 종가(지연) · ${state.mode === 'pct' ? '기간 첫 값 = 0%' : '선택 자산 원값'} · ` +
      (state.example ? '센티먼트는 예시(가상) 값' : hasReal() ? '센티먼트 실데이터' : '센티먼트 파일럿 대기');

    renderLegend();
  }

  function renderLegend() {
    const box = $('#chartLegend');
    box.innerHTML = '';
    const selected = state.mode === 'raw' ? state.assets.slice(0, 1) : state.assets;
    for (const key of selected) {
      const a = ASSETS.find((x) => x.key === key);
      if (!a) continue;
      const s = document.createElement('span');
      s.innerHTML = `<i style="border-color:${a.color}"></i>${a.label}`;
      box.append(s);
    }
    const g = GAUGES.find((x) => x.key === state.gauge);
    const s = document.createElement('span');
    s.innerHTML = `<i style="border-color:${g.color};${state.example ? 'border-top-style:dashed' : ''}"></i>${g.label} 지수${state.example ? ' (예시)' : ''}`;
    box.append(s);
    if (state.bl2080) {
      const b = document.createElement('span');
      b.innerHTML = `<i style="border-color:${cssVar('--fear')};border-top-style:dashed"></i>20/80`;
      box.append(b);
    }
    if (state.bl1090) {
      const b = document.createElement('span');
      b.innerHTML = `<i style="border-color:${cssVar('--greed')};border-top-style:dotted"></i>10/90`;
      box.append(b);
    }
  }

  /* ───────────────────────── 호버·툴팁 ───────────────────────── */
  function attachHover(chart) {
    const canvas = chart.canvas;
    const move = (ev) => {
      const point = ev.touches ? ev.touches[0] : ev;
      const rect = canvas.getBoundingClientRect();
      const stackRect = $('#chartStack').getBoundingClientRect();
      pointer = { x: point.clientX - stackRect.left, y: point.clientY - stackRect.top };
      const raw = chart.scales.x.getValueForPixel(point.clientX - rect.left);
      if (!Number.isFinite(raw)) return;
      setHover(clamp(Math.round(raw), 0, AXIS.length - 1));
    };
    canvas.addEventListener('mousemove', move);
    canvas.addEventListener('touchstart', move, { passive: true });
    canvas.addEventListener('touchmove', move, { passive: true });
    canvas.addEventListener('mouseleave', () => setHover(null));
  }

  function setHover(idx) {
    if (idx === hoverIdx) { if (idx != null) positionTip(); return; }
    hoverIdx = idx;
    [priceChart, sentChart].forEach((c) => {
      if (!c) return;
      c.$hover = idx;
      c.update('none');
    });
    if (idx == null) {
      $('#tip').hidden = true;
      return;
    }
    renderTip(idx);
    positionTip();
  }

  function positionTip() {
    const tip = $('#tip');
    if (hoverIdx == null) { tip.hidden = true; return; }
    const stack = $('#chartStack').getBoundingClientRect();
    tip.hidden = false;
    const w = tip.offsetWidth || 180;
    const h = tip.offsetHeight || 120;
    let left = pointer.x + 14;
    if (left + w > stack.width - 4) left = pointer.x - w - 14;
    let top = pointer.y;
    top = clamp(top, h / 2 + 4, stack.height - h / 2 - 4);
    tip.style.left = `${Math.max(4, left)}px`;
    tip.style.top = `${top}px`;
  }

  function renderTip(idx) {
    const date = AXIS[idx];
    if (!date) return;
    const tip = $('#tip');
    const rows = [];

    // 가격
    const pds = priceChart ? priceChart.data.datasets : [];
    for (let i = 0; i < pds.length; i++) {
      const ds = pds[i];
      if (ds.isBaseline) continue;
      const v = ds.data[idx];
      if (v == null) continue;
      rows.push(`<div class="row"><span>${ds.label}</span><b>${state.mode === 'pct' ? fmtPct(v) : fmtRaw(v, ds.label)}</b></div>`);
    }

    // 센티먼트
    const sentRow = activeRows().find((r) => r.date === date);
    const g = GAUGES.find((x) => x.key === state.gauge);
    if (sentRow && sentRow[g.key] != null) {
      rows.push(`<div class="row"><span>${g.label} 지수</span><b>${sentRow[g.key].toFixed(1)}</b></div>`);
      if (sentRow.sample_count != null) {
        rows.push(`<div class="row"><span>댓글 표본</span><b>${sentRow.sample_count}건</b></div>`);
      }
      if (sentRow.volume_flag) rows.push('<div class="flag">⚡ 댓글량 급증일</div>');
    }

    if (!rows.length) { tip.hidden = true; return; }
    tip.innerHTML = `<div class="tip-date">${ymd(date)}</div>${rows.join('')}`;
  }

  const fmtPct = (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)}%`;
  function fmtRaw(v, label) {
    if (label === 'BTC') return `$${Math.round(v).toLocaleString('en-US')}`;
    if (label === 'KOSPI') return v.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  /* ───────────────────────── 전체 렌더 ───────────────────────── */
  function refresh() {
    if (!PRICES) return;
    AXIS = buildAxis();
    paintZones();
    renderGauges();
    renderBanner();
    renderStatus();
    renderCharts();
  }

  /* ───────────────────────── 이벤트 ───────────────────────── */
  function wireControls() {
    $('#periodSeg').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-period]');
      if (!b) return;
      state.period = Number(b.dataset.period);
      [...$('#periodSeg').children].forEach((c) => c.classList.toggle('active', c === b));
      refresh();
    });

    $('#priceModeSeg').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-mode]');
      if (!b) return;
      state.mode = b.dataset.mode;
      if (state.mode === 'raw' && state.assets.length > 1) state.assets = [state.assets[0]];
      [...$('#priceModeSeg').children].forEach((c) => c.classList.toggle('active', c === b));
      syncChips();
      refresh();
    });

    $('#bl2080').addEventListener('change', (e) => { state.bl2080 = e.target.checked; refresh(); });
    $('#bl1090').addEventListener('change', (e) => { state.bl1090 = e.target.checked; refresh(); });

    const toggleExample = () => {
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
      refresh();
    });

    window.addEventListener('resize', () => {
      if (priceChart) priceChart.resize();
      if (sentChart) sentChart.resize();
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

    if (typeof Chart === 'undefined') {
      $('#bannerTitle').textContent = '차트 라이브러리를 불러오지 못했습니다';
      $('#bannerText').textContent = '네트워크에서 Chart.js CDN 접근이 차단된 것 같습니다. 새로고침하거나 다른 네트워크에서 열어보세요.';
      return;
    }

    EXAMPLE = makeExample();
    buildChips();

    if (hasReal()) {
      state.example = false;
      $('#exampleBtn2').hidden = true;
    }

    refresh();
  }

  boot();
})();
