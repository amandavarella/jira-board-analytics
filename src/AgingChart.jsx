import { useState, useEffect, useRef, useCallback } from 'react';
import { RefreshCw, Download, X, Loader2, AlertCircle } from 'lucide-react';

// ── Constants ──────────────────────────────────────────────────────────────

const LOOKBACK_OPTIONS = [
  { label: '4 weeks',  days: 28  },
  { label: '8 weeks',  days: 56  },
  { label: '12 weeks', days: 84  },
  { label: '26 weeks', days: 182 },
];

const BAND_COLORS = [
  'rgba(34,  197, 94,  0.13)',  // green  — ≤ p50
  'rgba(250, 204, 21,  0.18)',  // yellow — p50–p85
  'rgba(249, 115, 22,  0.18)',  // orange — p85–p95
  'rgba(239, 68,  68,  0.18)',  // red    — > p95
];

const PCTILE_COLORS = {
  p50: '#22c55e',
  p85: '#f59e0b',
  p95: '#ef4444',
};

const DOT_COLORS = {
  green:  '#22c55e',
  yellow: '#eab308',
  orange: '#f97316',
  red:    '#ef4444',
};

// SVG coordinate system
const SVG_W = 920;
const SVG_H = 520;
const PAD   = { top: 28, right: 64, bottom: 48, left: 60 };
const PLOT_W = SVG_W - PAD.left - PAD.right;
const PLOT_H = SVG_H - PAD.top  - PAD.bottom;

// ── Pure helpers ───────────────────────────────────────────────────────────

const DOT_R = 6; // primary dot radius in SVG units

/**
 * Beeswarm layout: for each column, place dots so they never overlap.
 * yForItem(item) returns the Y pixel — handles per-column piecewise scales.
 */
function computeBeeswarm(items, colXCenterFn, colW, yForItem, getColPct) {
  const placed = [];

  const sorted = [...items].sort((a, b) => a.totalAgeDays - b.totalAgeDays);

  for (const item of sorted) {
    const baseX   = colXCenterFn(item.status);
    const cy      = yForItem(item);
    const color   = dotColor(item.totalAgeDays, getColPct(item.status));
    const minDist = DOT_R * 2.4;
    const step    = DOT_R * 2.4;
    const maxOff  = colW * 0.44;

    let cx = baseX;
    outer: for (let s = 0; s <= 30; s++) {
      const candidates = s === 0 ? [baseX] : [baseX - s * step, baseX + s * step];
      for (const cx_try of candidates) {
        if (Math.abs(cx_try - baseX) > maxOff) continue;
        const overlaps = placed.some(p => Math.hypot(cx_try - p.cx, cy - p.cy) < minDist);
        if (!overlaps) { cx = cx_try; break outer; }
      }
    }

    placed.push({ cx, cy, item, color });
  }
  return placed;
}

function dotColor(totalAge, pct) {
  if (totalAge > pct.p95) return DOT_COLORS.red;
  if (totalAge > pct.p85) return DOT_COLORS.orange;
  if (totalAge > pct.p50) return DOT_COLORS.yellow;
  return DOT_COLORS.green;
}

/**
 * Compute the per-column "top of plot" value (in days) so any item fits and
 * the p95 line sits at exactly 25% from the top regardless of outliers.
 */
function topForColumn(colPct, colMaxItemAge) {
  const headroomFromP95 = colPct.p95 > 0 ? colPct.p95 * (4 / 3) : 0;
  return Math.max(headroomFromP95, colMaxItemAge * 1.05, 5);
}

/**
 * Piecewise-linear scale: 0→bottom, p50→75%, p85→50%, p95→25%, top→top.
 * Each band occupies an equal vertical quarter of the plot height.
 */
function makeYScale(colPct, colTop, plotTop, plotH) {
  const breakpoints = [
    { v: 0,         f: 1.00 },
    { v: colPct.p50, f: 0.75 },
    { v: colPct.p85, f: 0.50 },
    { v: colPct.p95, f: 0.25 },
    { v: colTop,     f: 0.00 },
  ];
  // Guard against zero-width segments by deduplicating identical break values.
  // If two consecutive break values are equal, collapse them to share a single fraction.
  return (days) => {
    if (days <= 0) return plotTop + plotH;
    for (let i = 0; i < breakpoints.length - 1; i++) {
      const a = breakpoints[i];
      const b = breakpoints[i + 1];
      if (b.v <= a.v) continue;       // skip degenerate segment
      if (days <= b.v) {
        const t    = (days - a.v) / (b.v - a.v);
        const frac = a.f + (b.f - a.f) * t;
        return plotTop + plotH * frac;
      }
    }
    return plotTop; // overflow above all breakpoints
  };
}

