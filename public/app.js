"use strict";

/* ══════════════════════════ 工具 ══════════════════════════ */

const $ = (id) => document.getElementById(id);

function fmtBytes(n) {
  n = Number(n) || 0;
  if (n <= 0) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  const s = v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
  return s + " " + u[i];
}

function fmtDur(sec) {
  if (!sec || sec < 0) return "—";
  if (sec < 60) return sec + "s";
  if (sec < 3600) return Math.floor(sec / 60) + "m";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h + "h" + (m ? m + "m" : "");
}

function fmtTime(ts) {
  const d = new Date(ts);
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isDirect(proxy) {
  return !proxy || proxy === "DIRECT" || proxy === "REJECT";
}

function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("is-shown");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("is-shown"), 2000);
}

/* ══════════════════════════ 状态 ══════════════════════════ */

const state = {
  tab: "chain",
  filter: "all",          // 链路页的分段筛选
  data: null,
  records: [],
  day: "",
  loading: false,
  sortProcs: "total",
  sortHosts: "total",
  // 全局筛选
  q: "",
  exit: "",
  rule: "",
};

/* ══════════════════════════ 筛选 ══════════════════════════ */

function buildQuery() {
  const p = new URLSearchParams();
  if (state.day) p.set("day", state.day);
  if (state.q) p.set("q", state.q);
  if (state.exit) p.set("exit", state.exit);
  if (state.rule) p.set("rule", state.rule);
  return p.toString();
}

/* 筛选条件写进地址栏，刷新或把链接发给别人时能还原现场 */
function syncUrl() {
  const p = new URLSearchParams();
  if (state.q) p.set("q", state.q);
  if (state.exit) p.set("exit", state.exit);
  if (state.rule) p.set("rule", state.rule);
  if (state.day) p.set("day", state.day);
  const qs = p.toString();
  const url = "#" + state.tab + (qs ? "&" + qs : "");
  if (location.hash.slice(1) !== url) history.replaceState(null, "", url);
}

function readUrl() {
  const raw = location.hash.slice(1);
  const [tab, qs] = raw.split("&");
  const p = new URLSearchParams(qs || "");
  state.q = p.get("q") || "";
  state.exit = p.get("exit") || "";
  state.rule = p.get("rule") || "";
  state.day = p.get("day") || "";
  $("f-q").value = state.q;
  return TABS.includes(tab) ? tab : "chain";
}

function hasFilter() {
  return !!(state.q || state.exit || state.rule);
}

function syncFilterControls() {
  $("f-exit").classList.toggle("is-set", !!state.exit);
  $("f-rule").classList.toggle("is-set", !!state.rule);
  $("f-q-clear").hidden = !state.q;
}

function renderFilterNote(d) {
  const note = $("filter-note");
  if (!hasFilter() || !d) {
    note.hidden = true;
    return;
  }
  const f = d.filtered || { up: 0, down: 0, hits: 0, rows: 0 };
  const parts = [];
  if (state.q) parts.push(`“${esc(state.q)}”`);
  if (state.exit) parts.push(state.exit === "proxied" ? "仅已代理" : "仅直连");
  if (state.rule) parts.push(`规则 ${esc(state.rule)}`);

  note.hidden = false;
  note.innerHTML = `
    筛选 <b>${parts.join(" · ")}</b>
    —— 命中 <b>${f.rows}</b> 条记录，共 <b>${fmtBytes((f.up || 0) + (f.down || 0))}</b>
    <span class="note-hint">今日全天 ${fmtBytes((d.kpi.up || 0) + (d.kpi.down || 0))}</span>
  `;
}

/* 下拉选项：只重建一次内容，避免每次轮询都把用户展开的菜单关掉 */
function fillSelect(el, items, current, placeholder) {
  const sig = JSON.stringify(items);
  if (el._sig !== sig) {
    el._sig = sig;
    el.innerHTML = `<option value="">${esc(placeholder)}</option>` +
      items.map((it) => `<option value="${esc(it.value)}">${esc(it.label)}</option>`).join("");
  }
  if (el.value !== (current || "")) el.value = current || "";
}

