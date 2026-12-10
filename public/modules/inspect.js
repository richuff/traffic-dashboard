"use strict";

/**
 * 单条 (进程, 域名) 的流量排查抽屉。
 * 从台账行上的「排查」按钮进入，用 /api/inspect 拉取多维度拆解，
 * 回答「这条记录为什么消耗这么多」。
 */

import { createDrawer, createButton } from "/vendor/richuff-ui/vanilla/index.js";
import { esc, fmtBytes, fmtDate, fmtTime, isAbortError, isDirect, splitNodeLabel } from "../utils/format.js";
import { showEmpty, showError, showLoading } from "../utils/feedback.js";
import { renderBarChart, renderDonutChart, renderLineChart, renderRankList } from "../utils/charts.js";
import { renderTable } from "../utils/table.js";
import { fetchInspectApi, fetchConnsApi } from "../api.js";
import { state } from "../state.js";

let activeDrawer = null;

/* 实时连接明细的轮询句柄 */
let connPollTimer = 0;
let connUI = null;
let connProc = "";
let connHost = "";
let connDay = "";

function sec(title, extra = "") {
  const el = document.createElement("section");
  el.className = "inspect-sec";
  el.innerHTML = `<h4 class="stats-block-title">${esc(title)}${extra ? `<span class="inspect-sec__extra">${extra}</span>` : ""}</h4>`;
  return el;
}

function kv(label, value, cls = "") {
  const row = document.createElement("div");
  row.className = "kv" + (cls ? " " + cls : "");
  row.innerHTML = `<span>${esc(label)}</span><b>${value}</b>`;
  return row;
}

function readableMinute(minute) {
  const d = new Date(Number(minute) * 60000);
  if (Number.isNaN(d.getTime())) return "—";
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function renderKpis(body, o) {
  const total = (o.up || 0) + (o.down || 0);
  const grid = document.createElement("div");
  grid.className = "inspect-kpis";
  grid.innerHTML = [
    ["合计流量", fmtBytes(total), ""],
    ["下行", fmtBytes(o.down), "num-down"],
    ["上行", fmtBytes(o.up), "num-up"],
    ["发起次数", Number(o.hits || 0).toLocaleString("en-US"), ""],
    ["跨天数", Number(o.days || 0) + " 天", ""],
    ["活跃跨度", o.first_seen ? fmtDate(o.first_seen) + " → " + fmtDate(o.last_seen) : "—", "is-wide"],
  ].map(([k, v, c]) => `<div class="inspect-kpi"><span>${esc(k)}</span><b class="${c}">${v}</b></div>`).join("");
  body.appendChild(grid);
}

function renderBreakdown(body, title, rows, nameOf, chartKind) {
  if (!rows || !rows.length) return;
  const s = sec(title);
  const valueOf = (r) => (r.up || 0) + (r.down || 0);

  if (chartKind === "donut") {
    const chart = document.createElement("div");
    chart.className = "stats-chart rui-chart--donut-host inspect-chart";
    s.appendChild(chart);
    renderDonutChart(chart, rows, nameOf, valueOf);
  } else if (chartKind === "bar") {
    const chart = document.createElement("div");
    chart.className = "stats-chart inspect-chart";
    s.appendChild(chart);
    renderBarChart(chart, rows, valueOf, (r) => (r.day || "").slice(5), fmtBytes);
  }

  const list = document.createElement("div");
  list.className = "inspect-rank";
  s.appendChild(list);
  renderRankList(list, rows, nameOf, valueOf, 8);
  body.appendChild(s);
}

function renderAlerts(body, alerts) {
  const s = sec("相关流量告警", alerts.length ? `${alerts.length} 条` : "");
  if (!alerts.length) {
    showEmpty(s, "这条组合没有触发过流量异常告警。", "shield-check");
  } else {
    const list = document.createElement("div");
    list.className = "inspect-alerts";
    for (const ev of alerts) {
      const row = document.createElement("div");
      row.className = "inspect-alert";
      row.innerHTML =
        `<span class="inspect-alert__time mono">${fmtDate(ev.ts)} ${fmtTime(ev.ts)}</span>` +
        `<span class="inspect-alert__msg">${esc(ev.message)}</span>`;
      list.appendChild(row);
    }
    s.appendChild(list);
  }
  body.appendChild(s);
}

function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60);
  if (m < 60) return m + "m";
  const h = Math.floor(m / 60);
  if (h < 24) return h + "h" + (m % 60 ? (m % 60) + "m" : "");
  return Math.floor(h / 24) + "d" + (h % 24 ? (h % 24) + "h" : "");
}

