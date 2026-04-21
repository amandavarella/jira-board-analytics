import { useState, useEffect, useCallback, useRef } from 'react';
import { Loader2, AlertCircle, RefreshCw, Download, BarChart3, Layers } from 'lucide-react';
import { runMonteCarlo, fmtDate, fmtDateShort, daysBetween } from './forecast-engine';

// ── Constants ────────────────────────────────────────────────────────────────

const LOOKBACK_PRESETS = [
  { label: '4 weeks',  days: 28  },
  { label: '8 weeks',  days: 56  },
  { label: '12 weeks', days: 84  },
  { label: '26 weeks', days: 182 },
];

const TRIAL_PRESETS = [
  { label: '1k',  value: 1_000  },
  { label: '10k', value: 10_000 },
  { label: '50k', value: 50_000 },
];

const SCOPE_PRESETS = [0, 10, 20, 30];

const P_COLORS = { p50: '#3A7BD5', p85: '#DC6B18', p95: '#DC2626' };
const P_LABELS = { p50: '50%', p85: '85%', p95: '95%' };

// ── SVG histogram ─────────────────────────────────────────────────────────────

const VW = 900, VH = 340;
const M  = { top: 44, right: 28, bottom: 62, left: 62 };
const CW = VW - M.left - M.right;  // 810
const CH = VH - M.top  - M.bottom; // 234

