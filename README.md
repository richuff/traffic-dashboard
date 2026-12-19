English | [简体中文](README.zh-CN.md)

# Traffic Ledger · Local Proxy Traffic Dashboard

A real-time observability console for local proxy traffic. It talks directly to the Clash Verge (Mihomo) kernel API, records every connection as **process → domain → rule → exit node**, and accumulates them into a daily ledger.

## Start

Double-click `start.cmd`; the browser opens <http://127.0.0.1:7900> automatically.

Or from the command line:

```powershell
cd D:\Mygit\traffic-dashboard
node server.js
```

Closing the window stops recording. Historical data already written to `traffic.db` is kept.

## Requirements

- **Node.js 22 or newer** (uses the built-in `node:sqlite`; the server has zero third-party dependencies and needs no `npm install`)
- Frontend source lives in `web/` (Vite + React); the built output is in `public/`, so no frontend dependencies are needed for normal use. Run `npm install` only when changing the frontend
- Clash Verge must be running and its kernel active

## What it records

| Tab | Content |
| --- | --- |
| Forwarding chain | Currently active connections, aggregated by process + domain + exit. The end of the chain is the exit node; "Direct" means the traffic did not go through the proxy |
| Processes | Each program's daily upload/download totals, number of domains involved and connection count |
| Domains | Each destination domain's daily usage and which processes generated it |
| Rules | Which routing rule matched and which exit it landed on. Use this to investigate "why isn't this site going through the proxy?" |
| Stats | Cross-day trends, hourly/daily heatmap, process/domain rankings and exit distribution; switch between last 7 / 30 / 90 days or last year / all time, with year-over-year and weekday/weekend comparisons |
| Clash | Kernel status, proxy group chain, node latency, routing rules, redacted config and traffic balance, with daily limits by process/domain; the Traffic Balance page can import iKuuu cookies and signs in automatically every day when opened |
| Ledger | Raw aggregated records by day/process/domain/exit, filterable by date and keyword |
| Capture | Temporarily starts mitmproxy to inspect HTTP(S)/WebSocket/SSE requests and responses, replay requests, export HAR and generate Clash rules from a domain in one click |
| Ops | Scheduled report delivery (Webhook/Telegram/Bark), SQLite backup/restore/VACUUM and full CSV export |

Keyboard shortcuts `1`–`9` switch tabs, `/` focuses search, and `Esc` clears search. You can also open a page directly with anchors such as `#procs` or `#hosts`.

## Filtering

The top toolbar applies to **all tabs at once**:

- **Search box** — matches process name, domain, exit node, rule type and rule content; filters as you type with a 240 ms debounce.
- **Exit** — All / Proxied only / Direct only.
- **Rule** — filters by matched rule type; options are generated from actual data.
- **Date** — look back at a historical day.
- **Reset** — clears all of the above in one click.

Filters are written into the URL, e.g. `#records&q=googleapis&exit=proxied`, so refreshing or sharing the link restores the exact view.

Handy shortcuts: clicking any row in the Processes or Domains table jumps to the Ledger filtered by that process/domain; clicking a rule tag on the Rules page sets that rule as a filter, and clicking it again clears it.

Note that **today's total in the right sidebar is always the full day's data** and does not change with filters — it answers "how much was used today", while filters only narrow the lists below. The green hint above the list shows how many results match the current filter.

The Processes and Domains pages can be sorted by total, download, upload or count.

## Data

- Database: `traffic.db` (SQLite, WAL mode), with six tables:
  - `traffic_daily` — accumulated totals by day/process/domain/exit
  - `timeline` — per-minute upload/download for trend charts
  - `events` — collector start, node switches, traffic anomalies and other events
  - `conn_seen` — per-connection byte baseline so restarts do not re-count historical bytes
  - `minute_agg` — per-minute aggregation by process + domain, used as the baseline for anomaly detection
  - `kernel_day` — daily delta of the kernel's cumulative bytes, used to compute capture coverage
