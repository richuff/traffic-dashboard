"use strict";

import {
  createBadge, createButton, createEmpty, createIcon, createInput,
  createProgress, createSelect, createTabs, createTag, createTimeline,
  initTooltip, toast,
} from "/vendor/richuff-ui/vanilla/index.js";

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

/* ══════════════════════════ 状态 ══════════════════════════ */

const TABS = ["chain", "procs", "hosts", "routes", "stats", "clash", "records"];

const state = {
  tab: "chain",
  filter: "all",
  data: null,
  records: [],
  day: "",
  loading: false,
  sortProcs: "total",
  sortHosts: "total",
  statsRange: 7,
  clashView: "status",
  clashData: null,
  q: "",
  exit: "",
  rule: "",
};

/* 组件实例集中管理，方便轮询时更新而不重建 */
const ui = {};

/* ══════════════════════════ 骨架：顶栏 / 标签 / 筛选 ══════════════════════════ */

function buildTopbar() {
  const host = $("topbar-meta");

  ui.status = createBadge({ label: "连接中", variant: "neutral", dotStatus: "muted" });
  ui.node = createBadge({ label: "—", variant: "brand" });
  ui.version = createBadge({ label: "—", variant: "neutral" });
  ui.poll = createBadge({ label: "—", variant: "neutral" });

  const nodeWrap = document.createElement("span");
  nodeWrap.className = "badge-with-icon";
  nodeWrap.appendChild(createIcon("route", { size: 12 }));
  nodeWrap.appendChild(ui.node.el);

  const verWrap = document.createElement("span");
  verWrap.className = "badge-with-icon";
  verWrap.appendChild(createIcon("cpu", { size: 12 }));
  verWrap.appendChild(ui.version.el);

  host.append(ui.status.el, nodeWrap, verWrap, ui.poll.el);
}

function buildTabs() {
  ui.tabs = createTabs({
    items: [
      { value: "chain", label: "转发链路", icon: "network" },
      { value: "procs", label: "进程", icon: "cpu" },
      { value: "hosts", label: "域名", icon: "link" },
      { value: "routes", label: "规则", icon: "route" },
      { value: "stats", label: "统计", icon: "pie-chart" },
      { value: "clash", label: "Clash", icon: "settings" },
      { value: "records", label: "台账", icon: "table" },
    ],
    value: state.tab,
    onChange: (v) => activateTab(v, true),
  });
  $("tabs-host").appendChild(ui.tabs.el);
}

function buildFilters() {
  const host = $("filters-host");

  ui.search = createInput({
    value: state.q,
    placeholder: "搜索进程 / 域名 / 出口 / 规则…",
    className: "filter-search",
    onInput: (v) => {
      state.q = v.trim();
      syncFilterControls();
      syncUrl();
      clearTimeout(searchTimer);
      searchTimer = setTimeout(refresh, 240);
    },
  });
  ui.search.el.setAttribute("spellcheck", "false");
  ui.search.el.setAttribute("autocomplete", "off");

  const searchWrap = document.createElement("div");
  searchWrap.className = "search-field";
  searchWrap.appendChild(createIcon("search", { size: 14, className: "search-icon" }));
  searchWrap.appendChild(ui.search.el);

  ui.exit = createSelect({
    options: [
      { value: "", label: "全部出口" },
      { value: "proxied", label: "仅已代理" },
      { value: "direct", label: "仅直连" },
    ],
    value: state.exit,
    placeholder: "全部出口",
    className: "filter-select",
    onChange: (v) => { state.exit = v; syncFilterControls(); syncUrl(); refresh(); },
  });

  ui.rule = createSelect({
    options: [{ value: "", label: "全部规则" }],
    value: state.rule,
    placeholder: "全部规则",
    className: "filter-select",
    onChange: (v) => { state.rule = v; syncFilterControls(); syncUrl(); refresh(); },
  });

  ui.day = createSelect({
    options: [{ value: "", label: "今天" }],
    value: state.day,
    placeholder: "今天",
    className: "filter-select",
    onChange: (v) => { state.day = v; syncUrl(); refresh(); },
  });

  ui.reset = createButton({
    label: "重置",
    variant: "ghost",
    size: "sm",
    icon: "rotate-ccw",
    onClick: resetFilters,
  });

  host.append(searchWrap, ui.exit.el, ui.rule.el, ui.day.el, ui.reset.el);
}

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
  if (ui.search) ui.search.setValue(state.q);
  if (ui.exit) ui.exit.setValue(state.exit);
  if (ui.rule) ui.rule.setValue(state.rule);
  if (ui.day) ui.day.setValue(state.day);
  return TABS.includes(tab) ? tab : "chain";
}

function hasFilter() {
  return !!(state.q || state.exit || state.rule);
}