function renderFilterOptions(d) {
  // 规则类型
  const rules = (d.ruleTypes || []).map((r) => ({
    value: r.rule,
    label: `${r.rule} · ${r.n}`,
  }));
  fillSelect($("f-rule"), rules, state.rule, "全部规则");

  // 日期
  const days = (d.days || []).map((x) => ({
    value: x.day,
    label: `${x.day} · ${fmtBytes((x.up || 0) + (x.down || 0))}`,
  }));
  const dayEl = $("f-day");
  fillSelect(dayEl, days, state.day || d.day, "今天");
  // "今天"这一项显示实际日期，避免用户以为是相对值
  if (dayEl.options.length && dayEl.options[0].value === "") {
    dayEl.options[0].textContent = `今天（${d.day}）`;
  }
}

/* ══════════════════════════ 渲染：状态栏 ══════════════════════════ */

function renderStatus(d) {
  const s = d.status;
  const pill = $("pill-status");
  pill.classList.toggle("is-online", !!s.online);
  pill.classList.toggle("is-offline", !s.online);
  $("status-text").textContent = s.online ? "采集正常" : (s.error ? "内核断开" : "连接中");
  pill.title = s.error || (s.lastPoll ? "上次采集 " + new Date(s.lastPoll).toLocaleTimeString() : "");

  $("node-text").textContent = s.node || "—";
  $("version-pill").textContent = s.version ? "mihomo " + s.version : "—";
  $("poll-pill").textContent = "×" + (s.pollCount || 0);
}

/* ══════════════════════════ 渲染：KPI ══════════════════════════ */

function renderKpi(d) {
  const k = d.kpi;
  const total = (k.up || 0) + (k.down || 0);
  $("hero-total").textContent = fmtBytes(total);
  $("hero-down").textContent = fmtBytes(k.down);
  $("hero-up").textContent = fmtBytes(k.up);

  $("m-active").textContent = k.active || 0;
  $("m-procs").textContent = k.procs || 0;
  $("m-hosts").textContent = k.hosts || 0;
  $("m-hits").textContent = k.hits || 0;

  $("k-up").textContent = fmtBytes(k.kernelUp);
  $("k-down").textContent = fmtBytes(k.kernelDown);
  $("k-polls").textContent = d.status.pollCount || 0;

  // 采集覆盖率：比的是「本次运行以来」两边的增量，观测窗口一致才有意义
  const kernelDay = (k.kernelDayUp || 0) + (k.kernelDayDown || 0);
  const ledger = total;
  const gap = k.gapTotal || 0;
  const sessLedger = (k.sessionUp || 0) + (k.sessionDown || 0);
  const sessKernel = (k.sessionKernelUp || 0) + (k.sessionKernelDown || 0);

  $("k-daytotal").textContent = fmtBytes(kernelDay);
  $("k-ledger").textContent = fmtBytes(ledger);
  $("k-gap").textContent = fmtBytes(gap);
  $("k-sess").textContent = fmtBytes(sessKernel);
  $("k-sess-ledger").textContent = fmtBytes(sessLedger);

  const cover = k.coverage == null ? 1 : k.coverage;
  const pct = Math.max(0, Math.min(100, cover * 100));
  const fill = $("cover-fill");
  fill.style.width = pct.toFixed(1) + "%";
  fill.dataset.level = pct >= 95 ? "good" : pct >= 80 ? "warn" : "bad";
  $("k-gap").dataset.level = pct >= 95 ? "good" : pct >= 80 ? "warn" : "bad";
  $("cover-pct").textContent = pct.toFixed(1) + "%";
  $("cover-pct").dataset.level = fill.dataset.level;
  $("cover-note").title =
    `本次运行：内核跑 ${fmtBytes(sessKernel)}，台账记到 ${fmtBytes(sessLedger)}，` +
    `差额 ${fmtBytes(gap)} 来自轮询间隔内建立又关闭的短连接。\n` +
    `今日内核累计 ${fmtBytes(kernelDay)}（含本服务启动前的部分）。`;

  renderSpark(d.timeline || []);
}

