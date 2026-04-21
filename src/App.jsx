import { useState, useEffect, useRef } from 'react';
import {
  CheckCircle2,
  Clock,
  Eye,
  Circle,
  CircleDashed,
  Pencil,
  ExternalLink,
  Upload,
  RefreshCw,
  Download,
  Undo2,
  Plus,
  X,
  Loader2,
  AlertCircle,
  Search,
  ChevronDown,
  Layers,
  BarChart3,
  Timer,
} from 'lucide-react';
import Forecast from './Forecast';
import AgingChart from './AgingChart.jsx';

const EPIC_COLORS = [
  '#E85D26', '#D4A017', '#2E8B57', '#3A7BD5',
  '#8B5CF6', '#DB2777', '#0D9488', '#DC2626',
];

const CARD_PALETTES = [
  ['#FFAB91', '#FF8A65', '#FF7043'],
  ['#FFF176', '#FFEE58', '#FFE082'],
  ['#A5D6A7', '#81C784', '#66BB6A'],
  ['#90CAF9', '#64B5F6', '#42A5F5'],
  ['#DDD6FE', '#C4B5FD', '#A78BFA'],
  ['#FBCFE8', '#F9A8D4', '#F472B6'],
  ['#99F6E4', '#5EEAD4', '#2DD4BF'],
  ['#FECACA', '#FCA5A5', '#F87171'],
];

// ── API client ──

async function apiFetch(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...opts.headers },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const api = {
  getBoard: (initiative) =>
    apiFetch(`/api/board?initiative=${encodeURIComponent(initiative)}`),
  refresh: (initiative) =>
    apiFetch('/api/refresh', { method: 'POST', body: JSON.stringify({ initiativeKey: initiative }) }),
  sync: (initiative, changes) =>
    apiFetch('/api/sync', { method: 'POST', body: JSON.stringify({ changes, initiativeKey: initiative }) }),
  getPending: (initiative) =>
    apiFetch(`/api/pending?initiative=${encodeURIComponent(initiative)}`),
  savePending: (initiative, data) =>
    apiFetch(`/api/pending?initiative=${encodeURIComponent(initiative)}`, { method: 'POST', body: JSON.stringify(data) }),
  clearPending: (initiative) =>
    apiFetch(`/api/pending?initiative=${encodeURIComponent(initiative)}`, { method: 'DELETE' }),
  searchInitiatives: (query) =>
    apiFetch(`/api/initiatives?query=${encodeURIComponent(query)}`),
};

// ── Status helpers ──

function StatusIcon({ status, size = 12 }) {
  const p = { size, strokeWidth: 2.5 };
  switch (status) {
    case 'Done':
      return <CheckCircle2 {...p} color="#16a34a" fill="#dcfce7" />;
    case 'In Progress':
      return <Clock {...p} color="#d97706" fill="#fef3c7" />;
    case 'In Review':
      return <Eye {...p} color="#7c3aed" fill="#ede9fe" />;
    case 'To Do':
      return <Circle {...p} color="#64748b" fill="#f1f5f9" />;
    case 'Shape':
      return <Pencil {...p} color="#d97706" fill="#fef3c7" />;
    default:
      return <CircleDashed {...p} color="#94a3b8" fill="#f8fafc" />;
  }
}

function statusBadgeStyle(status) {
  const s = (status || '').toLowerCase();
  if (s === 'done' || s === 'closed' || s === 'resolved') {
    return { background: '#dcfce7', color: '#166534' };
  }
  if (s.includes('progress') || s.includes('review') || s.includes('active')) {
    return { background: '#dbeafe', color: '#1e40af' };
  }
  return { background: '#f1f5f9', color: '#475569' };
}

// ── Initiative type icon ──

function InitiativeIcon({ size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" style={{ flexShrink: 0 }}>
      <rect width="20" height="20" rx="4" fill="#F3BA00" />
      <path
        d="M10 4a4 4 0 0 1 2 7.46V13a.5.5 0 0 1-.5.5h-3A.5.5 0 0 1 8 13v-1.54A4 4 0 0 1 10 4z"
        fill="white"
      />
      <rect x="8" y="13.5" width="4" height="1.2" rx="0.6" fill="white" />
      <rect x="8.5" y="14.7" width="3" height="1" rx="0.5" fill="white" />
    </svg>
  );
}