// ── Sub-components ─────────────────────────────────────────────────────────

const MONTH_ABBR = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function Sparkline({ values, dates, color = '#3b82f6', w = 180, h = 58 }) {
  if (!values || values.length < 2) return <div style={{ width: w, height: h }} />;

  const AXIS_H  = 16;
  const PAD_L   = 2;
  const PAD_R   = 2;
  const plotH   = h - AXIS_H;
  const plotW   = w - PAD_L - PAD_R;
  const MIN_GAP = 32; // minimum px between adjacent month labels
  const LABEL_W = 14; // approximate half-width of a 3-char label at 8px

  const min   = Math.min(...values);
  const max   = Math.max(...values);
  const range = max === min ? 1 : max - min;

  const xOf = (i) => PAD_L + (i / (values.length - 1)) * plotW;
  const yOf = (v) => (plotH - 5) - ((v - min) / range) * (plotH - 10) + 2;

  const pts = values.map((v, i) => `${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`).join(' ');

  // Collect month-change positions, then filter to avoid clipping and crowding
  const rawTicks = [];
  if (dates && dates.length === values.length) {
    let lastMonth = null;
    dates.forEach((d, i) => {
      const m = new Date(d).getUTCMonth();
      if (m !== lastMonth) {
        rawTicks.push({ x: xOf(i), label: MONTH_ABBR[m] });
        lastMonth = m;
      }
    });
  }

  // Remove ticks too close to the right edge, then enforce MIN_GAP from the left
  const monthTicks = [];
  let lastX = -Infinity;
  for (const tick of rawTicks) {
    if (tick.x + LABEL_W > w - 2) continue;   // would clip on right
    if (tick.x - lastX < MIN_GAP) continue;    // too close to previous label
    monthTicks.push(tick);
    lastX = tick.x;
  }

  // Choose text-anchor per label: "start" near left edge, "end" near right, else "middle"
  const anchor = (x) =>
    x < LABEL_W + 4    ? 'start' :
    x > w - LABEL_W - 4 ? 'end'  : 'middle';

  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ display: 'block' }}>
      {/* Baseline */}
      <line x1={PAD_L} y1={plotH} x2={w - PAD_R} y2={plotH} stroke="#e2e8f0" strokeWidth={0.6} />

      {/* Month ticks + labels */}
      {monthTicks.map(({ x, label }) => (
        <g key={`${label}-${x}`}>
          <line x1={x} y1={plotH} x2={x} y2={plotH + 4} stroke="#cbd5e1" strokeWidth={0.8} />
          <text
            x={x} y={h - 2}
            textAnchor={anchor(x)}
            fontSize={9} fill="#94a3b8" fontWeight={500}
          >
            {label}
          </text>
        </g>
      ))}

      {/* Sparkline */}
      <polyline points={pts} fill="none" stroke={color} strokeWidth={1.6} strokeLinejoin="round" />
    </svg>
  );
}

function Widget({ title, subtitle, values, dates, color, onClose }) {
  return (
    <div className="aging-widget">
      <div className="aging-widget-header">
        <span className="aging-widget-title">{title}</span>
        <button className="aging-widget-close" onClick={onClose} title="Hide">
          <X size={11} />
        </button>
      </div>
      <div className="aging-widget-subtitle">{subtitle}</div>
      <Sparkline values={values} dates={dates} color={color} />
    </div>
  );
}

// ── Main component ─────────────────────────────────────────────────────────