/* 流量趋势面积图：时间窗自适应——只有几分钟数据时不会缩成一根竖线 */
function renderSpark(points) {
  const svg = $("spark");
  const label = $("spark-span");
  const W = 300;
  const H = 76;
  const nowMin = Math.floor(Date.now() / 60000);

  const map = new Map();
  let first = Infinity;
  for (const p of points) {
    map.set(p.minute, p);
    if (p.minute < first) first = p.minute;
  }

  const empty = (text) => {
    svg.innerHTML =
      `<line x1="0" y1="${H - 1}" x2="${W}" y2="${H - 1}" stroke="#e8edf2" stroke-width="1"/>` +
      `<text x="${W / 2}" y="${H / 2}" fill="#94a3af" font-size="10" text-anchor="middle" font-family="ui-monospace,monospace">${text}</text>`;
  };

  if (!map.size) {
    if (label) label.textContent = "暂无数据";
    return empty("暂无流量");
  }

  const start = Math.min(first, nowMin - 30);
  const span = Math.max(30, Math.min(180, nowMin - start));
  const from = nowMin - span;

  const series = [];
  let max = 0;
  for (let m = from; m <= nowMin; m++) {
    const p = map.get(m);
    const v = p ? p.down : 0;
    if (v > max) max = v;
    series.push(v);
  }

  if (label) label.textContent = span >= 120 ? `近 ${Math.round(span / 60)} 小时` : `近 ${span} 分钟`;

  if (max === 0) {
    if (label) label.textContent = "近 30 分钟";
    return empty("窗口内暂无流量");
  }

  const stepX = W / (series.length - 1 || 1);
  const pts = series.map((v, i) => {
    const x = i * stepX;
    const y = H - 2 - (v / max) * (H - 10);
    return [x, y];
  });

  const line = pts.map((p, i) => (i === 0 ? "M" : "L") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
  const area = line + ` L${W} ${H} L0 ${H} Z`;

  svg.innerHTML = `
    <defs>
      <linearGradient id="sparkFill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#2f7fd1" stop-opacity="0.22"/>
        <stop offset="100%" stop-color="#2f7fd1" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <line x1="0" y1="${H - 1}" x2="${W}" y2="${H - 1}" stroke="#e8edf2" stroke-width="1"/>
    <path d="${area}" fill="url(#sparkFill)"/>
    <path d="${line}" fill="none" stroke="#2f7fd1" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/>
    <text x="0" y="9" fill="#94a3af" font-size="8.5" font-family="ui-monospace,monospace">${fmtBytes(max)}</text>
  `;
}

/* ══════════════════════════ 渲染：链路 ══════════════════════════ */

const EMPTY_CHAIN = `
  <div class="empty">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4">
      <path d="M3 12h4l2-5 3 10 2.5-6 2 3h4.5" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
    <div class="empty-title">暂无活跃连接</div>
    <div class="empty-hint">有程序发起网络请求时，这里会实时显示 进程 → 域名 → 出口 的完整转发链路。</div>
  </div>`;

/* 同一 进程+域名+出口 的多条连接合并成一行，否则一个 git fetch 会刷满整屏 */
function groupChain(rows) {
  const map = new Map();
  for (const c of rows) {
    const key = c.proc + "\u0000" + c.host + "\u0000" + (c.proxy || "");
    let g = map.get(key);
    if (!g) {
      g = {
        proc: c.proc, host: c.host, proxy: c.proxy,
        rule: c.rule, rulePayload: c.rulePayload,
        up: 0, down: 0, count: 0, dur: 0,
      };
      map.set(key, g);
    }
    g.up += c.up || 0;
    g.down += c.down || 0;
    g.count++;
    if ((c.dur || 0) > g.dur) g.dur = c.dur || 0;
  }
  return [...map.values()].sort((a, b) => (b.up + b.down) - (a.up + a.down));
}

function matchChain(c) {
  if (state.exit === "proxied" && isDirect(c.proxy)) return false;
  if (state.exit === "direct" && !isDirect(c.proxy)) return false;
  if (state.rule && c.rule !== state.rule) return false;
  if (state.q) {
    const q = state.q.toLowerCase();
    const hay = [c.proc, c.host, c.proxy, c.rule, c.rulePayload].join(" ").toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

function renderChain(d) {
  const list = $("chain-list");
  let rows = (d.active || []).filter(matchChain);

  if (state.filter === "proxied") rows = rows.filter((c) => !isDirect(c.proxy));
  if (state.filter === "direct") rows = rows.filter((c) => isDirect(c.proxy));

  if (!rows.length) {
    list.innerHTML = hasFilter()
      ? `<div class="empty"><div class="empty-title">没有匹配的活跃连接</div><div class="empty-hint">当前筛选条件下没有正在进行的连接。历史流量可以在「台账」里查。</div></div>`
      : EMPTY_CHAIN;
    return;
  }

  const grouped = groupChain(rows);
  const maxTotal = Math.max(...grouped.map((g) => g.up + g.down), 1);

  const frag = document.createDocumentFragment();
  for (const g of grouped) {
    const direct = isDirect(g.proxy);
    const row = document.createElement("div");
    row.className = "chain-row";

    const ruleLabel = g.rulePayload ? `${g.rule}/${g.rulePayload}` : g.rule;
    const weight = ((g.up + g.down) / maxTotal) * 100;

    row.innerHTML = `
      <div class="chain-flow">
        <span class="node-chip node-proc" title="${esc(g.proc)}">${esc(g.proc)}</span>
        <span class="flow-arrow">›</span>
        <span class="node-chip node-host" title="${esc(g.host)}">${esc(g.host)}</span>
        <span class="flow-arrow">›</span>
        <span class="node-chip node-proxy ${direct ? "is-direct" : "is-proxied"}" title="出口：${esc(g.proxy)}">${esc(direct ? "直连" : g.proxy)}</span>
        <span class="chain-rule" title="${esc(ruleLabel)}">${esc(ruleLabel)}</span>
        <span class="chain-weight" style="width:${weight.toFixed(1)}%" aria-hidden="true"></span>
      </div>
      <div class="chain-metrics">
        <span class="metric-v is-down">${fmtBytes(g.down)}</span>
        <span class="metric-v is-up">${fmtBytes(g.up)}</span>
        <span class="metric-v is-count">${g.count}</span>
        <span class="metric-v is-dim">${fmtDur(g.dur)}</span>
      </div>
    `;
    frag.appendChild(row);
  }

  list.innerHTML = "";
  list.appendChild(frag);
}

/* ══════════════════════════ 渲染：表格 ══════════════════════════ */

function barCell(value, max) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return `<div class="bar-track"><div class="bar-fill" style="width:${pct.toFixed(1)}%"></div></div>`;
}

function sortRows(rows, mode) {
  const key = mode === "down" ? "down" : mode === "up" ? "up" : mode === "hits" ? "hits" : "total";
  return rows.slice().sort((a, b) => {
    if (key === "total") return ((b.up || 0) + (b.down || 0)) - ((a.up || 0) + (a.down || 0));
    return (b[key] || 0) - (a[key] || 0);
  });
}

function emptyTable(container, title, hint) {
  container.innerHTML = "";
  const wrap = container.parentElement;
  wrap.innerHTML = `<div class="empty"><div class="empty-title">${esc(title)}</div>${
    hint ? `<div class="empty-hint">${esc(hint)}</div>` : ""
  }</div>`;
}

function renderProcs(d) {
  const table = $("table-procs");
  const rows = sortRows(d.procs || [], state.sortProcs);

  if (!rows.length) {
    return emptyTable(table, hasFilter() ? "没有匹配的进程" : "今日还没有记录",
      hasFilter() ? "当前筛选条件下没有流量。" : "采集到流量后会自动出现在这里。");
  }

  const max = Math.max(...rows.map((r) => (r.up || 0) + (r.down || 0)), 1);

  table.innerHTML = `
    <thead><tr>
      <th>进程</th>
      <th class="num">下行</th>
      <th class="num">上行</th>
      <th class="num">域名数</th>
      <th class="num">连接</th>
      <th>占比</th>
    </tr></thead>
    <tbody>${rows.map((r) => {
      const total = (r.up || 0) + (r.down || 0);
      return `<tr class="is-clickable" data-proc="${esc(r.proc)}" title="点击按 ${esc(r.proc)} 筛选">
        <td class="name">${esc(r.proc)}</td>
        <td class="num" style="color:var(--down-hue)">${fmtBytes(r.down)}</td>
        <td class="num" style="color:var(--up-hue)">${fmtBytes(r.up)}</td>
        <td class="num">${r.hosts || 0}</td>
        <td class="num">${r.hits || 0}</td>
        <td class="bar-cell">${barCell(total, max)}</td>
      </tr>`;
    }).join("")}</tbody>
  `;
}

function renderHosts(d) {
  const table = $("table-hosts");
  const rows = sortRows(d.hosts || [], state.sortHosts);

  if (!rows.length) {
    return emptyTable(table, hasFilter() ? "没有匹配的域名" : "今日还没有记录",
      hasFilter() ? "当前筛选条件下没有流量。" : "");
  }

  const max = Math.max(...rows.map((r) => (r.up || 0) + (r.down || 0)), 1);

  table.innerHTML = `
    <thead><tr>
      <th>域名</th>
      <th class="num">下行</th>
      <th class="num">上行</th>
      <th class="num">进程数</th>
      <th class="num">连接</th>
      <th>占比</th>
    </tr></thead>
    <tbody>${rows.map((r) => {
      const total = (r.up || 0) + (r.down || 0);
      return `<tr class="is-clickable" data-host="${esc(r.host)}" title="点击按 ${esc(r.host)} 筛选">
        <td class="name">${esc(r.host)}</td>
        <td class="num" style="color:var(--down-hue)">${fmtBytes(r.down)}</td>
        <td class="num" style="color:var(--up-hue)">${fmtBytes(r.up)}</td>
        <td class="num">${r.procs || 0}</td>
        <td class="num">${r.hits || 0}</td>
        <td class="bar-cell">${barCell(total, max)}</td>
      </tr>`;
    }).join("")}</tbody>
  `;
}

function renderRoutes(d) {
  const table = $("table-routes");
  const rows = d.routes || [];

  if (!rows.length) {
    return emptyTable(table, hasFilter() ? "没有匹配的规则" : "今日还没有记录",
      hasFilter() ? "当前筛选条件下没有流量。" : "");
  }

  table.innerHTML = `
    <thead><tr>
      <th>规则</th>
      <th>匹配内容</th>
      <th>出口</th>
      <th class="num">下行</th>
      <th class="num">上行</th>
      <th class="num">连接</th>
    </tr></thead>
    <tbody>${rows.map((r) => {
      const direct = isDirect(r.proxy);
      return `<tr>
        <td><button class="tag" data-rule="${esc(r.rule || "Match")}" title="只看 ${esc(r.rule || "Match")} 规则">${esc(r.rule || "Match")}</button></td>
        <td class="name">${esc(r.rule_payload || "—")}</td>
        <td><span class="tag ${direct ? "is-direct" : "is-proxied"}">${esc(direct ? "直连" : r.proxy)}</span></td>
        <td class="num" style="color:var(--down-hue)">${fmtBytes(r.down)}</td>
        <td class="num" style="color:var(--up-hue)">${fmtBytes(r.up)}</td>
        <td class="num">${r.hits || 0}</td>
      </tr>`;
    }).join("")}</tbody>
  `;
}

function renderRecords() {
  const table = $("table-records");
  const rows = state.records;

  if (!rows.length) {
    return emptyTable(table, "没有匹配的记录", "试试换个日期，或者清空搜索与筛选条件。");
  }

  table.innerHTML = `
    <thead><tr>
      <th>日期</th>
      <th>进程</th>
      <th>域名</th>
      <th>出口</th>
      <th>规则</th>
      <th class="num">下行</th>
      <th class="num">上行</th>
      <th class="num">次数</th>
      <th class="num">最后活动</th>
    </tr></thead>
    <tbody>${rows.map((r) => {
      const direct = isDirect(r.proxy);
      const ruleLabel = r.rule_payload ? `${r.rule}/${r.rule_payload}` : r.rule;
      return `<tr>
        <td class="dim" style="font-family:var(--mono);font-size:10.5px">${esc(r.day)}</td>
        <td class="name">${esc(r.proc)}</td>
        <td class="name">${esc(r.host)}</td>
        <td><span class="tag ${direct ? "is-direct" : "is-proxied"}">${esc(direct ? "直连" : r.proxy)}</span></td>
        <td class="dim" style="font-family:var(--mono);font-size:10px;max-width:180px;overflow:hidden;text-overflow:ellipsis">${esc(ruleLabel || "—")}</td>
        <td class="num" style="color:var(--down-hue)">${fmtBytes(r.down)}</td>
        <td class="num" style="color:var(--up-hue)">${fmtBytes(r.up)}</td>
        <td class="num">${r.hits || 0}</td>
        <td class="num dim">${r.last_seen ? fmtTime(r.last_seen) : "—"}</td>
      </tr>`;
    }).join("")}</tbody>
  `;
}

function renderEvents(d) {
  const list = $("event-list");
  const evs = d.events || [];
  const badge = $("event-count");

  // 告警数徽标：只统计今天的，避免历史告警一直挂着
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const alerts = evs.filter((e) => e.kind === "alert" && e.ts >= todayStart.getTime()).length;
  if (badge) {
    badge.textContent = alerts > 99 ? "99+" : String(alerts);
    badge.hidden = alerts === 0;
    badge.title = alerts ? `今天有 ${alerts} 条流量告警` : "";
  }

  if (!evs.length) {
    list.innerHTML = `<li class="event-item"><span class="event-msg">暂无事件</span></li>`;
    return;
  }

  list.innerHTML = evs.map((e) => {
    const cls = e.kind === "node" ? "k-node" : e.kind === "alert" ? "k-alert" : "";
    return `<li class="event-item ${cls}">
      <span class="event-time">${fmtTime(e.ts)}</span>
      <span class="event-msg">${esc(e.message)}</span>
    </li>`;
  }).join("");
}

/* ══════════════════════════ 数据拉取 ══════════════════════════ */

async function fetchData() {
  if (state.loading) return;
  state.loading = true;
  try {
    const r = await fetch("/api/data?" + buildQuery());
    if (!r.ok) throw new Error("HTTP " + r.status);
    state.data = await r.json();
    renderAll();
  } catch (e) {
    $("status-text").textContent = "服务未响应";
    $("pill-status").classList.remove("is-online");
    $("pill-status").classList.add("is-offline");
  } finally {
    state.loading = false;
  }
}

async function fetchRecords() {
  const p = new URLSearchParams(buildQuery());
  p.set("limit", "500");
  try {
    const r = await fetch("/api/records?" + p);
    const j = await r.json();
    state.records = j.rows || [];
    renderRecords();
  } catch { /* ignore */ }
}

function renderAll() {
  const d = state.data;
  if (!d) return;
  renderStatus(d);
  renderKpi(d);
  renderFilterOptions(d);
  renderFilterNote(d);
  syncFilterControls();
  renderChain(d);
  renderProcs(d);
  renderHosts(d);
  renderRoutes(d);
  renderEvents(d);
  if (state.tab === "records") renderRecords();
}

/* ══════════════════════════ 交互 ══════════════════════════ */

const TABS = ["chain", "procs", "hosts", "routes", "records"];

function activateTab(name, updateHash) {
  if (!TABS.includes(name)) name = "chain";
  state.tab = name;
  document.querySelectorAll(".tab").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.tab === name);
  });
  document.querySelectorAll(".panel").forEach((p) => p.classList.add("is-hidden"));
  const panel = $("panel-" + name);
  if (panel) panel.classList.remove("is-hidden");
  if (updateHash) syncUrl();
  if (name === "records") fetchRecords();
}

