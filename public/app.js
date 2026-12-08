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

const TABS = ["chain", "procs", "hosts", "routes", "records"];

const state = {
  tab: "chain",
  filter: "all",
  data: null,
  records: [],
  day: "",
  loading: false,
  sortProcs: "total",
  sortHosts: "total",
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
  if (name === "records") fetchRecords();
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

/* 快捷键：1-5 切换标签，/ 聚焦搜索，Esc 清空搜索 */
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
  const idx = ["1", "2", "3", "4", "5"].indexOf(e.key);
  if (idx >= 0) {
    activateTab(TABS[idx], true);
    return;
  }
  if (e.key === "/") {
    e.preventDefault();
    ui.search.el.focus();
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