function syncFilterControls() {
  ui.search.el.classList.toggle("is-set", !!state.q);
  ui.exit.el.classList.toggle("is-set", !!state.exit);
  ui.rule.el.classList.toggle("is-set", !!state.rule);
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

/* 选项只在内容变化时重建，否则每次轮询都会把用户展开的下拉关掉 */
function fillSelect(sel, items, current, placeholder) {
  const sig = JSON.stringify(items) + "|" + placeholder;
  if (sel._sig !== sig) {
    sel._sig = sig;
    sel.setOptions([{ value: "", label: placeholder }, ...items]);
  }
  if (sel.getValue() !== (current || "")) sel.setValue(current || "");
}

function renderFilterOptions(d) {
  const rules = (d.ruleTypes || []).map((r) => ({
    value: r.rule,
    label: `${r.rule} · ${r.n}`,
  }));
  fillSelect(ui.rule, rules, state.rule, "全部规则");

  const days = (d.days || []).map((x) => ({
    value: x.day,
    label: `${x.day} · ${fmtBytes((x.up || 0) + (x.down || 0))}`,
  }));
  // 第一项永远是「今天」并显示实际日期，避免用户以为是相对值
  fillSelect(ui.day, days, state.day || d.day, `今天（${d.day}）`);
}

/* ══════════════════════════ 渲染：状态栏 ══════════════════════════ */

function renderStatus(d) {
  const s = d.status;
  ui.status.el.className = `rui-badge rui-badge--${s.online ? "success" : s.error ? "danger" : "neutral"}`;
  ui.status.el.querySelector(".rui-status-dot").className =
    `rui-status-dot rui-status-dot--${s.online ? "live" : s.error ? "err" : "warn"}`;
  ui.status.setLabel(s.online ? "采集正常" : (s.error ? "内核断开" : "连接中"));
  ui.status.el.title = s.error || (s.lastPoll ? "上次采集 " + new Date(s.lastPoll).toLocaleTimeString() : "");

  ui.node.setLabel(s.node || "—");
  ui.version.setLabel(s.version ? "mihomo " + s.version : "—");
  ui.poll.setLabel("×" + (s.pollCount || 0));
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
  const gap = k.gapTotal || 0;
  const sessLedger = (k.sessionUp || 0) + (k.sessionDown || 0);
  const sessKernel = (k.sessionKernelUp || 0) + (k.sessionKernelDown || 0);

  $("k-daytotal").textContent = fmtBytes(kernelDay);
  $("k-ledger").textContent = fmtBytes(total);
  $("k-gap").textContent = fmtBytes(gap);
  $("k-sess").textContent = fmtBytes(sessKernel);
  $("k-sess-ledger").textContent = fmtBytes(sessLedger);

  const cover = k.coverage == null ? 1 : k.coverage;
  const pct = Math.max(0, Math.min(100, cover * 100));
  const level = pct >= 95 ? "good" : pct >= 80 ? "warn" : "bad";
  ui.cover.setPercent(pct);
  ui.cover.el.className = `rui-progress cover-progress rui-progress--${
    level === "good" ? "success" : level === "warn" ? "warning" : "danger"}`;
  ui.coverLabel.className = `cover-pct is-${level}`;
  ui.coverLabel.textContent = pct.toFixed(1) + "%";
  $("k-gap").dataset.level = level;

  $("cover-note").textContent =
    `2 秒轮询看不到秒级短连接，差额即「未归因」。今日内核累计 ${fmtBytes(kernelDay)}。`;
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
      `<line x1="0" y1="${H - 1}" x2="${W}" y2="${H - 1}" stroke="#e2e8f0" stroke-width="1"/>` +
      `<text x="${W / 2}" y="${H / 2}" fill="#94a3b8" font-size="10" text-anchor="middle" font-family="ui-monospace,monospace">${text}</text>`;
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
        <stop offset="0%" stop-color="#4f46e5" stop-opacity="0.20"/>
        <stop offset="100%" stop-color="#4f46e5" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <line x1="0" y1="${H - 1}" x2="${W}" y2="${H - 1}" stroke="#e2e8f0" stroke-width="1"/>
    <path d="${area}" fill="url(#sparkFill)"/>
    <path d="${line}" fill="none" stroke="#4f46e5" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>
    <text x="0" y="9" fill="#94a3b8" font-size="8.5" font-family="ui-monospace,monospace">${fmtBytes(max)}</text>
  `;
}

/* ══════════════════════════ 渲染：链路 ══════════════════════════ */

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

function showEmpty(host, description, icon) {
  host.innerHTML = "";
  host.appendChild(createEmpty({ description, icon }).el);
}

function renderChain(d) {
  const list = $("chain-list");
  let rows = (d.active || []).filter(matchChain);

  if (state.filter === "proxied") rows = rows.filter((c) => !isDirect(c.proxy));
  if (state.filter === "direct") rows = rows.filter((c) => isDirect(c.proxy));

  if (!rows.length) {
    showEmpty(list,
      hasFilter() ? "当前筛选条件下没有正在进行的连接，历史流量可在「台账」里查。"
        : "有程序发起网络请求时，这里会实时显示 进程 → 域名 → 出口 的完整转发链路。",
      hasFilter() ? "search" : "network");
    return;
  }

  const grouped = groupChain(rows);
  const maxTotal = Math.max(...grouped.map((g) => g.up + g.down), 1);

  const frag = document.createDocumentFragment();
  for (const g of grouped) {
    const direct = isDirect(g.proxy);
    const row = document.createElement("div");
    row.className = "chain-row";

    const flow = document.createElement("div");
    flow.className = "chain-flow";

    const procTag = createTag({ label: g.proc, variant: "neutral", className: "node-chip node-proc" }).el;
    procTag.title = g.proc;
    const hostTag = createTag({ label: g.host, variant: "neutral", className: "node-chip node-host" }).el;
    hostTag.title = g.host;
    const proxyTag = createTag({
      label: direct ? "直连" : g.proxy,
      variant: direct ? "neutral" : "brand",
      className: `node-chip node-proxy ${direct ? "is-direct" : "is-proxied"}`,
    }).el;
    proxyTag.title = "出口：" + g.proxy;

    const arrow = (t) => {
      const s = document.createElement("span");
      s.className = "flow-arrow";
      s.textContent = t;
      return s;
    };

    const ruleLabel = g.rulePayload ? `${g.rule}/${g.rulePayload}` : g.rule;
    const ruleEl = document.createElement("span");
    ruleEl.className = "chain-rule";
    ruleEl.textContent = ruleLabel || "";
    ruleEl.title = ruleLabel || "";

    const weight = ((g.up + g.down) / maxTotal) * 100;
    const bar = document.createElement("span");
    bar.className = "chain-weight";
    bar.style.width = weight.toFixed(1) + "%";
    bar.setAttribute("aria-hidden", "true");

    flow.append(procTag, arrow("›"), hostTag, arrow("›"), proxyTag, ruleEl, bar);

    const metrics = document.createElement("div");
    metrics.className = "chain-metrics";
    metrics.innerHTML = `
      <span class="metric-v is-down">${fmtBytes(g.down)}</span>
      <span class="metric-v is-up">${fmtBytes(g.up)}</span>
      <span class="metric-v is-count">${g.count}</span>
      <span class="metric-v is-dim">${fmtDur(g.dur)}</span>
    `;

    row.append(flow, metrics);
    frag.appendChild(row);
  }

  list.innerHTML = "";
  list.appendChild(frag);
}

/* ══════════════════════════ 渲染：表格 ══════════════════════════ */

function progressCell(value, max) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return createProgress({ percent: pct, showText: false, className: "bar-mini" }).el;
}

function sortRows(rows, mode) {
  const key = mode === "down" ? "down" : mode === "up" ? "up" : mode === "hits" ? "hits" : "total";
  return rows.slice().sort((a, b) => {
    if (key === "total") return ((b.up || 0) + (b.down || 0)) - ((a.up || 0) + (a.down || 0));
    return (b[key] || 0) - (a[key] || 0);
  });
}

/**
 * 用 richuff-ui 的表格样式渲染，但单元格可以是任意 DOM（标签、进度条），
 * 这是 createTable 的纯文本单元格做不到的部分。
 */
function renderTable(host, { columns, rows, compact = false }) {
  host.innerHTML = "";
  const table = document.createElement("table");
  table.className = "rui-table" + (compact ? " is-compact" : "");

  const thead = document.createElement("thead");
  const htr = document.createElement("tr");
  for (const col of columns) {
    const th = document.createElement("th");
    th.textContent = col.title;
    if (col.align === "right") th.className = "is-num";
    if (col.width) th.style.width = col.width;
    htr.appendChild(th);
  }
  thead.appendChild(htr);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  for (const row of rows) {
    const tr = document.createElement("tr");
    if (row.__click) {
      tr.className = "is-clickable";
      tr.dataset[row.__click.key] = row.__click.value;
      tr.title = row.__click.title;
    }
    for (const col of columns) {
      const td = document.createElement("td");
      if (col.align === "right") td.className = "is-num";
      const content = col.render(row);
      if (content instanceof Node) td.appendChild(content);
      else td.innerHTML = content == null ? "—" : String(content);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);

  // 台账列多，窄屏下让表格自己横向滚动，而不是把列压成竖排文字
  const wrap = document.createElement("div");
  wrap.className = "table-scroll";
  wrap.appendChild(table);
  host.appendChild(wrap);
}

function emptyTable(host, description, icon = "inbox") {
  showEmpty(host, description, icon);
}

function renderProcs(d) {
  const host = $("table-procs");
  const rows = sortRows(d.procs || [], state.sortProcs);

  if (!rows.length) {
    return emptyTable(host, hasFilter() ? "当前筛选条件下没有流量。" : "采集到流量后会自动出现在这里。");
  }

  const max = Math.max(...rows.map((r) => (r.up || 0) + (r.down || 0)), 1);

  renderTable(host, {
    columns: [
      { title: "进程", render: (r) => `<span class="cell-name">${esc(r.proc)}</span>` },
      { title: "下行", align: "right", render: (r) => `<span class="num-down">${fmtBytes(r.down)}</span>` },
      { title: "上行", align: "right", render: (r) => `<span class="num-up">${fmtBytes(r.up)}</span>` },
      { title: "域名数", align: "right", render: (r) => r.hosts || 0 },
      { title: "连接", align: "right", render: (r) => r.hits || 0 },
      { title: "占比", render: (r) => progressCell((r.up || 0) + (r.down || 0), max) },
    ],
    rows: rows.map((r) => ({
      ...r,
      __click: { key: "proc", value: r.proc, title: `点击按 ${r.proc} 筛选` },
    })),
  });
}

function renderHosts(d) {
  const host = $("table-hosts");
  const rows = sortRows(d.hosts || [], state.sortHosts);

  if (!rows.length) {
    return emptyTable(host, hasFilter() ? "当前筛选条件下没有流量。" : "还没有采集到域名记录。");
  }

  const max = Math.max(...rows.map((r) => (r.up || 0) + (r.down || 0)), 1);

  renderTable(host, {
    columns: [
      { title: "域名", render: (r) => `<span class="cell-name">${esc(r.host)}</span>` },
      { title: "下行", align: "right", render: (r) => `<span class="num-down">${fmtBytes(r.down)}</span>` },
      { title: "上行", align: "right", render: (r) => `<span class="num-up">${fmtBytes(r.up)}</span>` },
      { title: "进程数", align: "right", render: (r) => r.procs || 0 },
      { title: "连接", align: "right", render: (r) => r.hits || 0 },
      { title: "占比", render: (r) => progressCell((r.up || 0) + (r.down || 0), max) },
    ],
    rows: rows.map((r) => ({
      ...r,
      __click: { key: "host", value: r.host, title: `点击按 ${r.host} 筛选` },
    })),
  });
}

function renderRoutes(d) {
  const host = $("table-routes");
  const rows = d.routes || [];

  if (!rows.length) {
    return emptyTable(host, hasFilter() ? "当前筛选条件下没有流量。" : "还没有命中任何分流规则。");
  }

  renderTable(host, {
    columns: [
      {
        title: "规则",
        render: (r) => {
          const tag = createTag({ label: r.rule || "Match", variant: "brand", className: "is-clickable" }).el;
          tag.dataset.rule = r.rule || "Match";
          tag.title = `只看 ${r.rule || "Match"} 规则`;
          return tag;
        },
      },
      { title: "匹配内容", render: (r) => `<span class="cell-mono">${esc(r.rule_payload || "—")}</span>` },
      {
        title: "出口",
        render: (r) => createTag({
          label: isDirect(r.proxy) ? "直连" : r.proxy,
          variant: isDirect(r.proxy) ? "neutral" : "success",
        }).el,
      },
      { title: "下行", align: "right", render: (r) => `<span class="num-down">${fmtBytes(r.down)}</span>` },
      { title: "上行", align: "right", render: (r) => `<span class="num-up">${fmtBytes(r.up)}</span>` },
      { title: "连接", align: "right", render: (r) => r.hits || 0 },
    ],
    rows,
  });
}

/* ══════════════════════════ 渲染：统计 ══════════════════════════ */

/* 按天过滤：state.day 有值时只留那一天，否则取近 N 天 */
function statsDays(d) {
  const all = d.days || [];
  if (state.day) return all.filter((x) => x.day === state.day);
  if (state.statsRange === "all") return all.slice().reverse();
  return all.filter((x) => {
    const diff = (Date.now() - new Date(x.day + "T00:00:00").getTime()) / 86400000;
    return diff >= 0 && diff < state.statsRange;
  }).reverse();
}

function statsSum(rows) {
  let up = 0, down = 0;
  for (const r of rows) { up += r.up || 0; down += r.down || 0; }
  return { up, down, total: up + down };
}

function statsKpiCard(label, value, sub, cls) {
  const el = document.createElement("div");
  el.className = "stat-kpi";
  if (cls) el.className += " " + cls;
  el.innerHTML =
    `<div class="stat-kpi__label">${esc(label)}</div>` +
    `<div class="stat-kpi__value">${esc(value)}</div>` +
    (sub ? `<div class="stat-kpi__sub">${esc(sub)}</div>` : "");
  return el;
}

/* 纵向柱状图：纯 DOM + CSS，按总量缩放 */
function renderBarChart(host, rows, valueOf, labelOf, fmt) {
  host.innerHTML = "";
  if (!rows.length) {
    showEmpty(host, "该时间范围内没有流量数据。", "activity");
    return;
  }
  const max = Math.max(...rows.map(valueOf), 1);
  const wrap = document.createElement("div");
  wrap.className = "bars";
  for (const r of rows) {
    const v = valueOf(r);
    const col = document.createElement("div");
    col.className = "bar-col";
    col.title = `${labelOf(r)}：${fmt(v)}`;
    const num = document.createElement("span");
    num.className = "bar-num";
    num.textContent = v > 0 ? fmt(v) : "";
    const bar = document.createElement("span");
    bar.className = "bar-fill";
    bar.style.height = (v / max * 100).toFixed(1) + "%";
    const label = document.createElement("span");
    label.className = "bar-label";
    label.textContent = labelOf(r);
    col.append(num, bar, label);
    wrap.appendChild(col);
  }
  host.appendChild(wrap);
}

/* 横向排名条：名称 + 占比条 + 数值 */
function renderRankList(host, rows, nameOf, valueOf, limit = 10) {
  host.innerHTML = "";
  if (!rows.length) {
    showEmpty(host, "暂无数据。", "inbox");
    return;
  }
  const top = rows.slice().sort((a, b) => valueOf(b) - valueOf(a)).slice(0, limit);
  const total = rows.reduce((s, r) => s + valueOf(r), 0) || 1;
  const frag = document.createDocumentFragment();
  for (const r of top) {
    const v = valueOf(r);
    const item = document.createElement("div");
    item.className = "rank-row";
    const name = document.createElement("span");
    name.className = "rank-name";
    name.textContent = nameOf(r);
    name.title = nameOf(r);
    const track = document.createElement("span");
    track.className = "rank-track";
    const fill = document.createElement("span");
    fill.className = "rank-fill";
    fill.style.width = Math.min(100, v / total * 100).toFixed(1) + "%";
    track.appendChild(fill);
    const amount = document.createElement("span");
    amount.className = "rank-val";
    amount.textContent = fmtBytes(v);
    const pct = document.createElement("span");
    pct.className = "rank-pct";
    pct.textContent = (v / total * 100).toFixed(0) + "%";
    item.append(name, track, amount, pct);
    frag.appendChild(item);
  }
  host.appendChild(frag);
}

/* 按字节聚合到某个字段（如出口、规则），用于分布统计 */
function aggregateBy(rows, keyOf) {
  const map = new Map();
  for (const r of rows) {
    const k = keyOf(r) || "—";
    const cur = map.get(k) || { name: k, up: 0, down: 0 };
    cur.up += r.up || 0;
    cur.down += r.down || 0;
    map.set(k, cur);
  }
  return [...map.values()];
}

function renderStats(d) {
  const days = statsDays(d);
  const sum = statsSum(days);
  const dailyAvg = days.length ? sum.total / days.length : 0;
  const peak = days.slice().sort((a, b) => ((b.up || 0) + (b.down || 0)) - ((a.up || 0) + (a.down || 0)))[0];
  const upRatio = sum.total ? (sum.up / sum.total * 100).toFixed(1) : "0.0";

  const kpis = $("stats-kpis");
  kpis.innerHTML = "";
  kpis.append(
    statsKpiCard("区间总量", fmtBytes(sum.total), `${days.length} 天`),
    statsKpiCard("下行", fmtBytes(sum.down), `上行 ${upRatio}%`, "is-down"),
    statsKpiCard("上行", fmtBytes(sum.up), "", "is-up"),
    statsKpiCard("日均", fmtBytes(dailyAvg), "按有记录天数"),
    statsKpiCard("单日峰值", peak ? fmtBytes((peak.up || 0) + (peak.down || 0)) : "—", peak ? peak.day : "", "is-peak"),
  );

  renderBarChart(
    $("stats-daily"), days,
    (r) => (r.up || 0) + (r.down || 0),
    (r) => r.day.slice(5),
    fmtBytes,
  );

  // 今日分时段：用 timeline 的分钟点聚合成小时，只看所选日期（默认今天）
  const dayKey = state.day || d.day;
  const dayStart = new Date(dayKey + "T00:00:00").getTime();
  const dayEnd = dayStart + 86400000;
  const hours = new Array(24).fill(0);
  for (const p of (d.timeline || [])) {
    const ts = p.minute * 60000;
    if (ts >= dayStart && ts < dayEnd) {
      hours[new Date(ts).getHours()] += (p.up || 0) + (p.down || 0);
    }
  }
  renderBarChart(
    $("stats-hours"),
    hours.map((v, h) => ({ h, v })),
    (r) => r.v,
    (r) => String(r.h).padStart(2, "0"),
    fmtBytes,
  );

  // 排行与分布：后端已按筛选返回 procs/hosts/routes，统计页复用
  renderRankList($("stats-procs"), d.procs || [], (r) => r.proc, (r) => (r.up || 0) + (r.down || 0));
  renderRankList($("stats-hosts"), d.hosts || [], (r) => r.host, (r) => (r.up || 0) + (r.down || 0));

  const proxies = aggregateBy(d.routes || [], (r) => (isDirect(r.proxy) ? "直连" : r.proxy));
  renderRankList($("stats-proxies"), proxies, (r) => r.name, (r) => r.up + r.down);

  const rules = aggregateBy(d.routes || [], (r) => r.rule || "Match");
  renderRankList($("stats-rules"), rules, (r) => r.name, (r) => r.up + r.down);
}

function renderRecords() {
  const host = $("table-records");
  const rows = state.records;

  if (!rows.length) {
    return emptyTable(host, "没有匹配的记录，试试换个日期，或者清空搜索与筛选条件。", "search");
  }

  renderTable(host, {
    compact: true,
    columns: [
      { title: "日期", width: "92px", render: (r) => `<span class="cell-mono dim">${esc(r.day)}</span>` },
      { title: "进程", width: "150px", render: (r) => `<span class="cell-name">${esc(r.proc)}</span>` },
      { title: "域名", render: (r) => `<span class="cell-name" title="${esc(r.host)}">${esc(r.host)}</span>` },
      {
        title: "出口",
        width: "168px",
        render: (r) => createTag({
          label: isDirect(r.proxy) ? "直连" : r.proxy,
          variant: isDirect(r.proxy) ? "neutral" : "success",
        }).el,
      },
      {
        title: "规则",
        width: "132px",
        render: (r) => `<span class="cell-mono dim" title="${esc(r.rule_payload ? r.rule + "/" + r.rule_payload : r.rule)}">${
          esc(r.rule_payload ? `${r.rule}/${r.rule_payload}` : (r.rule || "—"))}</span>`,
      },
      { title: "下行", align: "right", width: "78px", render: (r) => `<span class="num-down">${fmtBytes(r.down)}</span>` },
      { title: "上行", align: "right", width: "78px", render: (r) => `<span class="num-up">${fmtBytes(r.up)}</span>` },
      { title: "次数", align: "right", width: "62px", render: (r) => r.hits || 0 },
      { title: "最后活动", align: "right", width: "76px", render: (r) => `<span class="cell-mono dim">${r.last_seen ? fmtTime(r.last_seen) : "—"}</span>` },
    ],
    rows,
  });
}

function renderEvents(d) {
  const host = $("events-host");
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

  host.innerHTML = "";

  if (!evs.length) {
    host.appendChild(createEmpty({ description: "暂无事件记录", icon: "clock" }).el);
    return;
  }

  const tl = createTimeline({
    items: evs.map((e) => ({
      title: e.message,
      timestamp: fmtTime(e.ts),
      status: e.kind === "alert" ? "err" : e.kind === "node" ? "warn" : "muted",
    })),
  });

  // 告警行整行标红，让它在事件流里一眼可辨
  evs.forEach((e, i) => {
    const item = tl.el.children[i];
    if (item && e.kind === "alert") item.classList.add("is-alert");
  });

  host.appendChild(tl.el);
}

/* ══════════════════════════ Clash Verge ══════════════════════════ */

function clashKpi(label, value, sub, cls) {
  return `<div class="stat-kpi ${cls || ""}">
    <div class="stat-kpi__label">${esc(label)}</div>
    <div class="stat-kpi__value">${esc(value)}</div>
    <div class="stat-kpi__sub">${esc(sub || "")}</div>
  </div>`;
}

function renderClashStatus(s) {
  if (!s) return;
  $("clash-kpis").innerHTML = [
    clashKpi("内核状态", s.online ? "在线" : (s.error ? "离线" : "未知"), s.version ? "mihomo " + s.version : "", s.online ? "is-ok" : "is-err"),
    clashKpi("当前节点", s.currentNode || "—", s.mode ? "模式 " + s.mode : "", "is-brand"),
    clashKpi("代理节点", s.proxyCount || 0, "个", ""),
    clashKpi("分流规则", s.rules || 0, "条", ""),
    clashKpi("活跃连接", s.connections || 0, "条", ""),
    clashKpi("TUN 模式", s.tun && s.tun.enable ? "已开启" : "关闭", s.tun && s.tun.stack ? "栈 " + s.tun.stack : "", s.tun && s.tun.enable ? "is-peak" : ""),
  ].join("");

  const c = s.config || {};
  const kv = (k, v) => `<div class="kv"><span>${esc(k)}</span><b>${esc(v == null || v === "" ? "—" : v)}</b></div>`;
  $("clash-config").innerHTML =
    kv("HTTP 混合端口", c.mixedPort) +
    kv("SOCKS 端口", c.socksPort) +
    kv("模式", s.mode) +
    kv("允许局域网", c.allowLan ? "是" : "否") +
    kv("IPv6", c.ipv6 ? "开启" : "关闭") +
    kv("日志级别", c.logLevel) +
    kv("系统代理", s.pipe ? "命名管道已连接" : "未连接") +
    (s.configError ? `<p class="cover-note is-err">读取内核配置失败：${esc(s.configError)}</p>` : "");

  const t = s.tun;
  if (t) {
    const exclude = (t["route-exclude-address"] || []).join(", ");
    $("clash-tun").innerHTML =
      kv("启用", t.enable ? "是" : "否") +
      kv("设备名", t.device) +
      kv("网络栈", t.stack) +
      kv("自动路由", t["auto-route"] ? "是" : "否") +
      kv("自动检测网卡", t["auto-detect-interface"] ? "是" : "否") +
      kv("虚拟地址", (t["inet4-address"] || []).join(", ")) +
      `<div class="kv kv--stack"><span>路由排除</span><b>${esc(exclude || "—")}</b></div>`;
  } else {
    $("clash-tun").innerHTML = `<p class="cover-note">未获取到 TUN 信息</p>`;
  }

  const groups = s.groups || [];
  if (!groups.length) {
    $("clash-groups").innerHTML = `<p class="cover-note">暂无代理组数据</p>`;
  } else {
    $("clash-groups").innerHTML = `<div class="clash-group-list">` + groups.map((g) => `
      <div class="clash-group">
        <span class="clash-group-name">${esc(g.name)}</span>
        <span class="clash-group-now">${esc(g.now || "—")}</span>
        <span class="clash-group-meta">${g.count || 0} 个候选 · ${esc(g.type || "")}</span>
      </div>`).join("") + `</div>`;
  }
}

function renderClashProxies(d) {
  if (!d) return;
  $("clash-proxy-count").textContent = `${d.nodeCount} 节点 / ${d.groupCount} 组`;
  $("clash-node-count").textContent = `(${d.nodeCount})`;

  const q = ($("clash-proxy-search").value || "").trim().toLowerCase();
  const match = (name, type) => !q || (name || "").toLowerCase().includes(q) || (type || "").toLowerCase().includes(q);

  const groups = (d.groups || []).filter((g) => match(g.name, g.type));
  $("clash-proxy-groups").innerHTML = groups.length
    ? `<div class="clash-group-list">` + groups.map((g) => `
        <div class="clash-group">
          <span class="clash-group-name">${esc(g.name)} <small>${esc(g.type)}</small></span>
          <span class="clash-group-now">→ ${esc(g.now || "—")}</span>
          <span class="clash-group-meta">${(g.all || []).length} 个候选</span>
        </div>`).join("") + `</div>`
    : "";

  const nodes = (d.nodes || []).filter((n) => match(n.name, n.type));
  const cols = [
    { title: "节点名", width: "38%", render: (r) => esc(r.name) },
    { title: "类型", width: "14%", render: (r) => `<span class="cell-tag">${esc(r.type)}</span>` },
    { title: "状态", width: "10%", render: (r) => `<span class="cell-tag ${r.alive ? "is-ok" : "is-err"}">${r.alive ? "正常" : "失效"}</span>` },
    { title: "延迟", width: "18%", render: (r) => {
      const h = r.history || [];
      const last = h.length ? h[h.length - 1].delay : null;
      return last ? `<span class="cell-mono">${esc(last)} ms</span>` : `<span class="dim">—</span>`;
    } },
    { title: "供应商", width: "20%", render: (r) => `<span class="dim">${esc(r.provider || "—")}</span>` },
  ];
  $("clash-nodes").innerHTML = simpleTable(cols, nodes.slice(0, 300));
}

function renderClashRules(d) {
  if (!d) return;
  $("clash-rule-count").textContent = `${d.total} 条规则`;
  const q = ($("clash-rule-search").value || "").trim().toLowerCase();
  const rows = (d.rules || []).filter((r) =>
    !q || [r.type, r.payload, r.proxy].some((x) => (x || "").toLowerCase().includes(q))
  );
  const cols = [
    { title: "#", width: "44px", render: (r, i) => `<span class="cell-mono dim">${i}</span>` },
    { title: "类型", width: "16%", render: (r) => `<span class="cell-tag">${esc(r.type)}</span>` },
    { title: "匹配内容", width: "32%", render: (r) => esc(r.payload) },
    { title: "出口", width: "20%", render: (r) => `<span class="cell-mono">${esc(r.proxy)}</span>` },
    { title: "命中", width: "12%", render: (r) => `<span class="cell-mono ${r.hit ? "is-ok" : "dim"}">${r.hit}</span>` },
    { title: "未命中", width: "12%", render: (r) => `<span class="cell-mono dim">${r.miss}</span>` },
  ];
  $("clash-rules").innerHTML = simpleTable(cols, rows.slice(0, 400));
}

function renderClashFiles(meta) {
  if (!meta) return;
  const list = meta.files || [];
  $("clash-file-list").innerHTML = `<div class="clash-dir">${esc(meta.dir)}</div>` + list.map((f) => `
    <button class="clash-file-item ${f.exists ? "" : "is-missing"}" data-key="${esc(f.key)}">
      <span class="clash-file-name">${esc(f.label)}</span>
      <span class="clash-file-size">${f.exists ? fmtBytes(f.size) : "不存在"}</span>
    </button>`).join("") + `
    <div class="clash-dir-note">当前生效配置：<b>${esc(meta.current || "—")}</b></div>`;

  list.forEach((f) => {
    if (!f.exists) return;
    const btn = $("clash-file-list").querySelector(`[data-key="${f.key}"]`);
    btn.addEventListener("click", () => loadClashFile(f.key));
  });
  // 默认加载当前 profile
  if (meta.current && !state._clashFileLoaded) {
    state._clashFileLoaded = true;
    const key = list.find((f) => f.key.includes(meta.current))?.key || list[0]?.key;
    if (key) loadClashFile(key);
  }
}

async function loadClashFile(key) {
  try {
    const r = await fetch("/api/clash/file?key=" + encodeURIComponent(key));
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
    $("clash-file-head").innerHTML = `<b>${esc(j.label)}</b> <span class="dim">${esc(j.path)} · ${j.lines} 行 · 已遮盖敏感字段</span>`;
    $("clash-file-content").textContent = j.content;
    $("clash-file-list").querySelectorAll(".clash-file-item").forEach((b) =>
      b.classList.toggle("is-active", b.dataset.key === key)
    );
  } catch (e) {
    $("clash-file-content").textContent = "加载失败：" + e.message;
  }
}

function renderQuota(q) {
  if (!q) return;
  const l = q.local || {};
  const today = l.today || {};
  const month = l.month || {};
  const last30 = l.last30 || {};
  $("quota-kpis").innerHTML = [
    clashKpi("今日消耗", fmtBytes(today.total), `${today.hits || 0} 次命中`, "is-brand"),
    clashKpi("本月消耗", fmtBytes(month.total), month.label || "", "is-peak"),
    clashKpi("近 30 天", fmtBytes(last30.total), `${last30.days || 0} 天有数据`, ""),
    clashKpi("今日下行", fmtBytes(today.down), "↑ " + fmtBytes(today.up), ""),
  ].join("");

  const rows = [
    { 范围: "今日 (" + (q.local ? new Date().toLocaleDateString("zh-CN") : "") + ")", 上行: today.up, 下行: today.down, 合计: today.total, 命中: today.hits },
    { 范围: "本月 (" + (month.label || "") + ")", 上行: month.up, 下行: month.down, 合计: month.total, 命中: month.hits },
    { 范围: "近 30 天", 上行: last30.up, 下行: last30.down, 合计: last30.total, 命中: last30.hits },
  ];
  const cols = [
    { title: "范围", width: "30%", render: (r) => esc(r.范围) },
    { title: "上行", width: "18%", render: (r) => fmtBytes(r.上行) },
    { title: "下行", width: "18%", render: (r) => fmtBytes(r.下行) },
    { title: "合计", width: "20%", render: (r) => `<b>${fmtBytes(r.合计)}</b>` },
    { title: "命中", width: "14%", render: (r) => esc(r.命中 || 0) },
  ];
  $("quota-local").innerHTML = simpleTable(cols, rows);

  // 订阅
  const sub = q.subscription || {};
  if (sub.url) $("quota-sub-url").value = sub.url;
  if (sub.name) $("quota-sub-name").value = sub.name;

  const r = q.remote;
  let html = "";
  if (!r) {
    html = `<p class="cover-note">未配置订阅地址。填入订阅/用户信息接口地址后点「保存并查询」。</p>`;
  } else if (r.error) {
    html = `<p class="cover-note is-err">拉取失败：${esc(r.error)}</p>`;
  } else if (r.format === "json") {
    const d = r.data || {};
    // 常见机场 API 字段
    const total = d.plan_traffic || d.total_traffic || d.traffic || d.total;
    const used = d.traffic_used || d.used || d.download;
    const remain = d.remaining_traffic || d.remain || (total != null && used != null ? total - used : null);
    html = `<div class="quota-remote">
      <div class="kv"><span>套餐总量</span><b>${total != null ? fmtBytes(total) : "—"}</b></div>
      <div class="kv"><span>已用</span><b>${used != null ? fmtBytes(used) : "—"}</b></div>
      <div class="kv"><span>剩余</span><b class="is-peak">${remain != null ? fmtBytes(remain) : "—"}</b></div>
      <div class="kv"><span>原始字段</span><b class="dim">${esc(Object.keys(d).slice(0, 12).join(", "))}</b></div>
    </div>`;
  } else {
    html = `<p class="cover-note">订阅内容为节点列表（base64，${fmtBytes(r.bytes)}），未直接包含流量字段。</p>
      ${r.hint ? `<p class="cover-note dim">${esc(r.hint)}</p>` : ""}`;
  }
  $("quota-sub-result").innerHTML = html;
}

/* 渲染一个简单表（Clash 视图用，沿用台账页列结构样式） */
function simpleTable(cols, rows) {
  if (!rows.length) return `<p class="cover-note">无数据</p>`;
  const head = `<div class="table-row table-head">${cols.map((c) => `<span style="flex:${c.width || "1"}">${esc(c.title)}</span>`).join("")}</div>`;
  const body = rows.map((r, i) => `<div class="table-row">${cols.map((c) => `<span style="flex:${c.width || "1"}">${c.render(r, i)}</span>`).join("")}</div>`).join("");
  return `<div class="table">${head}${body}</div>`;
}

async function fetchClash(view) {
  const v = view || state.clashView;
  try {
    if (v === "status") {
      const j = await (await fetch("/api/clash/status")).json();
      renderClashStatus(j);
    } else if (v === "proxies") {
      const j = await (await fetch("/api/clash/proxies")).json();
      state.clashData = state.clashData || {};
      state.clashData.proxies = j;
      renderClashProxies(j);
    } else if (v === "rules") {
      const j = await (await fetch("/api/clash/rules")).json();
      state.clashData = state.clashData || {};
      state.clashData.rules = j;
      renderClashRules(j);
    } else if (v === "files") {
      const j = await (await fetch("/api/clash/files")).json();
      renderClashFiles(j);
    } else if (v === "quota") {
      const j = await (await fetch("/api/clash/quota")).json();
      renderQuota(j);
    }
  } catch (e) {
    // 单个视图失败不影响其他
  }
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
  } catch {
    ui.status.el.className = "rui-badge rui-badge--danger";
    ui.status.el.querySelector(".rui-status-dot").className = "rui-status-dot rui-status-dot--err";
    ui.status.setLabel("服务未响应");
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

function refresh() {
  fetchData();
  if (state.tab === "records") fetchRecords();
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
  if (state.tab === "stats") renderStats(d);
  if (state.tab === "records") renderRecords();
}

/* ══════════════════════════ 交互 ══════════════════════════ */

function activateTab(name, updateHash) {
  if (!TABS.includes(name)) name = "chain";
  state.tab = name;
  ui.tabs.setValue(name);
  document.querySelectorAll(".panel").forEach((p) => p.classList.add("is-hidden"));
  const panel = $("panel-" + name);
  if (panel) panel.classList.remove("is-hidden");
  if (updateHash) syncUrl();
  if (name === "stats" && state.data) renderStats(state.data);
  if (name === "records") fetchRecords();
  if (name === "clash") fetchClash(state.clashView);
}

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

/* 统计页时间范围 */
document.querySelectorAll("#stats-range .seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#stats-range .seg-btn").forEach((b) => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    const r = btn.dataset.r;
    state.statsRange = r === "all" ? "all" : Number(r);
    if (state.data) renderStats(state.data);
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

let searchTimer = null;

function resetFilters() {
  state.q = "";
  state.exit = "";
  state.rule = "";
  state.filter = "all";
  ui.search.setValue("");
  ui.exit.setValue("");
  ui.rule.setValue("");
  document.querySelectorAll("#chain-filter .seg-btn").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.f === "all");
  });
  syncFilterControls();
  syncUrl();
  refresh();
  toast.info("已清空筛选");
}

/* 点击行 / 标签继续筛选 */
document.addEventListener("click", (e) => {
  const ruleTag = e.target.closest("[data-rule]");
  if (ruleTag) {
    const v = ruleTag.dataset.rule;
    state.rule = state.rule === v ? "" : v;
    ui.rule.setValue(state.rule);
    syncFilterControls();
    syncUrl();
    refresh();
    return;
  }

  const procRow = e.target.closest("tr[data-proc]");
  if (procRow) {
    state.q = procRow.dataset.proc;
    ui.search.setValue(state.q);
    syncFilterControls();
    activateTab("records", true);
    refresh();
    return;
  }

  const hostRow = e.target.closest("tr[data-host]");
  if (hostRow) {
    state.q = hostRow.dataset.host;
    ui.search.setValue(state.q);
    syncFilterControls();
    activateTab("records", true);
    refresh();
  }
});

/* 快捷键：1-7 切换标签，/ 聚焦搜索，Esc 清空搜索 */
document.addEventListener("keydown", (e) => {
  const inField = e.target.matches("input, textarea, select");
  if (inField) {
    if (e.key === "Escape" && e.target === ui.search.el) {
      state.q = "";
      ui.search.setValue("");
      syncFilterControls();
      refresh();
    }
    return;
  }
  const idx = ["1", "2", "3", "4", "5", "6", "7"].indexOf(e.key);
  if (idx >= 0) {
    activateTab(TABS[idx], true);
    return;
  }
  if (e.key === "/") {
    e.preventDefault();
    ui.search.el.focus();
  }
});

/* ══════════════════════════ Clash 交互 ══════════════════════════ */

/* Clash 视图切换 */
document.querySelectorAll("#clash-refresh .seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#clash-refresh .seg-btn").forEach((b) => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    state.clashView = btn.dataset.view;
    document.querySelectorAll(".clash-view").forEach((v) => v.classList.add("is-hidden"));
    const view = $("clash-view-" + state.clashView);
    if (view) view.classList.remove("is-hidden");
    fetchClash(state.clashView);
  });
});

/* 代理节点搜索（本地过滤已缓存数据） */
let clashProxyTimer = null;
$("clash-proxy-search").addEventListener("input", () => {
  clearTimeout(clashProxyTimer);
  clashProxyTimer = setTimeout(() => {
    const r = state.clashData && state.clashData.proxies;
    if (r) renderClashProxies(r);
  }, 150);
});

/* 规则搜索（本地过滤已缓存数据） */
let clashRuleTimer = null;
$("clash-rule-search").addEventListener("input", () => {
  clearTimeout(clashRuleTimer);
  clashRuleTimer = setTimeout(() => {
    const r = state.clashData && state.clashData.rules;
    if (r) renderClashRules(r);
  }, 150);
});

/* 保存订阅地址并查询余额 */
$("quota-sub-save").addEventListener("click", async () => {
  const btn = $("quota-sub-save");
  const url = $("quota-sub-url").value.trim();
  const name = $("quota-sub-name").value.trim();
  btn.disabled = true;
  btn.textContent = "查询中…";
  try {
    const r = await fetch("/api/clash/subscription", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, name }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
    await fetchClash("quota");
    toast.info(j.remote && j.remote.error ? "已保存，但拉取失败：" + j.remote.error : "已保存并查询");
  } catch (e) {
    alert("保存失败：" + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "保存并查询";
  }
});

/* ══════════════════════════ 启动 ══════════════════════════ */

buildTopbar();
buildTabs();
buildFilters();

ui.cover = createProgress({ percent: 100, showText: false, className: "cover-progress" });
ui.coverLabel = $("cover-pct");
$("cover-host").appendChild(ui.cover.el);

initTooltip();
wireSort("sort-procs", "sortProcs");
wireSort("sort-hosts", "sortHosts");

activateTab(readUrl(), false);
syncFilterControls();
fetchData();
setInterval(fetchData, 2000);