/* ── 连接明细：实时（存活）+ 历史（conn_log 最近 7 天） ── */

function targetCell(r) {
  const host = r.host || r.destIP || "(未知)";
  const ep = [r.destIP, r.destPort].filter(Boolean).join(":");
  const sub = ep && ep !== host ? `<span class="inspect-conns-ep">${esc(ep)}</span>` : "";
  return { html: `${esc(host)}${sub}` };
}

function renderLiveRows(ui, data) {
  const rows = (data && data.live) || [];
  ui.extra.textContent = `实时 · ${rows.length} 条活跃连接 · 3s 刷新`;

  const paths = [...new Set(rows.map((r) => r.procPath).filter(Boolean))];
  ui.meta.textContent = paths.length ? "进程路径：" + paths.slice(0, 2).join("；") : "";
  ui.meta.title = paths.join("\n");

  if (!rows.length) {
    showEmpty(ui.tableHost, "该组合当前没有活跃连接。", "wifi-off");
    return;
  }

  const now = Date.now();
  renderTable(ui.tableHost, {
    compact: true,
    columns: [
      { title: "目标", render: targetCell, titleOf: (r) => [r.host, r.destIP, r.destPort].filter(Boolean).join(" ") },
      { title: "协议", render: (r) => [r.network, r.type].filter(Boolean).join("/") || "—" },
      {
        title: "出口",
        render: (r) => (isDirect(r.proxy) ? "直连" : splitNodeLabel(r.proxy).main),
        titleOf: (r) => (r.chains && r.chains.length ? r.chains.join(" ⇐ ") : r.proxy),
      },
      {
        title: "命中规则",
        render: (r) => r.rule + (r.rulePayload ? ` (${r.rulePayload})` : ""),
        titleOf: (r) => r.rule + (r.rulePayload ? ` ${r.rulePayload}` : ""),
      },
      { title: "上行", align: "right", render: (r) => fmtBytes(r.up) },
      { title: "下行", align: "right", render: (r) => fmtBytes(r.down) },
      { title: "持续", align: "right", render: (r) => fmtDuration(now - (Date.parse(r.start) || now)) },
    ],
    rows,
  });
}

function renderHistoryRows(ui, data) {
  const rows = (data && data.history) || [];
  ui.extra.textContent = `${rows.length} 条 · 最近 7 天`;
  if (!rows.length) {
    showEmpty(ui.tableHost, "最近 7 天没有该组合的连接明细（只记录传输过数据的连接）。", "wifi-off");
    return;
  }
  renderTable(ui.tableHost, {
    compact: true,
    columns: [
      {
        title: "开始",
        width: "112px",
        render: (r) => ({ html: `<span class="cell-mono dim">${r.start ? fmtDate(r.start) + " " + fmtTime(r.start) : "—"}</span>` }),
      },
      { title: "目标", render: targetCell, titleOf: (r) => [r.host, r.destIP, r.destPort].filter(Boolean).join(" ") },
      { title: "协议", width: "92px", render: (r) => [r.network, r.type].filter(Boolean).join("/") || "—" },
      {
        title: "出口",
        width: "120px",
        render: (r) => (isDirect(r.proxy) ? "直连" : splitNodeLabel(r.proxy).main),
        titleOf: (r) => (r.chains && r.chains.length ? r.chains.join(" ⇐ ") : r.proxy),
      },
      {
        title: "命中规则",
        width: "140px",
        render: (r) => r.rule + (r.rulePayload ? ` (${r.rulePayload})` : ""),
        titleOf: (r) => r.rule + (r.rulePayload ? ` ${r.rulePayload}` : ""),
      },
      { title: "上行", align: "right", width: "70px", render: (r) => fmtBytes(r.up) },
      { title: "下行", align: "right", width: "70px", render: (r) => fmtBytes(r.down) },
      {
        title: "持续",
        align: "right",
        width: "64px",
        render: (r) => fmtDuration((r.lastSeen || 0) - (r.start || 0)),
      },
    ],
    rows,
  });
}

