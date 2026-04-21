import express from 'express';
import cors from 'cors';
import { readFile, writeFile, mkdir, stat } from 'fs/promises';
import { existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
dotenv.config({ override: true });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');

const PORT = process.env.PORT || 3001;
const JIRA_URL = (process.env.JIRA_URL || '').replace(/\/$/, '');
const JIRA_USERNAME = process.env.JIRA_USERNAME;
const JIRA_API_TOKEN = process.env.JIRA_API_TOKEN;
const DEFAULT_INITIATIVE_KEY = process.env.INITIATIVE_KEY || 'IN-436';
const DEFAULT_PROJECT_KEY = process.env.PROJECT_KEY || 'PE';

// Workflow config (tunable via .env)
const IN_PROGRESS_STATUSES = (process.env.IN_PROGRESS_STATUSES || 'In Progress,In Review')
  .split(',').map(s => s.trim());
const DONE_STATUSES = (process.env.DONE_STATUSES || 'Done,Closed,Resolved')
  .split(',').map(s => s.trim());
const AGING_PERCENTILES = (process.env.AGING_PERCENTILES || '50,85,95')
  .split(',').map(Number);

// ── Per-initiative file paths ──

function boardFile(initiativeKey) {
  return path.join(DATA_DIR, `board-state-${initiativeKey}.json`);
}

function pendingFile(initiativeKey) {
  return path.join(DATA_DIR, `pending-changes-${initiativeKey}.json`);
}

// ── Jira helpers ──

function hasCredentials() {
  return !!(JIRA_USERNAME && JIRA_API_TOKEN);
}

function authHeaders() {
  const token = Buffer.from(`${JIRA_USERNAME}:${JIRA_API_TOKEN}`).toString('base64');
  return {
    Authorization: `Basic ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

async function jiraFetch(endpoint, opts = {}) {
  const url = `${JIRA_URL}${endpoint}`;
  console.log(`  → Jira ${opts.method || 'GET'} ${endpoint}`);
  let resp;
  try {
    resp = await fetch(url, { ...opts, headers: { ...authHeaders(), ...opts.headers } });
  } catch (err) {
    const cause = err.cause ? ` (${err.cause.message || err.cause.code || err.cause})` : '';
    console.error(`  ✗ Network error: ${err.message}${cause}`);
    throw new Error(`Cannot reach Jira at ${JIRA_URL}${cause}: ${err.message}`);
  }
  if (!resp.ok) {
    const body = await resp.text();
    console.error(`  ✗ Jira responded ${resp.status}: ${body.slice(0, 200)}`);
    throw new Error(`Jira ${resp.status}: ${body}`);
  }
  console.log(`  ✓ ${resp.status}`);
  return resp.status === 204 ? null : resp.json();
}

async function jiraSearchAll(
  jql,
  fields = ['summary', 'status', 'issuetype', 'parent', 'fixVersions'],
  { expand = [], maxResults = 100, limit = Infinity } = {},
) {
  const all = [];
  let nextPageToken = undefined;

  while (all.length < limit) {
    const body = { jql, fields, maxResults };
    if (nextPageToken) body.nextPageToken = nextPageToken;
    if (expand.length) body.expand = expand;

    const result = await jiraFetch('/rest/api/3/search/jql', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    all.push(...result.issues);
    if (!result.nextPageToken) break;
    nextPageToken = result.nextPageToken;
  }
  return all.slice(0, limit);
}

// ── Team field discovery (cached) ──

let _teamFieldId = undefined; // undefined = not looked up yet, null = not found

async function getTeamFieldId() {
  if (_teamFieldId !== undefined) return _teamFieldId;
  try {
    const fields = await jiraFetch('/rest/api/3/field');
    const found  = fields.find(f => f.name.toLowerCase() === 'team' && f.custom);
    _teamFieldId = found?.id || null;
    console.log(`  Team custom field ID: ${_teamFieldId}`);
  } catch {
    _teamFieldId = null;
  }
  return _teamFieldId;
}

/**
 * Returns { name, jqlClause } for the team on the given initiative.
 * Tries several JQL forms until one returns results, or falls back to null.
 */
async function getInitiativeTeam(initiativeKey) {
  const fieldId = await getTeamFieldId();
  if (!fieldId) return null;
  try {
    const issue = await jiraFetch(`/rest/api/3/issue/${initiativeKey}?fields=${fieldId}`);
    const val   = issue.fields[fieldId];
    if (!val) return null;

    const name    = val?.name || val?.title || val?.displayName || (typeof val === 'string' ? val : null);
    const teamId  = val?.id   || null;
    const fieldNum = fieldId.replace('customfield_', '');

    // Build candidate JQL clauses, most-specific first
    const candidates = [];
    if (teamId)  candidates.push(`cf[${fieldNum}] = "${teamId}"`);
    if (name)    candidates.push(`cf[${fieldNum}] = "${name}"`);
    if (name)    candidates.push(`team = "${name}"`);

    return { name, teamId, fieldId, fieldNum, candidates };
  } catch {
    return null;
  }
}

/**
 * Find the first JQL team-scope clause that actually returns ≥ 1 issue,
 * using a cheap probe query. Falls back to project scope.
 */
async function resolveTeamScope(projectKey, teamInfo, inProgList) {
  if (!teamInfo) return { scope: `project = ${projectKey}`, teamName: null };

  for (const clause of teamInfo.candidates) {
    try {
      const probe = await jiraSearchAll(
        `${clause} AND issuetype not in (Epic, Initiative) AND status in (${inProgList})`,
        ['key'],
        { maxResults: 1 },
      );
      if (probe.length > 0) {
        console.log(`  Team JQL resolved: ${clause}`);
        return { scope: clause, teamName: teamInfo.name };
      }
    } catch { /* try next */ }
  }

  console.log(`  ⚠ No team JQL matched — falling back to project = ${projectKey}`);
  return { scope: `project = ${projectKey}`, teamName: teamInfo.name };
}

// ── Aging / changelog helpers ──

/**
 * Fetch all changelog pages for a list of issue keys using the dedicated
 * /rest/api/3/issue/{key}/changelog endpoint (avoids the expand limitation
 * of the POST search endpoint).
 * Returns a Map<key, historyEntry[]> where each entry has { created, items[] }.
 */
async function fetchChangelogs(keys) {
  const map = new Map();
  await Promise.all(keys.map(async (key) => {
    const entries = [];
    let startAt = 0;
    while (true) {
      try {
        const result = await jiraFetch(`/rest/api/3/issue/${key}/changelog?maxResults=100&startAt=${startAt}`);
        entries.push(...(result.values || []));
        if (entries.length >= result.total) break;
        startAt += result.values.length;
      } catch {
        break;
      }
    }
    map.set(key, entries);
  }));
  return map;
}

/**
 * Extract sorted status transitions from a raw changelog values array
 * (as returned by /rest/api/3/issue/{key}/changelog).
 */
function statusTransitions(changelogValues) {
  const ts = [];
  for (const h of (changelogValues || [])) {
    for (const item of (h.items || [])) {
      if (item.field === 'status') {
        ts.push({ at: new Date(h.created), from: item.fromString, to: item.toString });
      }
    }
  }
  return ts.sort((a, b) => a.at - b.at);
}

/** For in-progress items: returns { firstStartedAt, currentStatusStartedAt, totalAgeDays, statusAgeDays } */
function computeItemAges(currentStatus, changelogValues) {
  const now = new Date();
  const ts = statusTransitions(changelogValues);
  const inProgSet = new Set(IN_PROGRESS_STATUSES.map(s => s.toLowerCase()));

  let firstStartedAt = null;
  let currentStatusStartedAt = null;

  for (const t of ts) {
    if (inProgSet.has(t.to.toLowerCase()) && firstStartedAt === null) firstStartedAt = t.at;
    if (t.to === currentStatus) currentStatusStartedAt = t.at;
  }

  return {
    firstStartedAt,
    currentStatusStartedAt,
    totalAgeDays:  firstStartedAt        ? (now - firstStartedAt) / 86400000 : 0,
    statusAgeDays: currentStatusStartedAt ? (now - currentStatusStartedAt) / 86400000 : 0,
  };
}

/** Returns true if a completed item ever transitioned INTO the given status (case-insensitive) */
function passedThroughStatus(changelogValues, status) {
  const lc = status.toLowerCase();
  return statusTransitions(changelogValues).some(t => (t.to || '').toLowerCase() === lc);
}

/**
 * For a completed item, returns its total age (days since first in-progress) at the moment
 * it last exited the given status. This gives per-column percentile baselines that reflect
 * how old items typically are when they leave each stage of the workflow.
 */
function computeAgeAtStatusExit(changelogValues, status) {
  const ts = statusTransitions(changelogValues);
  const inProgSet = new Set(IN_PROGRESS_STATUSES.map(s => s.toLowerCase()));
  const lc = status.toLowerCase();

  let firstStartedAt  = null;
  let lastExitFromStatus = null;

  for (const t of ts) {
    if (inProgSet.has((t.to || '').toLowerCase()) && firstStartedAt === null) {
      firstStartedAt = t.at;
    }
    if ((t.from || '').toLowerCase() === lc) {
      lastExitFromStatus = t.at;
    }
  }

  if (!firstStartedAt || !lastExitFromStatus || lastExitFromStatus <= firstStartedAt) return null;
  return (lastExitFromStatus - firstStartedAt) / 86400000;
}

/** For completed items: returns { firstStartedAt, completedAt, cycleDays } or null if unusable */
function computeCycleInfo(changelogValues) {
  const ts = statusTransitions(changelogValues);
  const inProgSet = new Set(IN_PROGRESS_STATUSES.map(s => s.toLowerCase()));
  const doneSet   = new Set(DONE_STATUSES.map(s => s.toLowerCase()));

  let firstStartedAt = null;
  let completedAt    = null;

  for (const t of ts) {
    if (inProgSet.has(t.to.toLowerCase()) && firstStartedAt === null) firstStartedAt = t.at;
    if (doneSet.has(t.to.toLowerCase())) completedAt = t.at;
  }

  if (!firstStartedAt || !completedAt || completedAt <= firstStartedAt) return null;
  return { firstStartedAt, completedAt, cycleDays: (completedAt - firstStartedAt) / 86400000 };
}

function quantile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/** Build a daily WIP + avg-age series over the lookback window */
function buildSeries(seriesItems, lookbackDays) {
  const now = new Date();
  const dates = [], wip = [], avgAge = [];

  for (let d = lookbackDays - 1; d >= 0; d--) {
    const dayEnd = new Date(now);
    dayEnd.setDate(dayEnd.getDate() - d);
    dayEnd.setHours(23, 59, 59, 999);

    const active = seriesItems.filter(
      item => item.firstStartedAt &&
              item.firstStartedAt <= dayEnd &&
              (!item.completedAt || item.completedAt > dayEnd),
    );

    const dayWip = active.length;
    const dayAvg = dayWip > 0
      ? active.reduce((s, i) => s + (dayEnd - i.firstStartedAt) / 86400000, 0) / dayWip
      : 0;

    dates.push(dayEnd.toISOString().split('T')[0]);
    wip.push(dayWip);
    avgAge.push(parseFloat(dayAvg.toFixed(1)));
  }
  return { dates, wip, avgAge };
}

async function testJiraConnection() {
  const resp = await fetch(`${JIRA_URL}/rest/api/3/myself`, {
    headers: authHeaders(),
  });
  if (!resp.ok) {
    const body = await resp.text();
    return { ok: false, status: resp.status, body };
  }
  const user = await resp.json();
  return { ok: true, displayName: user.displayName, email: user.emailAddress };
}

async function fetchBoardFromJira(initiativeKey) {
  const connTest = await testJiraConnection();
  if (!connTest.ok) {
    throw new Error(
      `Jira authentication failed (${connTest.status}). Check JIRA_USERNAME and JIRA_API_TOKEN in .env. ` +
      `Generate a token at https://id.atlassian.com/manage-profile/security/api-tokens`
    );
  }
  console.log(`  Authenticated as: ${connTest.displayName} (${connTest.email})`);

  let initiativeSummary = initiativeKey;
  let initiativeStatus = 'Unknown';
  try {
    const initiative = await jiraFetch(
      `/rest/api/3/issue/${initiativeKey}?fields=summary,status`
    );
    initiativeSummary = initiative.fields.summary;
    initiativeStatus = initiative.fields.status.name;
  } catch (err) {
    console.log(`  ⚠ Cannot access ${initiativeKey} directly (${err.message.slice(0, 80)})`);
  }

  const epicIssues = await jiraSearchAll(`parent = ${initiativeKey} ORDER BY rank ASC`);
  const epics = epicIssues.map(i => ({
    id: i.key,
    summary: i.fields.summary,
    status: i.fields.status.name,
  }));

  let stories = [];
  if (epics.length > 0) {
    const epicKeys = epics.map(e => e.id).join(', ');
    const storyIssues = await jiraSearchAll(
      `parent in (${epicKeys}) ORDER BY rank ASC`
    );
    stories = storyIssues.map(i => ({
      key: i.key,
      summary: i.fields.summary,
      status: i.fields.status.name,
      type: i.fields.issuetype.name,
      epicKey: i.fields.parent?.key || null,
      fixVersion: i.fields.fixVersions?.[0]?.name || null,
    }));
  }

  // Derive project key from first epic's key (e.g. "PE-123" → "PE"), fall back to env default
  const projectKey = epics.length > 0 ? epics[0].id.split('-')[0] : DEFAULT_PROJECT_KEY;

  let releases = [];
  try {
    const versions = await jiraFetch(`/rest/api/3/project/${projectKey}/versions`);
    releases = versions
      .filter(v => !v.archived)
      .sort((a, b) => (a.startDate || '').localeCompare(b.startDate || ''))
      .map(v => ({ name: v.name, startDate: v.startDate, releaseDate: v.releaseDate }));
  } catch (err) {
    console.log(`  ⚠ Could not fetch versions for project ${projectKey}: ${err.message.slice(0, 80)}`);
  }

  return {
    jiraUrl: JIRA_URL,
    initiative: {
      key: initiativeKey,
      summary: initiativeSummary,
      status: initiativeStatus,
    },
    epics,
    stories,
    releases,
    lastSynced: new Date().toISOString(),
  };
}