- `capture_flow` — captured HTTP(S) flows (including WS/SSE); bodies larger than 8 KB are stored separately under `capture/bodies/`
- Collection interval defaults to 250 ms (adjustable via the `POLL_MS` environment variable); node information refreshes every 15 seconds.
- Traffic is accumulated by diffing each connection's `id`, so long-lived connections are counted accurately without duplicates.
- To reset: `curl -X POST http://127.0.0.1:7900/api/reset`

## Traffic alerts

When a process + domain's traffic in the current minute exceeds 4× its previous 5-minute average, and the current minute is at least 8 MB, a red alert appears in the right sidebar's Events panel, and a red badge next to the title shows today's alert count.

The same object is not alerted again within 10 minutes to avoid noise. The trigger is **relative to its own history**, so a normally quiet program suddenly bursting will alert, while a busy program running steadily will not.

## Capture coverage

A 2-second polling loop has an inherent blind spot: connections that open and close within those 2 seconds are never seen. That traffic does not vanish, so the right sidebar has a **Capture coverage** block that explains it:

- **Kernel (this run) / Ledger (this run)** — what the kernel actually moved versus what the ledger recorded since this run started
- **Unattributed** — the difference, i.e. missed sub-second connections
- **Coverage** — ledger / kernel. Green ≥95%, amber ≥80%, red below that

This number only compares the same time range and never mixes with historical totals — otherwise a kernel restart resetting to zero or old data in the ledger would produce a fake 100%.

## Interface