document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => activateTab(btn.dataset.tab, true));
});

window.addEventListener("hashchange", () => {
  activateTab(readUrl(), false);
  syncFilterControls();
  fetchData();
});

/* 链路页分段筛选 */
document.querySelectorAll("#chain-filter .seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#chain-filter .seg-btn").forEach((b) => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    state.filter = btn.dataset.f;
    if (state.data) renderChain(state.data);
  });
});

/* 表格排序 */
function wireSort(containerId, field) {
  document.querySelectorAll(`#${containerId} .seg-btn`).forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(`#${containerId} .seg-btn`).forEach((b) => b.classList.remove("is-active"));
      btn.classList.add("is-active");
      state[field] = btn.dataset.s;
      if (state.data) {
        if (field === "sortProcs") renderProcs(state.data);
        else renderHosts(state.data);
      }
    });
  });
}
wireSort("sort-procs", "sortProcs");
wireSort("sort-hosts", "sortHosts");

/* ── 全局筛选 ── */

let searchTimer = null;
$("f-q").addEventListener("input", (e) => {
  state.q = e.target.value.trim();
  syncFilterControls();
  syncUrl();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    fetchData();
    if (state.tab === "records") fetchRecords();
  }, 240);
});

$("f-q-clear").addEventListener("click", () => {
  $("f-q").value = "";
  state.q = "";
  syncFilterControls();
  syncUrl();
  fetchData();
  if (state.tab === "records") fetchRecords();
  $("f-q").focus();
});