function Histogram({ bins, p50, p85, p95, trials }) {
  const [hovered, setHovered] = useState(null); // { x, y, date, count, cumPct }

  if (!bins || bins.length === 0) return null;

  const minDate = new Date(bins[0].date);
  const maxDate = new Date(bins[bins.length - 1].date);
  const totalDays = Math.max(1, daysBetween(minDate, maxDate));

  const barW = Math.max(2, CW / (totalDays + 1));

  function xOf(dateStr) {
    const d = new Date(dateStr);
    return M.left + (daysBetween(minDate, d) + 0.5) * barW;
  }

  const maxCount = Math.max(...bins.map(b => b.count));

  function yOf(count) {
    return M.top + CH - (count / maxCount) * CH;
  }

  // X axis ticks — aim for ~7–9 labels, scaled to forecast horizon
  const tickStep =
    totalDays <= 14   ? 2  :
    totalDays <= 42   ? 7  :
    totalDays <= 180  ? 14 :
    totalDays <= 365  ? 30 :
    Math.ceil(totalDays / 10);
  const xTicks = [];
  let prevYear = null;
  for (let i = 0; i <= totalDays; i += tickStep) {
    const d = new Date(minDate.getTime() + i * 86_400_000);
    const year = d.getFullYear();
    // Show the year on the first tick and whenever the year changes
    const label =
      prevYear !== year
        ? `${fmtDateShort(d)} ${year}`
        : fmtDateShort(d);
    xTicks.push({ x: M.left + (i + 0.5) * barW, label });
    prevYear = year;
  }

  // Y axis ticks — 5 levels
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map(f => ({
    y: M.top + CH - f * CH,
    label: Math.round(f * maxCount),
  }));

  // Percentile lines
  const percentiles = [
    { key: 'p50', date: p50 },
    { key: 'p85', date: p85 },
    { key: 'p95', date: p95 },
  ];

  // Cumulative counts for tooltip
  let cumulative = 0;
  const cumMap = new Map();
  for (const b of bins) {
    cumulative += b.count;
    cumMap.set(b.date, cumulative);
  }

  return (
    <div style={{ position: 'relative' }}>
      <svg
        viewBox={`0 0 ${VW} ${VH}`}
        style={{ width: '100%', height: 'auto', display: 'block' }}
      >
        {/* Gridlines + Y axis labels */}
        {yTicks.map(({ y, label }) => (
          <g key={label}>
            <line x1={M.left} y1={y} x2={M.left + CW} y2={y} stroke="#e2e8f0" strokeWidth={1} />
            <text x={M.left - 8} y={y + 4} textAnchor="end" fontSize={10} fill="#94a3b8">
              {label}
            </text>
          </g>
        ))}

        {/* Bars */}
        {bins.map(({ date, count }) => {
          const x   = xOf(date);
          const y   = yOf(count);
          const h   = M.top + CH - y;
          const cum = cumMap.get(date) ?? 0;
          const cumPct = ((cum / trials) * 100).toFixed(1);
          return (
            <rect
              key={date}
              x={x - barW / 2}
              y={y}
              width={Math.max(0, barW - 1)}
              height={Math.max(0, h)}
              fill="#93C5FD"
              opacity={0.9}
              style={{ cursor: 'crosshair' }}
              onMouseEnter={() => setHovered({ x, y: M.top, date, count, cumPct })}
              onMouseLeave={() => setHovered(null)}
            />
          );
        })}

        {/* Percentile dashed lines */}
        {percentiles.map(({ key, date }) => {
          const dateStr = date.toISOString().split('T')[0];
          const x = xOf(dateStr);
          const color = P_COLORS[key];
          return (
            <g key={key}>
              <line
                x1={x} y1={M.top}
                x2={x} y2={M.top + CH}
                stroke={color} strokeWidth={1.5} strokeDasharray="5,4"
              />
              <text
                x={x} y={M.top - 8}
                textAnchor="middle"
                fontSize={10} fontWeight="700" fill={color}
              >
                {P_LABELS[key]}
              </text>
            </g>
          );
        })}

        {/* X axis line + ticks */}
        <line x1={M.left} y1={M.top + CH} x2={M.left + CW} y2={M.top + CH} stroke="#cbd5e1" />
        {xTicks.map(({ x, label }) => (
          <g key={x}>
            <line x1={x} y1={M.top + CH} x2={x} y2={M.top + CH + 4} stroke="#cbd5e1" />
            <text x={x} y={M.top + CH + 17} textAnchor="middle" fontSize={10} fill="#64748b">
              {label}
            </text>
          </g>
        ))}

        {/* Y axis line */}
        <line x1={M.left} y1={M.top} x2={M.left} y2={M.top + CH} stroke="#cbd5e1" />

        {/* Y axis title */}
        <text
          x={14} y={M.top + CH / 2}
          textAnchor="middle" fontSize={10} fill="#94a3b8"
          transform={`rotate(-90, 14, ${M.top + CH / 2})`}
        >
          Frequency (Number of Trials)
        </text>

        {/* Hover tooltip inside SVG */}
        {hovered && (() => {
          const tx = Math.min(hovered.x + 8, VW - 140);
          const ty = 60;
          return (
            <g>
              <rect x={tx} y={ty} width={132} height={46} rx={4} fill="white" stroke="#e2e8f0" strokeWidth={1} filter="drop-shadow(0 2px 6px rgba(0,0,0,0.1))" />
              <text x={tx + 8} y={ty + 16} fontSize={11} fontWeight="700" fill="#1a202c">
                {fmtDate(new Date(hovered.date))}
              </text>
              <text x={tx + 8} y={ty + 30} fontSize={10} fill="#64748b">
                {hovered.count.toLocaleString()} trials
              </text>
              <text x={tx + 8} y={ty + 42} fontSize={10} fill="#64748b">
                Cumulative: {hovered.cumPct}%
              </text>
            </g>
          );
        })()}
      </svg>
    </div>
  );
}

// ── Weekly throughput trend (sparkline) ──────────────────────────────────────