The UI uses the [richuff-ui](https://github.com/richuff/richuff-ui) design system: indigo brand color, hairline borders, card-based panels, consistent spacing and motion. The frontend has been fully migrated to **Vite + React**; the backend API, SQLite data and hash routing format stay unchanged.

Directory layout:

- `web/` — frontend source and build config (Vite + React)
  - `src/App.jsx`, `src/store.js` — layout, hash routing, polling and global state
  - `src/pages/` — 9 views: Chain / Processes / Domains / Rules / Stats / Clash / Ledger / Capture / Ops
  - `src/components/` — top bar, sidebar, drawers, charts and base components
  - `src/styles.css` — what richuff-ui does not cover: page grid, forwarding-chain rows, mini traffic bars, responsive breakpoints
  - `src/vendor/richuff-ui/` — vendored `richuff-ui.css`, vanilla components and Lucide icon registry
- `public/` — build output served statically by `server.js`; do not edit files there by hand

Frontend development:

```powershell
cd web
npm install       # first time only
npm run dev       # http://localhost:5173, /api proxies to 127.0.0.1:7900
npm run build     # outputs to ../public, replacing the live static files
```

## Content capture (mitmproxy)

The Capture page temporarily enables mitmproxy as the system proxy to decrypt HTTPS for troubleshooting. Clicking "Install mitmproxy" runs `pip install mitmproxy`; on first launch a root certificate is generated, which you must download from the page and trust in the system certificate manager before HTTPS can be decrypted.

**What it captures**: traffic that goes through the system HTTP/HTTPS proxy, including request/response headers and bodies, WebSocket messages and SSE streams. The capture list supports filtering by keyword, domain, process, method, status code, response size and duration, plus "4xx/5xx only", "hide static resources" and "favorites only". It supports request replay (change method/URL/headers/body), batch delete/favorite, HAR export and one-click Clash routing rules from a domain.

**What it cannot capture**:

- Apps using certificate pinning, such as most banking/payment apps and some desktop clients
- Traffic that bypasses the system proxy, such as direct TUN mode, clients with hard-coded proxies, or QUIC/HTTP3
- Loopback (`127.0.0.1`) traffic, which does not go through the system proxy by default

**Risks and uninstall**: capture decrypts HTTPS in plaintext; if the root certificate leaks, others can perform man-in-the-middle attacks. Enable it only temporarily for troubleshooting and always click "Stop capture" when done (this also turns off the system proxy and removes certificate trust). To remove completely: `pip uninstall mitmproxy` and delete the `mitmproxy` root certificate in the system certificate manager.

"Pause recording" only stops adding new requests to the database; it does not turn off the system proxy or close current connections. It is useful when you want to keep the page state but temporarily stop recording traffic.

## iKuuu daily check-in

Subscription links contain only traffic information and cannot be used to check in. On the **Clash → Traffic balance** page, click "Check-in settings" and fill in the iKuuu login cookie fields (stored locally in `checkin.json`, never uploaded). After that, each time the Traffic balance page is opened it checks in automatically once: it skips if today's check-in already succeeded, and shows the reason on the page if it failed. You can also trigger it manually from the settings drawer.

- Input: the drawer splits the cookie into 7 fields — `email` / `uid` / `key` / `ip` / `expire_in` / `PHPSESSID` / `session_version` — marked Required/Optional, with a live hint at the bottom showing what is missing
- Lazy mode: paste the whole cookie row copied from DevTools into "Paste full cookie row here" and click "Split and fill"; recognized keys are distributed to their fields (unknown keys are kept in `__extra` and submitted together). Pressing Enter also splits
- `key` and `PHPSESSID` are displayed as passwords by default; check "Show key / PHPSESSID" to reveal them
- `email` is URL-encoded in the cookie (`%40` = `@`); the input shows it readably and encodes it again on save
- **Required fields are `uid` / `key` / `ip` / `expire_in`**; `expire_in` is the most important (missing it keeps redirecting to the login page). `email` / `PHPSESSID` / `session_version` may be left empty
- Saving runs a login check immediately and shows "Login check: passed / failed / temporarily unavailable + reason"; missing fields are named explicitly
- Judgement is based on the real check-in API response: a single domain redirecting to the login page is not treated immediately as "expired"; the last successful domain is preferred, network jitter retries automatically and reports "temporarily unavailable" instead of "not logged in". "Already checked in" counts as success (e.g. `{"ret":0,"msg":"您似乎已经签到过了..."}`)
- If you already checked in manually on the website, click "I already checked in on the website" in the settings drawer so today's automatic check-in is skipped
- API: `GET /api/checkin` (status, includes `cookieFields` / `cookieFieldMeta`), `GET /api/checkin?auto=1` (triggered when opening the page), `POST /api/checkin` (`action=save` with `fields`, multiple fields, or a full `cookie` string; also `probe|clear|run|mark-done`)

## Scheduled reports and database maintenance

The Ops page configures daily/weekly scheduled reports with a 7- or 30-day period, delivered to Webhook / Telegram Bot / Bark. Reports include total traffic, upload/download, top processes/domains and exit distribution. Configuration is stored in `reports.json`; click "Preview push now" at any time.

Database maintenance:

- **Backup**: `VACUUM INTO` creates a consistent snapshot at `backups/traffic-<ms-timestamp>.db`
- **Restore**: pick a backup from the list; a fresh backup is taken automatically before restoring, and tables are replaced transactionally via ATTACH without interrupting the service
- **VACUUM**: compacts `traffic.db` online to reclaim space
- **CSV export**: full export of five tables — `traffic_daily` / `timeline` / `events` / `conn_log` / `capture_flow` (UTF-8 BOM)

## How it connects to the kernel

Clash Verge does **not** enable the external controller port by default (`enable_external_controller: false`); the kernel API is exposed only through a Windows named pipe. This tool therefore does not use HTTP over TCP, but `http.request({ socketPath })` directly over the pipe:

```
\\.\pipe\verge-mihomo-production-<hash>
```

The pipe name is discovered dynamically by scanning `\\.\pipe\` at startup, preferring the one containing `production` (in service mode this is the name; in non-service mode it is `verge-mihomo-sidecar-release-*`). The API secret is read from the Verge configuration.

## Troubleshooting

**The page shows "Kernel disconnected"**
Verge is not running, or the kernel just restarted and the pipe name changed. The collector retries every 2 seconds and reconnects automatically once Verge is back.

**A program is clearly online but does not appear here**
If it uses TUN direct connections that do not pass through the kernel's connections API, it will not appear. Normal proxied traffic always appears.

**Want to know why a site is not using the proxy**
Open the Rules tab and find the fallback `Match` record — one landing on `DIRECT` is the leaked traffic. To proxy it, add the process name to the whitelist in Verge's `profiles\Script.js`.