$("f-exit").addEventListener("change", (e) => {
  state.exit = e.target.value;
  syncFilterControls();
  syncUrl();
  fetchData();
  if (state.tab === "records") fetchRecords();
});

$("f-rule").addEventListener("change", (e) => {
  state.rule = e.target.value;
  syncFilterControls();
  syncUrl();
  fetchData();
  if (state.tab === "records") fetchRecords();
});

$("f-day").addEventListener("change", (e) => {
  state.day = e.target.value;
  syncUrl();
  fetchData();
  if (state.tab === "records") fetchRecords();
});

$("f-reset").addEventListener("click", () => {
  $("f-q").value = "";
  $("f-exit").value = "";
  $("f-rule").value = "";
  state.q = "";
  state.exit = "";
  state.rule = "";
  state.filter = "all";
  document.querySelectorAll("#chain-filter .seg-btn").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.f === "all");
  });
  syncFilterControls();
  syncUrl();
  fetchData();
  if (state.tab === "records") fetchRecords();
  toast("已清空筛选");
});

/* 点击行 / 标签继续筛选 */
document.addEventListener("click", (e) => {
  const ruleBtn = e.target.closest("button.tag[data-rule]");
  if (ruleBtn) {
    const v = ruleBtn.dataset.rule;
    state.rule = state.rule === v ? "" : v;
    $("f-rule").value = state.rule;
    syncFilterControls();
    syncUrl();
    fetchData();
    if (state.tab === "records") fetchRecords();
    return;
  }

  const procRow = e.target.closest("tr[data-proc]");
  if (procRow) {
    state.q = procRow.dataset.proc;
    $("f-q").value = state.q;
    syncFilterControls();
    activateTab("records", true);
    fetchData();
    fetchRecords();
    return;
  }

  const hostRow = e.target.closest("tr[data-host]");
  if (hostRow) {
    state.q = hostRow.dataset.host;
    $("f-q").value = state.q;
    syncFilterControls();
    activateTab("records", true);
    fetchData();
    fetchRecords();
  }
});

/* 快捷键：1-5 切换标签，/ 聚焦搜索，Esc 清空筛选 */
document.addEventListener("keydown", (e) => {
  if (e.target.matches("input, textarea, select")) {
    if (e.key === "Escape" && e.target.id === "f-q") {
      e.target.value = "";
      state.q = "";
      syncFilterControls();
      fetchData();
      if (state.tab === "records") fetchRecords();
    }
    return;
  }
  const idx = ["1", "2", "3", "4", "5"].indexOf(e.key);
  if (idx >= 0) {
    const tabs = document.querySelectorAll(".tab");
    if (tabs[idx]) tabs[idx].click();
    return;
  }
  if (e.key === "/") {
    e.preventDefault();
    $("f-q").focus();
  }
});

/* ══════════════════════════ 启动 ══════════════════════════ */

activateTab(readUrl(), false);
syncFilterControls();
fetchData();
setInterval(fetchData, 2000);