function WeeklyTrend({ trend, lookbackDays }) {
  if (!trend || trend.length === 0) return null;

  const max = Math.max(1, ...trend.map(w => w.count));
  const lookbackWeeks = Math.round(lookbackDays / 7);
  // Mark the bars that are inside the active lookback window
  const inWindowFromIndex = Math.max(0, trend.length - lookbackWeeks);

  const total = trend.reduce((s, w) => s + w.count, 0);
  const inWindow = trend.slice(inWindowFromIndex).reduce((s, w) => s + w.count, 0);
  const recent4 = trend.slice(-4).reduce((s, w) => s + w.count, 0);

  return (
    <div className="forecast-trend-wrap">
      <div className="forecast-trend-header">
        <div>
          <div className="forecast-trend-title">Weekly throughput (last 12 weeks)</div>
          <div className="forecast-trend-sub">
            Bars inside the highlighted window are used for the simulation.
          </div>
        </div>
        <div className="forecast-trend-stats">
          <span><strong>{recent4}</strong> last 4 wks</span>
          <span><strong>{inWindow}</strong> in window ({lookbackWeeks} wks)</span>
          <span><strong>{total}</strong> last 12 wks</span>
        </div>
      </div>
      <div className="forecast-trend-bars">
        {trend.map((w, i) => {
          const inWindow = i >= inWindowFromIndex;
          const heightPct = (w.count / max) * 100;
          const start = new Date(w.weekStart);
          const label = start.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
          return (
            <div key={w.weekStart} className="forecast-trend-col">
              <div className="forecast-trend-count">{w.count}</div>
              <div className="forecast-trend-bar-track">
                <div
                  className="forecast-trend-bar"
                  style={{
                    height: `${Math.max(heightPct, w.count > 0 ? 4 : 0)}%`,
                    background: inWindow ? '#3A7BD5' : '#cbd5e1',
                  }}
                />
              </div>
              <div className="forecast-trend-week">{label}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Main Forecast component ───────────────────────────────────────────────────

export default function Forecast({ initiativeKey }) {
  const [lookbackDays, setLookbackDays] = useState(28);
  const [trials, setTrials]             = useState(10_000);
  const [scopeCreep, setScopeCreep]     = useState(0);

  const [fetching, setFetching]         = useState(false);
  const [fetchError, setFetchError]     = useState(null);
  const [forecastData, setForecastData] = useState(null);
  const [result, setResult]             = useState(null);

  // Track which initiative's data is currently shown so we can auto-refresh
  const lastInitiativeRef = useRef(null);

  const runForecast = useCallback(async (lbDays, trialCount, sc, initiative) => {
    const key = initiative ?? initiativeKey;
    if (!key) return;

    setFetching(true);
    setFetchError(null);
    try {
      const res  = await fetch(`/api/forecast-data?initiative=${encodeURIComponent(key)}&lookbackDays=${lbDays}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);

      setForecastData(data);
      lastInitiativeRef.current = key;

      if (data.remaining === 0) {
        setResult({ done: true });
        return;
      }

      const adjustedRemaining = Math.ceil(data.remaining * (1 + sc / 100));
      const mc = runMonteCarlo({
        completions: data.completions,
        lookbackDays: lbDays,
        remaining: adjustedRemaining,
        trials: trialCount,
        startDate: new Date(),
      });
      setResult(mc);
    } catch (err) {
      setFetchError(err.message);
    } finally {
      setFetching(false);
    }
  }, [initiativeKey]);

  // Auto-run when initiative changes or on first mount
  useEffect(() => {
    if (!initiativeKey) return;
    runForecast(lookbackDays, trials, scopeCreep, initiativeKey);
  }, [initiativeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  function handleRerun() {
    runForecast(lookbackDays, trials, scopeCreep);
  }

  function handleExportCsv() {
    if (!result?.bins) return;
    const rows = ['Date,Count', ...result.bins.map(b => `${b.date},${b.count}`)];
    const blob = new Blob([rows.join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `monte-carlo-${initiativeKey}-${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // ── No initiative selected ──
  if (!initiativeKey) {
    return (
      <div className="board-empty">
        <Layers size={40} color="#cbd5e1" strokeWidth={1.5} />
        <p className="board-empty-title">No initiative selected</p>
        <p className="board-empty-sub">Use the initiative picker above to get started</p>
      </div>
    );
  }

  const adjustedRemaining = forecastData
    ? Math.ceil(forecastData.remaining * (1 + scopeCreep / 100))
    : null;

  return (
    <div className="forecast">
      {/* ── Controls ── */}
      <div className="forecast-controls">
        <div className="fc-group">
          <span className="fc-label">Lookback</span>
          {LOOKBACK_PRESETS.map(p => (
            <button
              key={p.days}
              className={`fc-chip${lookbackDays === p.days ? ' fc-chip-active' : ''}`}
              onClick={() => setLookbackDays(p.days)}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="fc-group">
          <span className="fc-label">Trials</span>
          {TRIAL_PRESETS.map(p => (
            <button
              key={p.value}
              className={`fc-chip${trials === p.value ? ' fc-chip-active' : ''}`}
              onClick={() => setTrials(p.value)}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="fc-group">
          <span className="fc-label">Scope creep</span>
          {SCOPE_PRESETS.map(p => (
            <button
              key={p}
              className={`fc-chip${scopeCreep === p ? ' fc-chip-active' : ''}`}
              onClick={() => setScopeCreep(p)}
            >
              +{p}%
            </button>
          ))}
        </div>

        <button
          className="btn btn-refresh"
          onClick={handleRerun}
          disabled={fetching}
        >
          {fetching
            ? <Loader2 size={12} className="spinner" />
            : <RefreshCw size={12} />}
          {fetching ? 'Running…' : 'Re-run'}
        </button>
      </div>

      {/* ── Loading spinner (first run) ── */}
      {fetching && !result && (
        <div className="loading" style={{ minHeight: 300 }}>
          <Loader2 size={36} className="spinner" />
          <span>Running {trials.toLocaleString()} simulations…</span>
        </div>
      )}

      {/* ── Error ── */}
      {fetchError && (
        <div className="error-container" style={{ minHeight: 220 }}>
          <AlertCircle size={36} color="var(--danger)" />
          <p className="error-message">{fetchError}</p>
        </div>
      )}

      {/* ── Results ── */}
      {result && !fetching && (
        <>
          {result.done ? (
            <div className="board-empty">
              <BarChart3 size={40} color="#94a3b8" strokeWidth={1.5} />
              <p className="board-empty-title">Initiative is complete</p>
              <p className="board-empty-sub">All grandchildren are Done — nothing to forecast.</p>
            </div>
          ) : result.error === 'no_throughput' ? (
            <div className="board-empty">
              <AlertCircle size={40} color="#f59e0b" />
              <p className="board-empty-title">Not enough historical data</p>
              <p className="board-empty-sub">
                No completed issues found in the last {lookbackDays} days.
                Try widening the lookback window.
              </p>
            </div>
          ) : (
            <>
              {/* ── Cap warning ── */}
              {result.cappedTrials > 0 && (() => {
                const cappedPct = (result.cappedTrials / result.trials) * 100;
                const severe = cappedPct >= 50;
                return (
                  <div
                    className="forecast-warning"
                    style={{
                      borderColor: severe ? '#fca5a5' : '#fcd34d',
                      background:  severe ? '#fef2f2' : '#fef3c7',
                      color:       severe ? '#991b1b' : '#92400e',
                    }}
                  >
                    <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                    <div>
                      <strong>
                        {severe
                          ? `Forecast unreliable — ${cappedPct.toFixed(0)}% of simulations didn't finish within ${result.maxDays} days.`
                          : `${cappedPct.toFixed(1)}% of simulations didn't finish within ${result.maxDays} days.`}
                      </strong>
                      <div style={{ marginTop: 4, fontWeight: 400 }}>
                        Throughput is too low for the remaining work — only{' '}
                        <strong>{(result.avgThroughput * 7).toFixed(1)} issues/week</strong>{' '}
                        over the last {lookbackDays} days. At this rate,{' '}
                        {adjustedRemaining} issues would take roughly{' '}
                        <strong>
                          {Math.round(adjustedRemaining / result.avgThroughput)} days
                        </strong>{' '}
                        ({(adjustedRemaining / result.avgThroughput / 30).toFixed(1)} months).
                        Widen the lookback window if recent throughput is higher,
                        or reduce scope.
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* ── Summary chips ── */}
              <div className="forecast-summary">
                {forecastData && (
                  <div className="fs-chip fs-chip-neutral">
                    <span className="fs-chip-label">Remaining</span>
                    <span className="fs-chip-value">
                      {adjustedRemaining} issues
                      {scopeCreep > 0 && (
                        <span className="fs-chip-sub"> (+{scopeCreep}% scope)</span>
                      )}
                    </span>
                    {forecastData.totalIssues != null && (
                      <span className="fs-chip-sub">
                        of {forecastData.totalIssues} total
                      </span>
                    )}
                  </div>
                )}

                {[
                  { key: 'p50', label: 'P50', date: result.p50 },
                  { key: 'p85', label: 'P85', date: result.p85 },
                  { key: 'p95', label: 'P95', date: result.p95 },
                ].map(({ key, label, date }) => (
                  <div
                    key={key}
                    className="fs-chip"
                    style={{
                      borderColor: P_COLORS[key] + '55',
                      background:  P_COLORS[key] + '12',
                    }}
                  >
                    <span className="fs-chip-label" style={{ color: P_COLORS[key] }}>
                      {label} ({P_LABELS[key]})
                    </span>
                    <span className="fs-chip-value">{fmtDate(date)}</span>
                  </div>
                ))}

                {result.avgThroughput != null && (
                  <div className="fs-chip fs-chip-neutral">
                    <span className="fs-chip-label">Avg throughput</span>
                    <span className="fs-chip-value">
                      {(result.avgThroughput * 7).toFixed(1)}/wk
                    </span>
                    <span className="fs-chip-sub">
                      {result.avgThroughput.toFixed(2)}/day
                    </span>
                  </div>
                )}

                {forecastData && (
                  <div className="fs-chip fs-chip-neutral">
                    <span className="fs-chip-label">Completed (lookback)</span>
                    <span className="fs-chip-value">{forecastData.completions.length} issues</span>
                    <span className="fs-chip-sub">in {lookbackDays} days</span>
                  </div>
                )}
              </div>

              {/* ── Weekly throughput trend ── */}
              {forecastData?.weeklyTrend?.length > 0 && (
                <WeeklyTrend
                  trend={forecastData.weeklyTrend}
                  lookbackDays={lookbackDays}
                />
              )}

              {/* ── Chart ── */}
              <div className="forecast-chart-wrap">
                <div className="forecast-chart-title">
                  Monte Carlo: Delivery Date
                  <span className="forecast-chart-dot">●</span>
                </div>

                <Histogram
                  bins={result.bins}
                  p50={result.p50}
                  p85={result.p85}
                  p95={result.p95}
                  trials={trials}
                />

                <div className="forecast-chart-legend">
                  {(['p50', 'p85', 'p95']).map(key => (
                    <span key={key} className="forecast-legend-item">
                      <span
                        className="forecast-legend-dash"
                        style={{ background: P_COLORS[key] }}
                      />
                      <span style={{ color: P_COLORS[key], fontWeight: 700 }}>
                        {P_LABELS[key]}
                      </span>
                      {' '}— {P_LABELS[key].replace('%', '')}% of trials finish by this date
                    </span>
                  ))}
                </div>
              </div>

              {/* ── Footer ── */}
              <div className="forecast-footer">
                <span className="forecast-footer-meta">
                  {trials.toLocaleString()} trials · {lookbackDays}-day lookback
                  {forecastData && ` · as of ${forecastData.asOf}`}
                </span>
                <button className="btn btn-export" onClick={handleExportCsv}>
                  <Download size={12} /> Export CSV
                </button>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
