/**
 * Throughput-based Monte Carlo simulation (Vacanti / Magennis style).
 *
 * Samples from a historical per-day throughput distribution (zero-throughput
 * days included) to produce a delivery-date probability distribution for
 * `remaining` items of work.
 */
export function runMonteCarlo({
  completions,    // [{ resolved: 'YYYY-MM-DD' }]
  lookbackDays,   // integer — length of the sampling window
  remaining,      // integer — items not yet Done
  trials = 10000,
  startDate = new Date(),
  maxDays = 1825, // 5-year safety cap so the cap rarely dominates
}) {
  if (remaining === 0) return { done: true };

  // Build per-day throughput array over the lookback window.
  // Zero-throughput days are kept so slow periods are sampled proportionally.
  const endMs = Date.now();
  const startMs = endMs - lookbackDays * 86_400_000;
  const throughput = new Array(lookbackDays).fill(0);

  for (const { resolved } of completions) {
    const dayIdx = Math.floor((new Date(resolved).getTime() - startMs) / 86_400_000);
    if (dayIdx >= 0 && dayIdx < lookbackDays) throughput[dayIdx]++;
  }

  const totalThroughput = throughput.reduce((s, v) => s + v, 0);
  if (totalThroughput === 0) return { error: 'no_throughput' };

  const n = throughput.length;
  const startTime = startDate.getTime();
  const samples = new Array(trials);
  let cappedTrials = 0;

  for (let t = 0; t < trials; t++) {
    let done = 0;
    let day = 0;
    while (done < remaining && day < maxDays) {
      done += throughput[Math.floor(Math.random() * n)];
      day++;
    }
    if (done < remaining) cappedTrials++;
    samples[t] = startTime + day * 86_400_000;
  }

  samples.sort((a, b) => a - b);

  const p50 = new Date(samples[Math.floor(trials * 0.50)]);
  const p85 = new Date(samples[Math.floor(trials * 0.85)]);
  const p95 = new Date(samples[Math.floor(trials * 0.95)]);

  // Bin by calendar day for the histogram
  const binsMap = new Map();
  for (const ms of samples) {
    const key = new Date(ms).toISOString().split('T')[0];
    binsMap.set(key, (binsMap.get(key) || 0) + 1);
  }
  const bins = [...binsMap.entries()]
    .map(([date, count]) => ({ date, count }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const avgThroughput = totalThroughput / lookbackDays;

  return { p50, p85, p95, bins, avgThroughput, trials, cappedTrials, maxDays };
}

/** Format a Date as "21 Apr 2027" — always include year so multi-year forecasts are unambiguous. */
export function fmtDate(d) {
  return d instanceof Date && !isNaN(d)
    ? d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })
    : '—';
}

/** Format a Date as "21 Apr" — for compact axis labels where the year is shown elsewhere. */
export function fmtDateShort(d) {
  return d instanceof Date && !isNaN(d)
    ? d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })
    : '—';
}

/** Days between two Date/ms values (rounded) */
export function daysBetween(a, b) {
  return Math.round((+b - +a) / 86_400_000);
}