// ── File persistence ──

async function ensureDataDir() {
  if (!existsSync(DATA_DIR)) await mkdir(DATA_DIR, { recursive: true });
}

async function loadFile(filePath, fallback) {
  try {
    return JSON.parse(await readFile(filePath, 'utf-8'));
  } catch {
    return fallback;
  }
}

async function saveFile(filePath, data) {
  await ensureDataDir();
  await writeFile(filePath, JSON.stringify(data, null, 2));
}

// ── Express app ──

const app = express();
app.use(cors());
app.use(express.json());

function buildInitiativesJql(query) {
  // Always scope to project = "IN" so only Initiatives-project issues appear
  // ("IN" must be quoted in JQL since it's a reserved keyword)
  const base = `project = "IN" AND issuetype = Initiative AND statusCategory != Done`;
  if (!query) return `${base} ORDER BY updated DESC`;

  const safe = query.replace(/['"\\]/g, '').trim();
  const upper = safe.toUpperCase();
  const orClauses = [];

  // Exact key match: IN-436
  if (/^IN-\d+$/i.test(safe)) {
    orClauses.push(`key = "${upper}"`);
  }

  // Summary text search
  orClauses.push(`summary ~ "${safe}"`);

  return `${base} AND (${orClauses.join(' OR ')}) ORDER BY updated DESC`;
}

app.get('/api/initiatives', async (req, res) => {
  console.log('\n[GET /api/initiatives]');
  try {
    if (!hasCredentials()) {
      return res.status(503).json({
        error: 'Jira credentials not configured. Copy .env.example to .env and fill in your credentials.',
      });
    }
    const query = (req.query.query || '').trim();
    const jql = buildInitiativesJql(query);
    console.log(`  JQL: ${jql}`);
    const issues = await jiraSearchAll(jql, ['summary', 'status']);
    const initiatives = issues.slice(0, 100).map(i => ({
      key: i.key,
      summary: i.fields.summary,
      status: i.fields.status.name,
    }));
    console.log(`  ✓ Found ${initiatives.length} initiatives`);
    res.json(initiatives);
  } catch (err) {
    console.error(`  ✗ Error: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/board', async (req, res) => {
  const initiativeKey = req.query.initiative || DEFAULT_INITIATIVE_KEY;
  console.log(`\n[GET /api/board] initiative=${initiativeKey}`);
  try {
    let board = await loadFile(boardFile(initiativeKey), null);
    if (!board) {
      if (!hasCredentials()) {
        return res.status(503).json({
          error: 'No cached data found and Jira credentials are not configured. Copy .env.example to .env and fill in your credentials.',
        });
      }
      console.log('  No cache — fetching from Jira...');
      console.log(`  JIRA_URL=${JIRA_URL}  USER=${JIRA_USERNAME}  TOKEN=${JIRA_API_TOKEN ? JIRA_API_TOKEN.slice(0, 6) + '...' : '(empty)'}`);
      board = await fetchBoardFromJira(initiativeKey);
      await saveFile(boardFile(initiativeKey), board);
      console.log(`  ✓ Loaded ${board.epics.length} epics, ${board.stories.length} stories`);
    } else {
      console.log('  Serving from cache');
    }
    res.json(board);
  } catch (err) {
    console.error(`  ✗ Error: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/refresh', async (req, res) => {
  const initiativeKey = req.body.initiativeKey || DEFAULT_INITIATIVE_KEY;
  console.log(`\n[POST /api/refresh] initiative=${initiativeKey}`);
  try {
    if (!hasCredentials()) {
      return res.status(503).json({ error: 'Jira credentials not configured' });
    }
    const board = await fetchBoardFromJira(initiativeKey);
    await saveFile(boardFile(initiativeKey), board);
    await saveFile(pendingFile(initiativeKey), {});
    res.json(board);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/sync', async (req, res) => {
  const { changes, initiativeKey: initKey } = req.body;
  const initiativeKey = initKey || DEFAULT_INITIATIVE_KEY;
  console.log(`\n[POST /api/sync] initiative=${initiativeKey}`);
  try {
    if (!hasCredentials()) {
      return res.status(503).json({ error: 'Jira credentials not configured' });
    }

    const results = { success: [], failed: [] };

    for (const [issueKey, change] of Object.entries(changes)) {
      try {
        const fields = {};
        if (change.fixVersion !== undefined) {
          fields.fixVersions = change.fixVersion ? [{ name: change.fixVersion }] : [];
        }
        if (change.epicKey !== undefined) {
          fields.parent = { key: change.epicKey };
        }
        await jiraFetch(`/rest/api/3/issue/${issueKey}`, {
          method: 'PUT',
          body: JSON.stringify({ fields }),
        });
        results.success.push(issueKey);
      } catch (err) {
        results.failed.push({ key: issueKey, error: err.message });
      }
    }

    const board = await fetchBoardFromJira(initiativeKey);
    await saveFile(boardFile(initiativeKey), board);
    await saveFile(pendingFile(initiativeKey), {});
    res.json({ results, board });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/pending', async (req, res) => {
  const initiativeKey = req.query.initiative || DEFAULT_INITIATIVE_KEY;
  res.json(await loadFile(pendingFile(initiativeKey), {}));
});

app.post('/api/pending', async (req, res) => {
  const initiativeKey = req.query.initiative || DEFAULT_INITIATIVE_KEY;
  await saveFile(pendingFile(initiativeKey), req.body);
  res.json({ ok: true });
});

app.delete('/api/pending', async (req, res) => {
  const initiativeKey = req.query.initiative || DEFAULT_INITIATIVE_KEY;
  await saveFile(pendingFile(initiativeKey), {});
  res.json({ ok: true });
});

// ── Monte Carlo forecast data ──

const forecastCache = new Map(); // `${initiativeKey}:${lookbackDays}` → { data, expiresAt }
const FORECAST_TTL_MS = 5 * 60 * 1000;
const FORECAST_DONE_STATUSES = new Set(['Done', 'Closed', 'Resolved']);
const EXCLUDED_STATUSES = new Set(["Won't Do", 'Cancelled', 'Duplicate', 'Invalid']);

app.get('/api/forecast-data', async (req, res) => {
  const initiativeKey = req.query.initiative || DEFAULT_INITIATIVE_KEY;
  const lookbackDays = Math.max(1, Math.min(365, parseInt(req.query.lookbackDays, 10) || 28));
  console.log(`\n[GET /api/forecast-data] initiative=${initiativeKey} lookback=${lookbackDays}`);

  try {
    if (!hasCredentials()) {
      return res.status(503).json({ error: 'Jira credentials not configured' });
    }

    const cacheKey = `${initiativeKey}:${lookbackDays}`;
    const cached = forecastCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      console.log('  Serving forecast from cache');
      return res.json(cached.data);
    }

    // Always fetch fresh from Jira — cached board state can be stale and would
    // skew both the throughput and "remaining" inputs to the simulation.
    const epicSearch = await jiraSearchAll(
      `parent = ${initiativeKey} ORDER BY rank ASC`,
      ['summary', 'status']
    );
    const epicKeys = epicSearch.map(e => e.key);

    if (epicKeys.length === 0) {
      const empty = {
        asOf: new Date().toISOString().split('T')[0],
        lookbackDays,
        remaining: 0,
        totalIssues: 0,
        completions: [],
        levels: 0,
      };
      return res.json(empty);
    }

    // Walk the entire descendant tree of the initiative:
    //   epics → stories → sub-tasks → ...
    // We measure issues at every level below the initiative so sub-tasks
    // (when present) are counted in both throughput and remaining.
    const fields = ['status', 'issuetype', 'resolutiondate'];
    const seen = new Map(); // key → issue (dedup)
    let currentLevel = epicKeys;
    let depth = 0;
    while (currentLevel.length > 0 && depth < 10) {
      const chunkSize = 50; // Jira IN-clause limit
      const nextLevel = [];
      for (let i = 0; i < currentLevel.length; i += chunkSize) {
        const chunk = currentLevel.slice(i, i + chunkSize).join(', ');
        const children = await jiraSearchAll(`parent in (${chunk})`, fields);
        for (const c of children) {
          if (!seen.has(c.key)) {
            seen.set(c.key, c);
            nextLevel.push(c.key);
          }
        }
      }
      currentLevel = nextLevel;
      depth++;
    }

    const allDescendants = [...seen.values()].map(i => ({
      key: i.key,
      status: i.fields.status?.name ?? 'Unknown',
      type: i.fields.issuetype?.name ?? 'Unknown',
      resolved: i.fields.resolutiondate?.split('T')[0] ?? null,
    }));

    // Apply consistent definitions to BOTH throughput and remaining.
    const counted = allDescendants.filter(d => !EXCLUDED_STATUSES.has(d.status));
    const remaining = counted.filter(d => !FORECAST_DONE_STATUSES.has(d.status)).length;
    const totalIssues = counted.length;

    // Throughput: completions whose resolutiondate falls in the lookback window.
    const cutoffMs = Date.now() - lookbackDays * 86_400_000;
    const completions = counted
      .filter(d =>
        d.resolved &&
        FORECAST_DONE_STATUSES.has(d.status) &&
        new Date(d.resolved).getTime() >= cutoffMs
      )
      .map(d => ({ key: d.key, resolved: d.resolved }))
      .sort((a, b) => a.resolved.localeCompare(b.resolved));

    // Weekly throughput trend (last 12 weeks regardless of lookback) — gives
    // the user visibility into whether the team is accelerating, steady, or slowing.
    const weeklyTrend = [];
    const weekMs = 7 * 86_400_000;
    const trendWeeks = 12;
    const trendCutoffMs = Date.now() - trendWeeks * weekMs;
    const trendCompletions = counted.filter(d =>
      d.resolved &&
      FORECAST_DONE_STATUSES.has(d.status) &&
      new Date(d.resolved).getTime() >= trendCutoffMs
    );
    for (let w = trendWeeks - 1; w >= 0; w--) {
      const weekEnd = Date.now() - w * weekMs;
      const weekStart = weekEnd - weekMs;
      const count = trendCompletions.filter(d => {
        const t = new Date(d.resolved).getTime();
        return t >= weekStart && t < weekEnd;
      }).length;
      weeklyTrend.push({
        weekStart: new Date(weekStart).toISOString().split('T')[0],
        count,
      });
    }

    const data = {
      asOf: new Date().toISOString().split('T')[0],
      lookbackDays,
      remaining,
      totalIssues,
      completions,
      weeklyTrend,
      levels: depth,
    };
    forecastCache.set(cacheKey, { data, expiresAt: Date.now() + FORECAST_TTL_MS });
    console.log(`  ✓ depth=${depth} totalIssues=${totalIssues} remaining=${remaining} completions=${completions.length}`);
    res.json(data);
  } catch (err) {
    console.error(`  ✗ Error: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/aging ──

app.get('/api/aging', async (req, res) => {
  const initiativeKey = req.query.initiative || DEFAULT_INITIATIVE_KEY;
  const lookbackDays  = Math.max(1, Math.min(parseInt(req.query.lookback || '28', 10), 365));
  const forceRefresh  = req.query.refresh === '1';

  console.log(`\n[GET /api/aging] initiative=${initiativeKey} lookback=${lookbackDays}d`);

  const cacheFile = path.join(DATA_DIR, `aging-${initiativeKey}-${lookbackDays}.json`);

  // Serve from cache when fresh (1-hour TTL) AND schema-version matches
  const CACHE_SCHEMA = 2; // bump when /api/aging response shape changes
  if (!forceRefresh && existsSync(cacheFile)) {
    try {
      const s = await stat(cacheFile);
      if (Date.now() - s.mtimeMs < 3_600_000) {
        const cached = JSON.parse(await readFile(cacheFile, 'utf-8'));
        if (cached.cacheSchema === CACHE_SCHEMA) {
          console.log('  Serving aging from cache');
          return res.json(cached);
        }
        console.log(`  Cache schema mismatch (${cached.cacheSchema} ≠ ${CACHE_SCHEMA}) — recomputing`);
      }
    } catch { /* fall through */ }
  }

  try {
    if (!hasCredentials()) {
      return res.status(503).json({ error: 'Jira credentials not configured' });
    }

    // 1. Resolve epics → project key
    const epicIssues = await jiraSearchAll(
      `parent = ${initiativeKey} ORDER BY rank ASC`,
      ['summary', 'status'],
    );
    const projectKey = epicIssues.length > 0 ? epicIssues[0].key.split('-')[0] : DEFAULT_PROJECT_KEY;
    const epicKeys   = epicIssues.map(e => e.key);
    console.log(`  Project key: ${projectKey}  Epics: ${epicKeys.length}`);

    if (epicKeys.length === 0) {
      return res.json({
        asOf: new Date().toISOString(), projectKey,
        columns: IN_PROGRESS_STATUSES,
        percentiles: { p50: 0, p85: 0, p95: 0 },
        baselineSampleSize: 0, items: [],
        series: { dates: [], wip: [], avgAge: [] },
      });
    }

    // 2. Resolve the initiative's Team field and find the working JQL scope
    const inProgList = IN_PROGRESS_STATUSES.map(s => `"${s}"`).join(', ');
    const teamInfo   = await getInitiativeTeam(initiativeKey);
    console.log(`  Team field value: ${teamInfo?.name || 'not found'} (id: ${teamInfo?.teamId || 'n/a'})`);

    const { scope: teamScope, teamName } = await resolveTeamScope(projectKey, teamInfo, inProgList);

    // 3. In-flight items: all open cards belonging to this team
    const inFlightRaw = await jiraSearchAll(
      `${teamScope} AND issuetype not in (Epic, Initiative) AND status in (${inProgList})`,
      ['summary', 'status', 'parent', 'issuetype'],
    );
    console.log(`  In-flight issues: ${inFlightRaw.length}`);

    // 4. Completed items for percentile baseline — same team scope, within lookback
    const doneList  = DONE_STATUSES.map(s => `"${s}"`).join(', ');
    const sinceDate = new Date(Date.now() - lookbackDays * 86_400_000).toISOString().split('T')[0];
    const baselineRaw = await jiraSearchAll(
      `${teamScope} AND issuetype not in (Epic, Initiative) AND status in (${doneList}) AND status changed to (${doneList}) after "${sinceDate}" ORDER BY updated DESC`,
      ['summary', 'status'],
      { limit: 300 },
    );
    console.log(`  Baseline issues: ${baselineRaw.length}`);

    // 5. Fetch changelogs in parallel for both sets
    const allKeys = [
      ...inFlightRaw.map(i => i.key),
      ...baselineRaw.map(i => i.key),
    ];
    console.log(`  Fetching changelogs for ${allKeys.length} issues…`);
    const changelogs = await fetchChangelogs(allKeys);

    // 6. Compute ages for in-flight items
    const items = inFlightRaw.map(issue => {
      const cl   = changelogs.get(issue.key) || [];
      const ages = computeItemAges(issue.fields.status.name, cl);
      return {
        key:     issue.key,
        summary: issue.fields.summary,
        status:  issue.fields.status.name,
        epicKey: issue.fields.parent?.key || null,
        totalAgeDays:  parseFloat(ages.totalAgeDays.toFixed(1)),
        statusAgeDays: parseFloat(ages.statusAgeDays.toFixed(1)),
        firstStartedAt:         ages.firstStartedAt?.toISOString()         || null,
        currentStatusStartedAt: ages.currentStatusStartedAt?.toISOString() || null,
      };
    });

    // 7. Percentiles from completed baseline
    const cycleTimes = baselineRaw
      .map(i => computeCycleInfo(changelogs.get(i.key) || []))
      .filter(Boolean)
      .map(c => c.cycleDays)
      .sort((a, b) => a - b);

    const [p50q, p85q, p95q] = AGING_PERCENTILES;
    const percentiles = {
      p50: parseFloat(quantile(cycleTimes, p50q).toFixed(1)),
      p85: parseFloat(quantile(cycleTimes, p85q).toFixed(1)),
      p95: parseFloat(quantile(cycleTimes, p95q).toFixed(1)),
    };

    // 7b. Per-column percentiles — "how old were items (total age) when they left this status?"
    //     This naturally differs per stage: items leaving "In Review" are always older than
    //     items leaving "In Progress" because they already accumulated time in prior stages.
    const perColumnPercentiles = {};
    for (const colStatus of IN_PROGRESS_STATUSES) {
      const colTimes = baselineRaw
        .map(i => computeAgeAtStatusExit(changelogs.get(i.key) || [], colStatus))
        .filter(v => v !== null && v > 0)
        .sort((a, b) => a - b);
      perColumnPercentiles[colStatus] = {
        p50: parseFloat(quantile(colTimes, p50q).toFixed(1)),
        p85: parseFloat(quantile(colTimes, p85q).toFixed(1)),
        p95: parseFloat(quantile(colTimes, p95q).toFixed(1)),
        sampleSize: colTimes.length,
      };
    }

    // 8. Daily series — combine in-flight and completed items
    const seriesItems = [
      ...items.map(i => ({
        firstStartedAt: i.firstStartedAt ? new Date(i.firstStartedAt) : null,
        completedAt:    null,
      })),
      ...baselineRaw.map(i => {
        const info = computeCycleInfo(changelogs.get(i.key) || []);
        return info ? { firstStartedAt: info.firstStartedAt, completedAt: info.completedAt } : null;
      }).filter(Boolean),
    ];
    const series = buildSeries(seriesItems, lookbackDays);

    const result = {
      cacheSchema: 2,
      asOf: new Date().toISOString(),
      projectKey,
      teamName: teamName || teamInfo?.name || null,
      columns: IN_PROGRESS_STATUSES,
      percentiles,
      perColumnPercentiles,
      baselineSampleSize: cycleTimes.length,
      items,
      series,
    };

    await saveFile(cacheFile, result);
    res.json(result);
  } catch (err) {
    console.error(`  ✗ Aging error: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Serve built frontend in production
if (process.env.NODE_ENV === 'production') {
  const dist = path.join(__dirname, 'dist');
  app.use(express.static(dist));
  app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  Story Map server listening on http://localhost:${PORT}`);
  console.log(`  Share via LAN: http://<your-ip>:${PORT}\n`);
  if (!hasCredentials()) {
    console.log('  ⚠  Jira credentials not set – copy .env.example → .env and fill in values\n');
  }
});