async function refreshConnsOnce() {
  if (!connUI) return;
  try {
    const res = await fetchConnsApi({ proc: connProc, host: connHost, day: connDay });
    if (res.skipped || res.aborted || !connUI) return;
    renderLiveRows(connUI.live, res.data);
    renderHistoryRows(connUI.history, res.data);
  } catch {
    /* 明细刷新失败不打断排查 */
  }
}

function stopConnsPolling() {
  if (connPollTimer) clearInterval(connPollTimer);
  connPollTimer = 0;
  connUI = null;
}

function makeSubSection(title, extraText, noteText, body) {
  const s = sec(title);
  const extra = document.createElement("span");
  extra.className = "inspect-sec__extra";
  extra.textContent = extraText;
  s.querySelector(".stats-block-title").appendChild(extra);

  const meta = document.createElement("div");
  meta.className = "inspect-conns-meta";
  s.appendChild(meta);

  const tableHost = document.createElement("div");
  tableHost.className = "table-wrap";
  s.appendChild(tableHost);

  if (noteText) {
    const note = document.createElement("p");
    note.className = "panel-desc";
    note.textContent = noteText;
    s.appendChild(note);
  }
  body.appendChild(s);
  showLoading(tableHost, 3);
  return { extra, meta, tableHost };
}

function startConnsPolling(body, proc, host, day) {
  const live = makeSubSection(
    "活跃连接明细", "实时 · 3s 刷新",
    "仅对此刻仍存活的连接可见；Clash 只提供连接元数据（目标、端口、命中规则、收发字节），HTTPS 内容端到端加密，看不到报文正文。",
    body
  );
  const history = makeSubSection(
    "历史连接明细", "最近 7 天",
    "连接关闭后仍可回看具体连到了哪里、传了多少；连接元数据来自内核，不含报文正文。",
    body
  );

  stopConnsPolling();
  connUI = { live, history };
  connProc = proc;
  connHost = host;
  connDay = day || "";
  refreshConnsOnce();
  connPollTimer = setInterval(refreshConnsOnce, 3000);
}