// ── Shared initiative row (used in picker dropdown) ──

function InitiativeRow({ initiative, onSelect }) {
  return (
    <button className="initiative-result" onClick={() => onSelect(initiative)}>
      <span className="initiative-type-icon">
        <InitiativeIcon />
      </span>
      <div className="initiative-info">
        <span className="initiative-key">{initiative.key}</span>
        <span className="initiative-summary">{initiative.summary}</span>
      </div>
      <span className="initiative-status-badge" style={statusBadgeStyle(initiative.status)}>
        {initiative.status}
      </span>
    </button>
  );
}

// ── Inline Initiative Picker (always visible in header) ──

function InitiativePicker({ selectedKey, selectedSummary, onSelect }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const containerRef = useRef(null);
  const inputRef = useRef(null);

  // Close on click outside
  useEffect(() => {
    if (!open) return;
    function onMouseDown(e) {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
        setQuery('');
      }
    }
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [open]);

  // Focus input when opened
  useEffect(() => {
    if (open && inputRef.current) {
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  // Load default list when opened
  useEffect(() => {
    if (!open) return;
    setLoading(true);
    apiFetch('/api/initiatives')
      .then((data) => setResults(data))
      .catch(() => setResults([]))
      .finally(() => setLoading(false));
  }, [open]);

  // Debounced search
  useEffect(() => {
    if (!open || !query.trim()) return;
    const timer = setTimeout(() => {
      setLoading(true);
      api.searchInitiatives(query)
        .then((data) => setResults(data))
        .catch(() => {})
        .finally(() => setLoading(false));
    }, 300);
    return () => clearTimeout(timer);
  }, [query, open]);

  function handleSelect(initiative) {
    const current = (() => {
      try { return JSON.parse(localStorage.getItem('recentInitiatives') || '[]'); }
      catch { return []; }
    })();
    const updated = [initiative, ...current.filter((r) => r.key !== initiative.key)].slice(0, 5);
    localStorage.setItem('recentInitiatives', JSON.stringify(updated));
    onSelect(initiative.key);
    setOpen(false);
    setQuery('');
  }

  const recent = (() => {
    try { return JSON.parse(localStorage.getItem('recentInitiatives') || '[]'); }
    catch { return []; }
  })();

  const filtered = query.trim()
    ? results.filter(
        (r) =>
          r.key.toLowerCase().includes(query.toLowerCase()) ||
          r.summary.toLowerCase().includes(query.toLowerCase())
      )
    : results;

  const showRecent = !query.trim() && recent.length > 0;

  return (
    <div ref={containerRef} className="ip-wrap">
      <button
        className={`ip-trigger${open ? ' ip-open' : ''}`}
        onClick={() => setOpen((o) => !o)}
      >
        <InitiativeIcon size={16} />
        <span className="ip-label">
          {selectedKey ? (
            <>
              <span className="ip-label-key">{selectedKey}</span>
              {selectedSummary && (
                <span className="ip-label-summary">: {selectedSummary}</span>
              )}
            </>
          ) : (
            <span className="ip-placeholder">Select an initiative…</span>
          )}
        </span>
        <ChevronDown size={12} className="ip-chevron" />
      </button>

      {open && (
        <div className="ip-dropdown">
          <div className="ip-search-row">
            <Search size={14} color="#94a3b8" />
            <input
              ref={inputRef}
              className="ip-search-input"
              placeholder="Search by name or key…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {loading && <Loader2 size={13} className="spinner" color="#94a3b8" />}
          </div>
          <div className="ip-results">
            {showRecent && (
              <>
                <div className="initiative-results-label">Recent</div>
                {recent.map((i) => (
                  <InitiativeRow key={`r-${i.key}`} initiative={i} onSelect={handleSelect} />
                ))}
              </>
            )}
            {filtered.length > 0 && (
              <div className="initiative-results-label">
                {query.trim() ? 'Results' : 'Open Initiatives'}
              </div>
            )}
            {filtered.map((i) => (
              <InitiativeRow key={i.key} initiative={i} onSelect={handleSelect} />
            ))}
            {!loading && filtered.length === 0 && !showRecent && (
              <div className="initiative-empty">
                {query.trim()
                  ? `No initiatives matching "${query}"`
                  : 'No open initiatives found'}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Main App ──

export default function App() {
  const [selectedInitiativeKey, setSelectedInitiativeKey] = useState(
    () => localStorage.getItem('selectedInitiative') || null
  );
  const [activeTab, setActiveTab] = useState('story-map');

  const [board, setBoard] = useState(null);
  const [pending, setPending] = useState({});
  const [releases, setReleases] = useState([]);
  // Start as loading=true when we already have an initiative saved, so the
  // initial render shows a spinner rather than a blank content area
  const [loading, setLoading] = useState(() => !!localStorage.getItem('selectedInitiative'));
  const [syncing, setSyncing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [toast, setToast] = useState(null);
  const [dragItem, setDragItem] = useState(null);
  const [dragOver, setDragOver] = useState(null);
  const [editingRelease, setEditingRelease] = useState(null);
  const editRef = useRef(null);

  const jiraBrowse = `${board?.jiraUrl || ''}/browse/`;

  useEffect(() => {
    if (selectedInitiativeKey) {
      loadBoard(selectedInitiativeKey);
    }
  }, [selectedInitiativeKey]);

  useEffect(() => {
    if (editingRelease !== null && editRef.current) {
      editRef.current.focus();
      editRef.current.select();
    }
  }, [editingRelease]);

  function showToast(type, text) {
    setToast({ type, text });
    setTimeout(() => setToast(null), 4000);
  }

  async function loadBoard(initiativeKey) {
    try {
      setLoading(true);
      setError(null);
      const [boardData, pendingData] = await Promise.all([
        api.getBoard(initiativeKey),
        api.getPending(initiativeKey),
      ]);
      setBoard(boardData);
      setPending(pendingData || {});
      setReleases(boardData.releases?.map((r) => r.name) || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  function handleSelectInitiative(key) {
    localStorage.setItem('selectedInitiative', key);
    setSelectedInitiativeKey(key);
    setBoard(null);
    setPending({});
    setError(null);
  }

  function eff(story) {
    const ch = pending[story.key];
    return {
      fixVersion: ch?.fixVersion !== undefined ? ch.fixVersion : story.fixVersion,
      epicKey: ch?.epicKey !== undefined ? ch.epicKey : story.epicKey,
    };
  }

  function getCellStories(epicId, release) {
    if (!board) return [];
    return board.stories.filter((s) => {
      const e = eff(s);
      const matchEpic = e.epicKey === epicId;
      const matchRelease =
        release === 'Unassigned' ? !e.fixVersion : e.fixVersion === release;
      return matchEpic && matchRelease;
    });
  }

  const pendingCount = Object.keys(pending).length;
  const cardColor = (epicIdx, storyIdx) =>
    CARD_PALETTES[epicIdx % CARD_PALETTES.length][storyIdx % 3];

  // ── Drag & drop ──

  function onDrop(storyKey, targetEpic, targetRelease) {
    const story = board.stories.find((s) => s.key === storyKey);
    if (!story) return;

    const effectiveRelease = targetRelease === 'Unassigned' ? null : targetRelease;
    const next = { ...pending };
    const change = {};

    if (story.fixVersion !== effectiveRelease) change.fixVersion = effectiveRelease;
    if (story.epicKey !== targetEpic) change.epicKey = targetEpic;

    if (Object.keys(change).length === 0) {
      delete next[storyKey];
    } else {
      const effFV = change.fixVersion !== undefined ? change.fixVersion : story.fixVersion;
      const effEK = change.epicKey ?? story.epicKey;
      if (effFV === story.fixVersion && effEK === story.epicKey) {
        delete next[storyKey];
      } else {
        next[storyKey] = change;
      }
    }

    setPending(next);
    api.savePending(selectedInitiativeKey, next).catch(console.error);
  }

  // ── Sync / Refresh / Undo ──

  async function handleSync() {
    if (!pendingCount) return;
    setSyncing(true);
    try {
      const changes = {};
      for (const [key, ch] of Object.entries(pending)) {
        const story = board.stories.find((s) => s.key === key);
        if (!story) continue;
        changes[key] = {
          fixVersion: ch.fixVersion ?? story.fixVersion,
          ...(ch.epicKey !== undefined ? { epicKey: ch.epicKey } : {}),
        };
      }

      const result = await api.sync(selectedInitiativeKey, changes);
      setBoard(result.board);
      setPending({});
      setReleases(result.board.releases?.map((r) => r.name) || []);

      const failed = result.results.failed.length;
      showToast(
        failed ? 'warning' : 'success',
        failed
          ? `Synced ${result.results.success.length}, ${failed} failed`
          : `Synced ${result.results.success.length} issues to Jira`,
      );
    } catch (err) {
      showToast('error', `Sync failed: ${err.message}`);
    } finally {
      setSyncing(false);
    }
  }

  async function handleRefresh() {
    setRefreshing(true);
    try {
      const boardData = await api.refresh(selectedInitiativeKey);
      setBoard(boardData);
      setPending({});
      setReleases(boardData.releases?.map((r) => r.name) || []);
      showToast('success', 'Refreshed from Jira');
    } catch (err) {
      showToast('error', `Refresh failed: ${err.message}`);
    } finally {
      setRefreshing(false);
    }
  }

  async function handleUndo() {
    setPending({});
    await api.clearPending(selectedInitiativeKey);
    showToast('success', 'All local changes undone');
  }

  function handleExport() {
    if (!board) return;
    const data = {
      parent: board.initiative?.key,
      exportedAt: new Date().toISOString(),
      epics: board.epics,
      releases,
      stories: board.stories.map((s) => ({ ...s, ...eff(s) })),
      pendingChanges: pending,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `story-map-${board.initiative?.key || 'export'}-${new Date().toISOString().split('T')[0]}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // ── Release management ──

  function addRelease() {
    const name = prompt('Release name (e.g. august-2026):');
    if (name && !releases.includes(name)) {
      setReleases((prev) => [...prev, name]);
    }
  }

  function removeRelease(name) {
    if (releases.length <= 1) return;
    const first = releases.find((r) => r !== name);
    const next = { ...pending };
    board.stories.forEach((s) => {
      const e = eff(s);
      if (e.fixVersion === name) {
        if (s.fixVersion === first && !next[s.key]?.epicKey) {
          delete next[s.key];
        } else {
          next[s.key] = { ...next[s.key], fixVersion: first };
        }
      }
    });
    setPending(next);
    setReleases(releases.filter((r) => r !== name));
    api.savePending(selectedInitiativeKey, next).catch(console.error);
  }

  function commitRename(oldName) {
    const newName = editRef.current?.value?.trim();
    if (!newName || newName === oldName) {
      setEditingRelease(null);
      return;
    }
    setReleases(releases.map((r) => (r === oldName ? newName : r)));
    const next = { ...pending };
    board.stories.forEach((s) => {
      const e = eff(s);
      if (e.fixVersion === oldName) {
        if (s.fixVersion === newName && !next[s.key]?.epicKey) {
          delete next[s.key];
        } else {
          next[s.key] = { ...next[s.key], fixVersion: newName };
        }
      }
    });
    setPending(next);
    api.savePending(selectedInitiativeKey, next).catch(console.error);
    setEditingRelease(null);
  }

  // ── Board content ──

  function renderBoard() {
    if (!selectedInitiativeKey) {
      return (
        <div className="board-empty">
          <Layers size={40} color="#cbd5e1" strokeWidth={1.5} />
          <p className="board-empty-title">No initiative selected</p>
          <p className="board-empty-sub">
            Use the initiative picker above to get started
          </p>
        </div>
      );
    }

    if (loading) {
      return (
        <div className="loading">
          <Loader2 size={32} className="spinner" />
          <span>Loading {selectedInitiativeKey}…</span>
        </div>
      );
    }

    if (error) {
      return (
        <div className="error-container">
          <AlertCircle size={40} color="var(--danger)" />
          <p className="error-message">{error}</p>
          <button className="btn btn-refresh" onClick={() => loadBoard(selectedInitiativeKey)}>
            <RefreshCw size={12} /> Retry
          </button>
        </div>
      );
    }

    if (!board) return null;

    const { epics, stories } = board;
    const hasUnassigned = stories.some((s) => !eff(s).fixVersion);
    const displayReleases = [...releases, ...(hasUnassigned ? ['Unassigned'] : [])];

    return (
      <>
        <div className="map-container">
          <table className="map-table" style={{ minWidth: epics.length * 180 + 140 }}>
            <thead>
              <tr>
                <th className="activities-header">
                  <div className="activities-inner">
                    <span>Releases</span>
                    <button className="btn-add" onClick={addRelease} title="Add release row">
                      <Plus size={12} />
                    </button>
                  </div>
                </th>
                {epics.map((ep, i) => (
                  <th
                    key={ep.id}
                    className="epic-header"
                    style={{ background: EPIC_COLORS[i % EPIC_COLORS.length] }}
                  >
                    <a href={`${jiraBrowse}${ep.id}`} target="_blank" rel="noopener noreferrer">
                      {ep.summary} <ExternalLink size={10} style={{ opacity: 0.6 }} />
                    </a>
                    <div className="epic-meta">
                      <StatusIcon status={ep.status} size={10} /> {ep.id}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {displayReleases.map((rel) => (
                <tr key={rel}>
                  <td className="release-cell">
                    {editingRelease === rel ? (
                      <input
                        ref={editRef}
                        className="release-input"
                        defaultValue={rel}
                        onBlur={() => commitRename(rel)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitRename(rel);
                          if (e.key === 'Escape') setEditingRelease(null);
                        }}
                      />
                    ) : (
                      <span
                        className="release-name"
                        onClick={() => rel !== 'Unassigned' && setEditingRelease(rel)}
                        title="Click to rename"
                      >
                        {rel}
                      </span>
                    )}
                    {rel !== 'Unassigned' && (
                      <div className="release-actions">
                        <button
                          className="release-delete"
                          onClick={() => removeRelease(rel)}
                          title="Remove release row"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    )}
                  </td>
                  {epics.map((ep, ei) => {
                    const cells = getCellStories(ep.id, rel);
                    const cellId = `${ep.id}::${rel}`;
                    const isOver = dragOver === cellId;

                    return (
                      <td
                        key={cellId}
                        className={`cell${isOver ? ' drag-over' : ''}`}
                        onDragOver={(e) => { e.preventDefault(); setDragOver(cellId); }}
                        onDragLeave={() => setDragOver(null)}
                        onDrop={(e) => {
                          e.preventDefault();
                          setDragOver(null);
                          if (dragItem) { onDrop(dragItem, ep.id, rel); setDragItem(null); }
                        }}
                      >
                        <div className="cell-content">
                          {cells.length === 0 ? (
                            <div className="cell-empty">drop here</div>
                          ) : (
                            cells.map((story, si) => {
                              const isChanged = !!pending[story.key];
                              const rotation = ((si % 5) - 2) * 1.2;
                              return (
                                <div
                                  key={story.key}
                                  className={`card${dragItem === story.key ? ' dragging' : ''}${isChanged ? ' changed' : ''}`}
                                  draggable
                                  onDragStart={(e) => {
                                    setDragItem(story.key);
                                    e.dataTransfer.effectAllowed = 'move';
                                  }}
                                  onDragEnd={() => { setDragItem(null); setDragOver(null); }}
                                  style={{
                                    background: cardColor(ei, si),
                                    transform: `rotate(${rotation}deg)`,
                                  }}
                                >
                                  <div className="card-summary">{story.summary}</div>
                                  <div className="card-footer">
                                    <a
                                      href={`${jiraBrowse}${story.key}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="card-link"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      {story.key} <ExternalLink size={7} />
                                    </a>
                                    <span title={story.status}>
                                      <StatusIcon status={story.status} size={11} />
                                    </span>
                                  </div>
                                </div>
                              );
                            })
                          )}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="legend">
          {[
            ['Done', 'Done'],
            ['In Progress', 'In Progress'],
            ['In Review', 'In Review'],
            ['To Do', 'To Do'],
            ['Backlog', 'Backlog'],
            ['Shape', 'Shape'],
          ].map(([label, st]) => (
            <span key={st} className="legend-item">
              <StatusIcon status={st} size={10} /> {label}
            </span>
          ))}
          <span className="legend-item">
            <ExternalLink size={9} /> Jira
          </span>
          {pendingCount > 0 && (
            <span className="legend-item legend-unsynced">
              <span className="legend-unsynced-box" /> Unsynced
            </span>
          )}
          <span className="legend-item" style={{ fontStyle: 'italic' }}>
            Drag to plan · Sync to commit to Jira
          </span>
        </div>
      </>
    );
  }

  // ── Render ──

  return (
    <div className="app">
      {toast && <div className={`toast toast-${toast.type}`}>{toast.text}</div>}

      {/* ── Top header bar ── */}
      <div className="header">
        <div className="header-left">
          <span className="brand">Initiative</span>
          <InitiativePicker
            selectedKey={selectedInitiativeKey}
            selectedSummary={board?.initiative?.summary}
            onSelect={handleSelectInitiative}
          />
        </div>

        <div className="header-actions">
          {activeTab === 'story-map' && pendingCount > 0 && (
            <button
              className={`btn ${syncing ? 'btn-syncing' : 'btn-sync'}`}
              onClick={handleSync}
              disabled={syncing}
            >
              {syncing ? <Loader2 size={12} className="spinner" /> : <Upload size={12} />}
              {syncing ? 'Syncing…' : `Sync to Jira (${pendingCount})`}
            </button>
          )}
          {activeTab === 'story-map' && pendingCount > 0 && (
            <button className="btn btn-undo" onClick={handleUndo}>
              <Undo2 size={12} /> Undo all
            </button>
          )}
          {activeTab === 'story-map' && board && (
            <button className="btn btn-refresh" onClick={handleRefresh} disabled={refreshing}>
              {refreshing ? <Loader2 size={12} className="spinner" /> : <RefreshCw size={12} />}
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
          )}
          {activeTab === 'story-map' && board && (
            <button className="btn btn-export" onClick={handleExport}>
              <Download size={12} /> Export
            </button>
          )}
        </div>
      </div>

      {/* ── Tab bar ── */}
      <div className="tabs-bar">
        <button
          className={`tab${activeTab === 'story-map' ? ' tab-active' : ''}`}
          onClick={() => setActiveTab('story-map')}
        >
          <Layers size={13} style={{ marginRight: 5 }} />
          Story Map
        </button>
        <button
          className={`tab${activeTab === 'forecast' ? ' tab-active' : ''}`}
          onClick={() => setActiveTab('forecast')}
        >
          <BarChart3 size={13} style={{ marginRight: 5 }} />
          Delivery Forecast
        </button>
        <button
          className={`tab${activeTab === 'aging' ? ' tab-active' : ''}`}
          onClick={() => setActiveTab('aging')}
        >
          <Timer size={13} style={{ marginRight: 5 }} />
          Aging Chart
        </button>
        {activeTab === 'story-map' && board && (
          <span className="tabs-meta">
            {board.epics.length} Epics · {board.stories.length} Stories · Last synced:{' '}
            {board.lastSynced ? new Date(board.lastSynced).toLocaleString() : 'never'}
          </span>
        )}
      </div>

      {/* ── Content ── */}
      <div className="content">
        {activeTab === 'story-map' && renderBoard()}
        {activeTab === 'forecast' && (
          <Forecast initiativeKey={selectedInitiativeKey} />
        )}
        {activeTab === 'aging' && (
          <AgingChart
            initiativeKey={selectedInitiativeKey}
            jiraUrl={jiraBrowse}
          />
        )}
      </div>
    </div>
  );
}
