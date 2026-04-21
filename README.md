# jira-board-analytics

Jira board analytics dashboard. Renders epics as columns, releases as rows, and stories as draggable sticky-note cards — with metrics including forecasting and aging charts. Reads from and writes to Jira via the REST API.

## Prerequisites

- **Node.js 18+** (uses `fetch` and `--watch`)
- A Jira Cloud API token ([create one here](https://id.atlassian.com/manage-profile/security/api-tokens))

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Configure Jira credentials
cp .env.example .env
# Edit .env with your real email and API token

# 3. Start in development mode (Vite + Express)
npm run dev
```

Open **http://localhost:5173** in your browser.

## Environment Variables

| Variable | Required | Description |
|---|---|---|
| `JIRA_URL` | Yes | Jira Cloud instance URL (e.g. `https://your-org.atlassian.net`) |
| `JIRA_USERNAME` | Yes | Your Atlassian email |
| `JIRA_API_TOKEN` | Yes | Your Atlassian API token |
| `INITIATIVE_KEY` | No | Override the parent initiative (default: `IN-436`) |
| `PROJECT_KEY` | No | Override the Jira project key (default: `PE`) |
| `PORT` | No | Server port (default: `3001`) |

## Features

- **Drag & drop** cards between any cell to reassign release or epic
- **Sync to Jira** writes updated `fixVersions` (and `parent` for epic changes) back to Jira
- **Refresh from Jira** pulls the latest epics, stories, statuses, and fix versions
- **Release row management** — add, rename, or remove release rows locally
- **Export** board state as JSON
- **Undo all** reverts local changes to the last-synced Jira state
- **Status icons** — Done, In Progress, In Review, To Do, Backlog, Shape
- **Jira links** — every issue key opens in Jira in a new tab
- **Local persistence** — board state and pending changes are saved to `data/` as JSON files

## Architecture

```
jira-board-analytics/
├── server.js          Express backend (Jira proxy + file persistence)
├── src/
│   ├── main.jsx       React entry point
│   ├── App.jsx        Full story map UI
│   └── index.css      Styles
├── data/              Created at runtime
│   ├── board-state.json
│   └── pending-changes.json
├── vite.config.js     Vite dev server with API proxy
└── .env               Jira credentials (not committed)
```

### How it works

1. On first load, the server fetches epics and stories from Jira and caches them in `data/board-state.json`
2. Subsequent loads read from the cache (use "Refresh from Jira" to update)
3. Dragging cards updates local state and saves pending changes to `data/pending-changes.json`
4. "Sync to Jira" sends `PUT /rest/api/3/issue/{key}` for each changed issue, then refreshes the cache

### API Endpoints

| Method | Path | Description |
|---|---|---|
| GET | `/api/board` | Get board state (from cache or Jira) |
| POST | `/api/refresh` | Fetch fresh data from Jira |
| POST | `/api/sync` | Write pending changes to Jira |
| GET | `/api/pending` | Get pending changes |
| POST | `/api/pending` | Save pending changes |
| DELETE | `/api/pending` | Clear pending changes |