function renderContent(body, data) {
  body.innerHTML = "";
  renderKpis(body, data.overview || {});

  // 解释性提示：把「多」拆成几个维度
  const hint = document.createElement("div");
  hint.className = "inspect-hint";
  const o = data.overview || {};
  const avg = o.hits ? Math.round(((o.up || 0) + (o.down || 0)) / o.hits) : 0;
  hint.innerHTML =
    `<b>怎么看：</b>总计 ${fmtBytes((o.up || 0) + (o.down || 0))}，平均每轮 ${fmtBytes(avg)}；` +
    `下行 / 上行 ${o.down ? ((o.down / Math.max(1, o.up + o.down)) * 100).toFixed(0) : 0}% / ${o.up ? ((o.up / Math.max(1, o.up + o.down)) * 100).toFixed(0) : 0}%。` +
    `下面按出口、规则、网络和天数拆解，并给出最近 48 小时的分钟级曲线。`;
  body.appendChild(hint);

  startConnsPolling(body, data.proc, data.host, data.day);

  renderBreakdown(body, "出口分布", data.byExit, (r) => (isDirect(r.name) ? (r.name === "REJECT" ? "REJECT" : "直连") : splitNodeLabel(r.name).main), "donut");
  renderBreakdown(body, "命中规则", data.byRule, (r) => r.name);
  renderBreakdown(body, "网络类型", data.byNetwork, (r) => r.name);

  // 分钟级趋势：minute_agg 只有最近 48 小时，按日查看时已由服务端裁剪
  const trend = sec("分钟级趋势", (data.minutes || []).length ? "最近 48 小时" : "");
  const chart = document.createElement("div");
  chart.className = "stats-chart stats-chart--line inspect-chart";
  trend.appendChild(chart);
  if (!(data.minutes || []).length) {
    showEmpty(chart, "这条组合最近 48 小时没有分钟级流量记录。", "activity");
  } else {
    const mins = data.minutes;
    const step = Math.max(1, Math.ceil(mins.length / 240));
    const rows = [];
    for (let i = 0; i < mins.length; i += step) {
      const m = mins[i];
      rows.push({ label: readableMinute(m.minute), down: m.down || 0, up: m.up || 0 });
    }
    if (rows.length && rows.length < 2) rows.push({ ...rows[0], label: rows[0].label });
    renderLineChart(chart, rows);
  }
  body.appendChild(trend);

  renderBreakdown(body, "按天分布", data.byDay, (r) => r.day, "bar");
  renderAlerts(body, data.alerts || []);
}

async function load(body, proc, host, day) {
  showLoading(body, 8);
  try {
    const res = await fetchInspectApi({ proc, host, day });
    if (res.skipped || res.aborted) return;
    if (res.data && res.data.error) {
      showError(body, res.data.error, () => load(body, proc, host, day));
      return;
    }
    renderContent(body, res.data || {});
  } catch (e) {
    if (isAbortError(e)) return;
    showError(body, "加载排查详情失败：" + e.message, () => load(body, proc, host, day));
  }
}

/** 打开排查抽屉。scopeDay 为台账行的日期，切到「全部」时传空。 */
export function openInspect(proc, host, scopeDay = "") {
  if (activeDrawer) {
    activeDrawer.close();
    activeDrawer = null;
  }

  const body = document.createElement("div");
  body.className = "inspect-body";

  const scopeBar = document.createElement("div");
  scopeBar.className = "inspect-scope";
  const label = document.createElement("span");
  label.className = "dim";
  label.textContent = "范围";
  const btnDay = createButton({ label: scopeDay || "该日", variant: "secondary", size: "sm" }).el;
  const btnAll = createButton({ label: "全部日期", variant: "ghost", size: "sm" }).el;
  let currentDay = ""; // 默认展示全部日期，避免只看到一个日期下的数据
  const sync = () => {
    const setVariant = (btn, active) => {
      btn.classList.remove("rui-btn--secondary", "rui-btn--ghost");
      btn.classList.add(active ? "rui-btn--secondary" : "rui-btn--ghost");
    };
    setVariant(btnDay, currentDay === scopeDay);
    setVariant(btnAll, currentDay === "");
  };
  btnDay.addEventListener("click", () => { currentDay = scopeDay; sync(); load(body, proc, host, currentDay); });
  btnAll.addEventListener("click", () => { currentDay = ""; sync(); load(body, proc, host, currentDay); });
  sync();
  scopeBar.append(label);
  if (scopeDay) scopeBar.append(btnDay);
  scopeBar.append(btnAll);
  body.appendChild(scopeBar);

  const content = document.createElement("div");
  content.className = "inspect-content";
  body.appendChild(content);

  activeDrawer = createDrawer({
    title: `${proc} → ${host}`,
    placement: "right",
    content: body,
    onClose: () => {
      stopConnsPolling();
      activeDrawer = null;
    },
  });
  activeDrawer.open();
  load(content, proc, host, currentDay);
}

export function closeInspect() {
  if (activeDrawer) {
    activeDrawer.close();
    activeDrawer = null;
  }
}