export default function AgingChart({ initiativeKey, jiraUrl }) {
  const [lookback, setLookback] = useState(28);
  const [data,    setData]    = useState(null);
  const [loading, setLoading] = useState(false);
  const [error,   setError]   = useState(null);
  // tooltip: { items: Item[], clientX, clientY } — can hold multiple nearby items
  const [tooltip,     setTooltip]     = useState(null);
  const [highlighted, setHighlighted] = useState(new Set());
  const [hidden,      setHidden]      = useState({ wip: false, avgAge: false });

  const svgRef          = useRef(null);
  const svgContainerRef = useRef(null);

  const load = useCallback(async (refresh = false) => {
    if (!initiativeKey) return;
    setLoading(true);
    setError(null);
    try {
      const url = `/api/aging?initiative=${encodeURIComponent(initiativeKey)}&lookback=${lookback}${refresh ? '&refresh=1' : ''}`;
      const res  = await fetch(url);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
      setData(json);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [initiativeKey, lookback]);

  useEffect(() => { load(false); }, [load]);

  function downloadCSV() {
    if (!data) return;
    const rows = [
      ['Key', 'Summary', 'Status', 'Total Age (days)', 'Time in Current Status (days)'],
      ...data.items.map(i => [
        i.key,
        `"${i.summary.replace(/"/g, '""')}"`,
        i.status,
        i.totalAgeDays.toFixed(1),
        i.statusAgeDays.toFixed(1),
      ]),
    ];
    const csv  = rows.map(r => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const a    = document.createElement('a');
    a.href     = URL.createObjectURL(blob);
    a.download = `aging-${initiativeKey}-${lookback}d-${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // ── Chart math ────────────────────────────────────────────────────────────

  const items              = data?.items                || [];
  const pct                = data?.percentiles          || { p50: 0, p85: 0, p95: 0 };
  const perColumnPctRaw    = data?.perColumnPercentiles || {};
  const columns            = data?.columns              || [];
  const series             = data?.series               || { dates: [], wip: [], avgAge: [] };

  // Per-column percentile lookup (case-insensitive), falls back to global pct
  const getColPct = (status) => {
    const key = Object.keys(perColumnPctRaw).find(
      k => k.toLowerCase() === (status || '').toLowerCase(),
    );
    return key ? perColumnPctRaw[key] : pct;
  };

  // Per-column max age in current data → controls the "top" of each column's scale
  const maxAgeInColumn = (status) => {
    const lc = status.toLowerCase();
    let m = 0;
    for (const i of items) {
      if (i.status.toLowerCase() === lc && i.totalAgeDays > m) m = i.totalAgeDays;
    }
    return m;
  };

  const colW = PLOT_W / Math.max(columns.length, 1);

  // Build per-column piecewise scales — bands always occupy equal quarters
  const colScales = {};
  for (const col of columns) {
    const cp   = getColPct(col);
    const top  = topForColumn(cp, maxAgeInColumn(col));
    colScales[col] = {
      cp,
      top,
      yScale: makeYScale(cp, top, PAD.top, PLOT_H),
    };
  }
  const getColScale = (status) => {
    const key = Object.keys(colScales).find(
      k => k.toLowerCase() === (status || '').toLowerCase(),
    );
    return colScales[key] || null;
  };
  const yForItem = (item) => {
    const s = getColScale(item.status);
    return s ? s.yScale(item.totalAgeDays) : PAD.top + PLOT_H;
  };

  // Case-insensitive lookup so "In Progress" matches "IN PROGRESS" etc.
  const colXCenter = (status) => {
    const idx = columns.findIndex(c => c.toLowerCase() === (status || '').toLowerCase());
    if (idx < 0) return PAD.left + PLOT_W / 2;
    return PAD.left + (idx + 0.5) * colW;
  };

  // Fixed fractional Y positions of the band boundaries (same in every column)
  const bandFracs = [1.00, 0.75, 0.50, 0.25, 0.00]; // 0d, p50, p85, p95, top
  const yAtFrac   = (f) => PAD.top + PLOT_H * f;

  // ── Beeswarm dot positions — no overlaps guaranteed ──────────────────────────

  const dotPositions = computeBeeswarm(items, colXCenter, colW, yForItem, getColPct);

  // ── Proximity hover on the SVG ─────────────────────────────────────────────

  const HIT_RADIUS = 14; // SVG logical px — generous so overlapping dots are all caught

  function toSvgCoords(e) {
    const svg = svgRef.current;
    if (!svg) return null;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    return pt.matrixTransform(svg.getScreenCTM().inverse());
  }

  function handleSvgMove(e) {
    const pt = toSvgCoords(e);
    if (!pt) return;

    const nearby = dotPositions.filter(({ cx, cy }) =>
      Math.hypot(pt.x - cx, pt.y - cy) <= HIT_RADIUS
    );

    if (nearby.length === 0) {
      setTooltip(null);
      setHighlighted(new Set());
    } else {
      setTooltip({ items: nearby.map(d => d.item), clientX: e.clientX, clientY: e.clientY });
      setHighlighted(new Set(nearby.map(d => d.item.key)));
    }
  }

  function handleSvgClick(e) {
    const pt = toSvgCoords(e);
    if (!pt) return;
    const nearby = dotPositions.filter(({ cx, cy }) =>
      Math.hypot(pt.x - cx, pt.y - cy) <= HIT_RADIUS
    );
    // With beeswarm there should never be more than one, but handle it gracefully
    nearby.forEach(d => window.open(`${jiraUrl}${d.item.key}`, '_blank'));
  }

  // ── Render ────────────────────────────────────────────────────────────────

  if (!initiativeKey) return null;

  return (
    <div className="aging-wrap">

      {/* ── Toolbar ── */}
      <div className="aging-header">
        <div className="aging-header-left">
          <span className="aging-title">Aging Chart</span>
          {data && !loading && (
            <span className="aging-meta">
              {items.length} in-flight &middot; baseline {data.baselineSampleSize} completed &middot; team: {data.teamName || data.projectKey} &middot; {new Date(data.asOf).toLocaleString()}
            </span>
          )}
        </div>
        <div className="aging-header-right">
          <div className="lookback-bar">
            <span className="lookback-label">LOOKBACK</span>
            {LOOKBACK_OPTIONS.map(opt => (
              <button
                key={opt.days}
                className={`lookback-btn${lookback === opt.days ? ' lookback-active' : ''}`}
                onClick={() => setLookback(opt.days)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button className="btn btn-refresh" onClick={() => load(true)} disabled={loading}>
            {loading ? <Loader2 size={12} className="spinner" /> : <RefreshCw size={12} />}
            {loading ? 'Loading…' : 'Refresh'}
          </button>
          <button className="btn btn-export" onClick={downloadCSV} disabled={!data || loading}>
            <Download size={12} /> Export
          </button>
        </div>
      </div>

      {/* ── States ── */}
      {loading && (
        <div className="loading">
          <Loader2 size={28} className="spinner" />
          <span>Loading aging data…</span>
        </div>
      )}

      {error && !loading && (
        <div className="error-container">
          <AlertCircle size={36} color="var(--danger)" />
          <p className="error-message">{error}</p>
          <button className="btn btn-refresh" onClick={() => load(true)}>
            <RefreshCw size={12} /> Retry
          </button>
        </div>
      )}

      {/* ── Chart ── */}
      {data && !loading && !error && (
        <div className="aging-chart-area" ref={svgContainerRef}>

          {/* Floating sparkline widgets */}
          <div className="aging-widgets">
            {!hidden.wip && (
              <Widget
                title="WIP"
                subtitle={`${series.wip[series.wip.length - 1] ?? 0} work items`}
                values={series.wip}
                dates={series.dates}
                color="#3b82f6"
                onClose={() => setHidden(h => ({ ...h, wip: true }))}
              />
            )}
            {!hidden.avgAge && (
              <Widget
                title="WIP Average Age"
                subtitle={`${series.avgAge[series.avgAge.length - 1]?.toFixed(1) ?? '—'}d avg`}
                values={series.avgAge}
                dates={series.dates}
                color="#8b5cf6"
                onClose={() => setHidden(h => ({ ...h, avgAge: true }))}
              />
            )}
          </div>

          {/* SVG scatter */}
          <svg
            ref={svgRef}
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            style={{ width: '100%', height: SVG_H, display: 'block', cursor: 'crosshair' }}
            onMouseMove={handleSvgMove}
            onMouseLeave={() => { setTooltip(null); setHighlighted(new Set()); }}
            onClick={handleSvgClick}
          >
            {/* Per-column background bands — each band = equal vertical quarter */}
            {columns.map((col, ci) => {
              const x = PAD.left + ci * colW;
              return [0, 1, 2, 3].map(bi => {
                const y1 = yAtFrac(bandFracs[bi + 1]); // top of band
                const y2 = yAtFrac(bandFracs[bi]);     // bottom of band
                return (
                  <rect
                    key={`band-${ci}-${bi}`}
                    x={x} y={y1}
                    width={colW} height={Math.max(0, y2 - y1)}
                    fill={BAND_COLORS[bi]}
                  />
                );
              });
            })}

            {/* Horizontal white grid lines at the percentile boundaries (equal quarters) */}
            {[0.75, 0.50, 0.25].map(f => (
              <line
                key={`grid-${f}`}
                x1={PAD.left} y1={yAtFrac(f)}
                x2={PAD.left + PLOT_W} y2={yAtFrac(f)}
                stroke="white" strokeWidth={1} strokeOpacity={0.6}
              />
            ))}

            {/* Vertical white column dividers */}
            {columns.map((_, i) => i > 0 && (
              <line
                key={i}
                x1={PAD.left + i * colW} y1={PAD.top}
                x2={PAD.left + i * colW} y2={PAD.top + PLOT_H}
                stroke="white" strokeWidth={1.5} strokeOpacity={0.7}
              />
            ))}

            {/* Percentile dashed lines (full-width) — bands are visually equal in every column */}
            {[
              { f: 0.75, color: PCTILE_COLORS.p50, label: '50%' },
              { f: 0.50, color: PCTILE_COLORS.p85, label: '85%' },
              { f: 0.25, color: PCTILE_COLORS.p95, label: '95%' },
            ].map(({ f, color, label }) => (
              <g key={label}>
                <line
                  x1={PAD.left} y1={yAtFrac(f)} x2={PAD.left + PLOT_W} y2={yAtFrac(f)}
                  stroke={color} strokeWidth={1.3} strokeDasharray="5 3"
                />
                <text
                  x={PAD.left + PLOT_W + 6} y={yAtFrac(f) + 4}
                  fill={color} fontSize={10} fontWeight={700}
                >
                  {label}
                </text>
              </g>
            ))}

            {/* Per-column day-value tick labels at each percentile + at 0 and top */}
            {columns.map((col, ci) => {
              const s = colScales[col];
              if (!s) return null;
              const xLeft = PAD.left + ci * colW + 4;
              const ticks = [
                { f: 1.00, val: 0,        muted: true },
                { f: 0.75, val: s.cp.p50, color: PCTILE_COLORS.p50 },
                { f: 0.50, val: s.cp.p85, color: PCTILE_COLORS.p85 },
                { f: 0.25, val: s.cp.p95, color: PCTILE_COLORS.p95 },
                { f: 0.00, val: s.top,    muted: true },
              ];
              return ticks.map(({ f, val, color, muted }) => (
                <text
                  key={`tick-${ci}-${f}`}
                  x={xLeft}
                  y={yAtFrac(f) + (f === 1 ? -3 : f === 0 ? 10 : -3)}
                  fill={muted ? '#94a3b8' : color}
                  fontSize={9} fontWeight={muted ? 400 : 600}
                >
                  {val.toFixed(val < 10 ? 1 : 0)}d
                </text>
              ));
            })}

            {/* Y-axis label */}
            <text
              x={14} y={PAD.top + PLOT_H / 2}
              transform={`rotate(-90, 14, ${PAD.top + PLOT_H / 2})`}
              textAnchor="middle" fill="#64748b" fontSize={11}
            >
              Percentile-scaled per column
            </text>

            {/* X-axis column labels */}
            {columns.map((col, i) => (
              <text
                key={col}
                x={PAD.left + (i + 0.5) * colW}
                y={SVG_H - 12}
                textAnchor="middle" fill="#374151" fontSize={12} fontWeight={500}
              >
                {col}
              </text>
            ))}

            {/* Axis border */}
            <line
              x1={PAD.left} y1={PAD.top} x2={PAD.left} y2={PAD.top + PLOT_H}
              stroke="#cbd5e1" strokeWidth={1}
            />
            <line
              x1={PAD.left} y1={PAD.top + PLOT_H} x2={PAD.left + PLOT_W} y2={PAD.top + PLOT_H}
              stroke="#cbd5e1" strokeWidth={1}
            />

            {/* One dot per issue at total age — no secondary dots, ever */}
            {dotPositions.map(({ item, cx, cy, color }) => {
              const isHighlighted = highlighted.has(item.key);
              const dimmed        = highlighted.size > 0 && !isHighlighted;

              return (
                <g key={item.key} opacity={dimmed ? 0.22 : 1}>
                  <circle
                    cx={cx} cy={cy}
                    r={isHighlighted ? DOT_R + 1.5 : DOT_R}
                    fill={color} fillOpacity={0.9}
                    stroke="white" strokeWidth={isHighlighted ? 2 : 1.2}
                  />
                </g>
              );
            })}

            {/* Empty state overlay */}
            {items.length === 0 && (
              <text
                x={PAD.left + PLOT_W / 2} y={PAD.top + PLOT_H / 2}
                textAnchor="middle" fill="#94a3b8" fontSize={14}
              >
                No in-progress items found
              </text>
            )}
          </svg>

          {/* Tooltip — fixed positioning, groups all nearby items */}
          {tooltip && (() => {
            const TIP_W = 256;
            const TIP_H = tooltip.items.length > 1 ? 80 + tooltip.items.length * 72 : 160;
            const GAP   = 14;
            const vw    = window.innerWidth;
            const vh    = window.innerHeight;
            const flipX = tooltip.clientX + GAP + TIP_W > vw - 8;
            const flipY = tooltip.clientY - 12 + TIP_H > vh - 8;
            return (
              <div
                className="aging-tooltip"
                style={{
                  position: 'fixed',
                  left:  flipX ? tooltip.clientX - GAP - TIP_W : tooltip.clientX + GAP,
                  top:   flipY ? tooltip.clientY - TIP_H       : tooltip.clientY - 12,
                  pointerEvents: 'none',
                  zIndex: 9999,
                }}
              >
                {tooltip.items.map((item, idx) => (
                  <div key={item.key}>
                    {idx > 0 && <div className="aging-tooltip-divider" />}
                    <div className="aging-tooltip-key">{item.key}</div>
                    <div className="aging-tooltip-summary">{item.summary}</div>
                    <div className="aging-tooltip-status">{item.status}</div>
                    <div className="aging-tooltip-row" style={{ marginTop: 4 }}>
                      <span>Total age</span>
                      <strong>{item.totalAgeDays.toFixed(1)}d</strong>
                    </div>
                    <div className="aging-tooltip-row">
                      <span>In {item.status}</span>
                      <strong>{item.statusAgeDays.toFixed(1)}d</strong>
                    </div>
                  </div>
                ))}
                <div className="aging-tooltip-hint">
                  {tooltip.items.length === 1
                    ? 'Click dot to open in Jira ↗'
                    : `${tooltip.items.length} items — click each dot individually`}
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* Legend */}
      {data && !loading && !error && (
        <div className="aging-legend">
          {[
            { color: DOT_COLORS.green,  label: '≤ p50' },
            { color: DOT_COLORS.yellow, label: 'p50 – p85' },
            { color: DOT_COLORS.orange, label: 'p85 – p95' },
            { color: DOT_COLORS.red,    label: '> p95' },
          ].map(({ color, label }) => (
            <span key={label} className="aging-legend-item">
              <span className="aging-legend-dot" style={{ background: color }} />
              {label}
            </span>
          ))}
          <span className="aging-legend-sep" />
          {/* Per-column percentile reference */}
          {columns.map(col => {
            const cp = getColPct(col);
            return (
              <span key={col} className="aging-legend-item" style={{ color: '#64748b', fontSize: 11 }}>
                <strong style={{ color: '#374151' }}>{col}:</strong>&nbsp;
                <span style={{ color: PCTILE_COLORS.p50 }}>p50 {cp.p50.toFixed(0)}d</span>&nbsp;·&nbsp;
                <span style={{ color: PCTILE_COLORS.p85 }}>p85 {cp.p85.toFixed(0)}d</span>&nbsp;·&nbsp;
                <span style={{ color: PCTILE_COLORS.p95 }}>p95 {cp.p95.toFixed(0)}d</span>
              </span>
            );
          })}
          <span className="aging-legend-sep" />
          <span className="aging-legend-item" style={{ fontStyle: 'italic', color: '#64748b' }}>
            Y axis = total days in-progress · bands are per-status · hover for details
          </span>
          {data.baselineSampleSize === 0 && (
            <span className="aging-legend-item aging-legend-warn">
              ⚠ No baseline data — percentile bands not available for this lookback window
            </span>
          )}
        </div>
      )}
    </div>
  );
}
