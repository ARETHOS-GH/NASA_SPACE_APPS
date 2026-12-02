/*
 * config.js — shared settings and helpers for visualization.html.
 */
(function () {
  'use strict';

  const DEFAULT_API_HOST = window.location.port === '8000' || window.location.port === '' ? '' : 'http://localhost:8000';

  const CONFIG = {
    API_BASE: DEFAULT_API_HOST,
    endpoints: { ozone: '/api/ozone', grid: '/api/ozone/grid', chat: '/api/chat' },
    timeoutMs: 10000,
  };

  // The dataset in data.js covers these three areas and no others.
  const REGION_KEYS = { 'All Ghana': 'ghana', 'Northern Ghana': 'north', 'Southern Ghana': 'south' };
  const REGION_NAMES = Object.keys(REGION_KEYS);
  const SAMPLE_UNIT = 'DU (Dobson Units)';
  const DATA_SOURCE = 'NASA Giovanni \u00b7 MERRA-2 monthly mean total column ozone (TO3)';

  // data.js defines START and REGIONS as globals and must load before this file.
  const DATA = (typeof REGIONS !== 'undefined') ? REGIONS : null;
  const DATA_START = (typeof START !== 'undefined') ? START : 1980;

  // Whole calendar years only: a year counts when all twelve months are present.
  function fullYearRange() {
    if (!DATA) return { first: DATA_START, last: DATA_START };
    const n = Math.min(...Object.values(DATA).map((r) => Math.floor(r.values.length / 12)));
    return { first: DATA_START, last: DATA_START + n - 1 };
  }
  const RANGE = fullYearRange();

  function annualMean(regionName, year) {
    const key = REGION_KEYS[regionName];
    if (!DATA || !key || !DATA[key]) return null;
    const i = (year - DATA_START) * 12;
    const months = DATA[key].values.slice(i, i + 12);
    if (months.length < 12) return null;
    return Math.round((months.reduce((a, b) => a + b, 0) / 12) * 10) / 10;
  }

  const state = { active: '2d', view2d: { status: 'loading' }, grid: { status: 'idle' } };

  function getSelection() {
    const params = new URLSearchParams(window.location.search);
    const year = (value, fallback) => {
      const y = Number(value);
      return Number.isInteger(y) && y >= RANGE.first && y <= RANGE.last ? y : fallback;
    };
    let start = year(params.get('start'), RANGE.first);
    let end = year(params.get('end'), RANGE.last);
    if (start > end) [start, end] = [end, start];
    const asked = params.get('region');
    const region = REGION_NAMES.includes(asked) ? asked : REGION_NAMES[0];
    return { region, start, end };
  }

  async function request(path, { method = 'GET', params, body, timeoutMs = CONFIG.timeoutMs, signal } = {}) {
    const url = new URL(CONFIG.API_BASE + path, window.location.href);
    if (params) Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort('timeout'), timeoutMs);
    if (signal) signal.addEventListener('abort', () => ctrl.abort('cancelled'), { once: true });
    try {
      const res = await fetch(url, {
        method,
        headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error('server responded ' + res.status);
      try { return await res.json(); } catch { throw new Error('server returned an unexpected response'); }
    } catch (err) {
      if (ctrl.signal.aborted) throw new Error(ctrl.signal.reason === 'cancelled' ? 'cancelled' : 'the request timed out');
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  function parseSeries(json) {
    const rows = json && Array.isArray(json.series) ? json.series : null;
    if (!rows) throw new Error('response had no "series" array');
    const series = rows
      .filter((r) => r && r.value != null)
      .map((r) => ({ year: Number(r.year), value: Number(r.value) }))
      .filter((r) => Number.isFinite(r.year) && Number.isFinite(r.value))
      .sort((a, b) => a.year - b.year);
    if (!series.length) throw new Error('no data returned for this region and period');
    return { series, unit: json.unit || 'DU', source: json.source || 'NASA Aura OMI/MLS' };
  }

  function parseGrid(json) {
    const years = json && Array.isArray(json.years) ? json.years.map(Number) : null;
    const regions = json && Array.isArray(json.regions) ? json.regions : null;
    if (!years || !years.length || !years.every(Number.isFinite) || !regions || !regions.length) {
      throw new Error('response had no valid "years" and "regions" arrays');
    }
    return {
      unit: json.unit || 'DU',
      source: json.source || 'NASA Earth Observations',
      years,
      regions: regions.map((r) => ({
        name: String(r.name),
        values: years.map((_, i) => {
          const v = r.values && r.values[i];
          return v == null || !Number.isFinite(Number(v)) ? null : Number(v);
        }),
      })),
    };
  }

  function pickYears(start, end, max) {
    const span = end - start + 1;
    if (span <= max) return Array.from({ length: span }, (_, i) => start + i);
    const out = [];
    for (let i = 0; i < max; i++) {
      const y = Math.round(start + (i * (end - start)) / (max - 1));
      if (out[out.length - 1] !== y) out.push(y);
    }
    return out;
  }

  // Annual means read straight from the NASA Giovanni series in data.js.
  // Years with an incomplete set of months are dropped rather than estimated.
  function sampleSeries(region, start, end) {
    return pickYears(start, end, 12)
      .map((year) => ({ year, value: annualMean(region, year) }))
      .filter((p) => p.value != null);
  }
  function sampleGrid(start, end) {
    const years = pickYears(start, end, 10);
    return {
      unit: SAMPLE_UNIT,
      source: DATA_SOURCE,
      years,
      regions: REGION_NAMES.map((name) => ({ name, values: years.map((y) => annualMean(name, y)) })),
    };
  }

  function niceTicks(min, max, target = 4) {
    if (min === max) { min -= 10; max += 10; }
    const rough = (max - min) / target;
    const p = Math.pow(10, Math.floor(Math.log10(rough)));
    const f = rough / p;
    const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
    const lo = Math.floor(min / step) * step;
    const hi = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(10));
    return ticks;
  }

  function setNotice(stateOrText) {
    const el = document.getElementById('data-notice');
    if (!el) return;
    let text;
    if (typeof stateOrText === 'string') text = stateOrText;
    else if (!DATA) text = 'The dataset failed to load, so no observations are shown.';
    else if (stateOrText && stateOrText.status === 'loading') text = 'Reading the dataset\u2026';
    else if (stateOrText && stateOrText.status === 'error') text = 'No observations for this selection.';
    else text = 'Source: ' + DATA_SOURCE + '. Annual means over whole calendar years only, '
                + RANGE.first + '\u2013' + RANGE.last + '.';
    el.textContent = text;
    el.hidden = false;
  }

  window.TROPOS = {
    CONFIG, REGION_NAMES, REGION_KEYS, SAMPLE_UNIT, DATA_SOURCE, RANGE, state,
    annualMean,
    getSelection, request, parseSeries, parseGrid,
    sampleSeries, sampleGrid, niceTicks, setNotice,
  };
})();