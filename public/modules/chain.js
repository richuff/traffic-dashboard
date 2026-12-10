"use strict";

import { $, esc, fmtBytes, fmtDur, isDirect, splitNodeLabel } from "../utils/format.js";
import { showEmpty } from "../utils/feedback.js";
import { renderTable } from "../utils/table.js";
import { closeAllConnsApi, closeConnApi } from "../api.js";
import { toast } from "/vendor/richuff-ui/vanilla/index.js";
import { hasFilter, renderSig, setState, state } from "../state.js";

const FLOW_LIMIT = 10;
let showAllFlows = false;

/** 正在执行断开的按钮集合，避免重复点击 */
const closing = new Set();

async function closeIds(ids, btn) {
  if (!ids.length || closing.has(btn)) return;
  closing.add(btn);
  btn.disabled = true;
  let ok = 0;
  let fail = 0;
  try {
    for (const id of ids) {
      try {
        await closeConnApi(id);
        ok++;
      } catch {
        fail++;
      }
    }
    if (ok && !fail) toast.success(`已断开 ${ok} 条连接`);
    else if (ok) toast.warning(`已断开 ${ok} 条，${fail} 条失败`);
    else toast.error("断开失败：内核未响应");
  } finally {
    closing.delete(btn);
    btn.disabled = false;
  }
}

async function closeAll(btn) {
  if (closing.has(btn)) return;
  closing.add(btn);
  btn.disabled = true;
  try {
    await closeAllConnsApi();
    toast.success("已断开全部连接");
  } catch (e) {
    toast.error("断开全部失败：" + e.message);
  } finally {
    closing.delete(btn);
    btn.disabled = false;
  }
}

function groupChain(rows) {
  const map = new Map();
  for (const c of rows) {
    const key = c.proc + "\u0000" + c.host + "\u0000" + (c.proxy || "");
    let g = map.get(key);
    if (!g) {
      g = {
        proc: c.proc,
        host: c.host,
        proxy: c.proxy,
        rule: c.rule,
        rulePayload: c.rulePayload,
        network: c.network || "tcp",
        up: 0,
        down: 0,
        count: 0,
        dur: 0,
        lastStart: 0,
        ids: [],
      };
      map.set(key, g);
    }
    g.ids.push(c.id);
    g.up += c.up || 0;
    g.down += c.down || 0;
    g.count++;
    if ((c.dur || 0) > g.dur) g.dur = c.dur || 0;
    // 最近一次建立连接的时间戳，用于「最新在用的排前面」
    const startedAt = c.start ? new Date(c.start).getTime() : 0;
    if (Number.isFinite(startedAt) && startedAt > g.lastStart) g.lastStart = startedAt;
  }
  // 主序：最近仍在使用的链路排最前；时间相同（同一秒内）时按流量降序兜底
  return [...map.values()].sort((a, b) => (b.lastStart - a.lastStart) || ((b.up + b.down) - (a.up + a.down)));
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

/* 提取近期（30 分钟内）触发异常告警的 (proc, host) 对 */
function recentAlertSet(events) {
  const set = new Set();
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const e of (events || [])) {
    if (e.kind !== "alert" || (e.ts || 0) < cutoff) continue;
    const m = String(e.message || "").match(/流量异常：(.+?)\s*→\s*([^\s]+)/);
    if (m) set.add(m[1] + "\u0000" + m[2]);
  }
  return set;
}

/* 将出口节点反查到所属主代理组名称（用于流向图第二段连线标签） */
function buildProxyGroupMap(groups) {
  const map = new Map();
  const scored = (groups || []).map((g) => {
    let score = 0;
    if (g.name.includes("选择节点")) score = 100;
    else if (/节点|Proxy|出口|自动|Auto/i.test(g.name)) score = 50;
    else if (g.name === "GLOBAL") score = 10;
    return { ...g, score };
  }).sort((a, b) => b.score - a.score);

  for (const g of scored) {
    if (g.now && !map.has(g.now)) map.set(g.now, g.name);
  }
  return map;
}

export function syncChainFilterUi() {
  document.querySelectorAll("#chain-filter .seg-btn").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.f === state.filter);
  });
}

export function initChain() {
  document.querySelectorAll("#chain-filter .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      setState({ filter: btn.dataset.f });
      syncChainFilterUi();
      if (state.data) renderChain(state.data);
    });
  });

  const stage = $("chain-list");
  if (stage) {
    stage.addEventListener("click", (e) => {
      const toggleBtn = e.target.closest("[data-flow-toggle]");
      if (toggleBtn) {
        showAllFlows = !showAllFlows;
        delete renderSig.chain;
        if (state.data) renderChain(state.data);
      }
    });
  }

  // 明细表的「断开」按钮：事件委托挂在父容器上，重绘后无需重新绑定
  const detailSec = $("chain-detail-section");
  if (detailSec) {
    detailSec.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-close-ids],[data-close-all]");
      if (!btn) return;
      e.stopPropagation();
      if (btn.dataset.closeAll) {
        closeAll(btn);
        return;
      }
      const ids = String(btn.dataset.closeIds || "").split(",").filter(Boolean);
      closeIds(ids, btn);
    });
  }
}

function buildFlowNode({ kind, name, sub, cls = "", filterValue = "", title = "" }) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "node" + (cls ? " " + cls : "");
  if (filterValue) el.dataset.flowQ = filterValue;
  el.title = title || `${kind}：${name}（点击筛选）`;
  el.innerHTML =
    `<div class="node-kind">${esc(kind)}</div>` +
    `<div class="node-name">${esc(name)}</div>` +
    `<div class="node-sub">${esc(sub || "—")}</div>`;
  return el;
}

function buildFlowEdge({ topHtml, lineCls, thickness, tagText, tagCls = "", ruleValue = "", title = "" }) {
  const edge = document.createElement("div");
  edge.className = "edge";
  if (title) edge.title = title;

  const lbl = document.createElement("div");
  lbl.className = "edge-label";
  lbl.innerHTML = topHtml;

  const line = document.createElement("div");
  line.className = "edge-line " + lineCls;
  line.style.setProperty("--edge-w", thickness + "px");

  const tag = document.createElement(ruleValue ? "button" : "div");
  if (ruleValue) {
    tag.type = "button";
    tag.dataset.rule = ruleValue;
    tag.title = `按规则 ${ruleValue} 筛选（再点取消）`;
  }
  tag.className = "edge-tag" + (tagCls ? " " + tagCls : "");
  tag.textContent = tagText;

  edge.append(lbl, line, tag);
  return edge;
}

export function renderChain(d) {
  if (!d) return;
  const list = $("chain-list");
  const summaryEl = $("chain-summary");
  const detailSec = $("chain-detail-section");
  const detailTable = $("chain-detail-table");
  const detailCount = $("chain-detail-count");

  let rows = (d.active || []).filter(matchChain);
  if (state.filter === "proxied") rows = rows.filter((c) => !isDirect(c.proxy));
  if (state.filter === "direct") rows = rows.filter((c) => isDirect(c.proxy));

  if (!rows.length) {
    const filtered = hasFilter() || state.filter !== "all";
    const sig = "empty|" + filtered;
    if (summaryEl) summaryEl.textContent = "0 条链路";
    if (detailSec) detailSec.hidden = true;
    if (renderSig.chain === sig) return;
    renderSig.chain = sig;
    showEmpty(
      list,
      filtered
        ? "当前筛选条件下没有正在进行的连接，历史流量可在「原始台账」里查。"
        : "有程序发起网络请求时，这里会实时绘制 进程 → 域名 → 出口 的有向链路流向图。",
      filtered ? "search" : "network",
    );
    return;
  }

  const grouped = groupChain(rows);
  const totalConns = rows.length;
  if (summaryEl) summaryEl.textContent = `${grouped.length} 条链路 · ${totalConns} 连接`;

  const alerts = recentAlertSet(d.events);
  const sig = `${showAllFlows}|${alerts.size}|` + JSON.stringify(
    grouped.map((g) => [g.proc, g.host, g.proxy, g.rule, g.down, g.up, g.count, g.dur, g.lastStart])
  );
  if (renderSig.chain === sig) return;
  renderSig.chain = sig;

  const totalTraffic = grouped.reduce((s, g) => s + g.up + g.down, 0) || 1;
  const maxTotal = Math.max(...grouped.map((g) => g.up + g.down), 1);
  const groupMap = buildProxyGroupMap(d.status && d.status.groups);

  const visibleFlows = showAllFlows ? grouped : grouped.slice(0, FLOW_LIMIT);
  const frag = document.createDocumentFragment();

  for (const g of visibleFlows) {
    const direct = isDirect(g.proxy);
    const isAlert = alerts.has(g.proc + "\u0000" + g.host);
    const bytes = g.up + g.down;
    const share = Math.max(0, Math.min(100, (bytes / totalTraffic) * 100));
    // 线宽按流量平方根映射 2px ~ 5px，大流量通道视觉更粗壮，小流量依然清晰
    const thickness = (2 + Math.sqrt(bytes / maxTotal) * 3).toFixed(1);
    const isMatchRule = !g.rule || /^match$/i.test(g.rule);
    const exitSplit = direct ? { main: "DIRECT", sub: "直连" } : splitNodeLabel(g.proxy);
    const viaGroup = direct ? "直连通道" : (groupMap.get(g.proxy) || "代理通道");

    const row = document.createElement("div");
    row.className = "flow-row" + (isAlert ? " is-alert-row" : "");

    const procNode = buildFlowNode({
      kind: "进程",
      name: g.proc,
      sub: `${g.count} 连接 · ${fmtDur(g.dur)}`,
      cls: isAlert ? "is-alert" : (direct ? "is-direct" : ""),
      filterValue: g.proc,
      title: `进程：${g.proc}（${g.count} 条活跃连接，持续 ${fmtDur(g.dur)}）— 点击筛选`,
    });

    const lineCls = isAlert ? "is-alert" : (direct ? "direct" : "proxied");
    const edge1 = buildFlowEdge({
      topHtml: `<b>${fmtBytes(g.down)}</b> ↓`,
      lineCls,
      thickness,
      tagText: g.rule || "Match",
      tagCls: isAlert ? "is-alert" : (isMatchRule ? "is-muted" : "is-rule"),
      ruleValue: g.rule || "Match",
      title: `下行 ${fmtBytes(g.down)} · 上行 ${fmtBytes(g.up)} · 命中规则 ${g.rule || "Match"}${g.rulePayload ? " / " + g.rulePayload : ""}`,
    });

    const hostSub = [
      (g.network || "tcp").toUpperCase(),
      g.rulePayload ? g.rulePayload : null,
    ].filter(Boolean).join(" · ");
    const hostNode = buildFlowNode({
      kind: "域名",
      name: g.host,
      sub: hostSub,
      cls: isAlert ? "is-alert" : "",
      filterValue: g.host,
      title: `域名：${g.host}（${hostSub}）— 点击筛选`,
    });

    const edge2 = buildFlowEdge({
      topHtml: `<b>${fmtBytes(bytes)}</b>${share >= 1 ? ` · ${share.toFixed(0)}%` : ""}`,
      lineCls,
      thickness,
      tagText: viaGroup,
      tagCls: direct ? "is-muted" : "is-group",
      title: `总流量 ${fmtBytes(bytes)}（占当前活跃 ${share.toFixed(1)}%）· 经由 ${viaGroup}`,
    });

    const exitNode = buildFlowNode({
      kind: direct ? "出口" : "出口节点",
      name: exitSplit.main,
      sub: exitSplit.sub || (direct ? "直连" : "已代理"),
      cls: isAlert ? "is-alert" : (direct ? "is-direct" : "is-exit"),
      filterValue: direct ? "DIRECT" : g.proxy,
      title: `出口：${direct ? "DIRECT（直连）" : g.proxy} — 点击筛选`,
    });

    row.append(procNode, edge1, hostNode, edge2, exitNode);
    frag.appendChild(row);
  }

  if (grouped.length > FLOW_LIMIT) {
    const more = document.createElement("div");
    more.className = "flow-more";
    more.innerHTML = `<button type="button" class="flow-more-btn" data-flow-toggle="1">${
      showAllFlows
        ? `收起至前 ${FLOW_LIMIT} 条主要链路`
        : `展开其余 ${grouped.length - FLOW_LIMIT} 条活跃链路（共 ${grouped.length} 条）`
    }</button>`;
    frag.appendChild(more);
  }

  list.innerHTML = "";
  list.appendChild(frag);

  /* 下方附带紧凑的活跃链路明细表（流向图为主 + 表格为辅） */
  if (detailSec && detailTable) {
    detailSec.hidden = false;
    if (detailCount) detailCount.textContent = `共 ${grouped.length} 条 · 总计 ${fmtBytes(totalTraffic)}`;
    renderTable(detailTable, {
      compact: true,
      columns: [
        {
          title: "进程 → 域名",
          titleOf: (r) => `${r.proc} → ${r.host}`,
          render: (r) => {
            const direct = isDirect(r.proxy);
            const isAlert = alerts.has(r.proc + "\u0000" + r.host);
            const dotCls = isAlert ? "is-alert" : (direct ? "is-direct" : "is-proxy");
            return {
              html: `<span class="cell-flow-pair"><i class="sig-dot ${dotCls}"></i><b class="cell-proc">${esc(r.proc)}</b><span class="dim">→</span><span class="cell-host">${esc(r.host)}</span></span>`,
            };
          },
        },
        {
          title: "规则",
          width: "214px",
          titleOf: (r) => (r.rulePayload ? `${r.rule}/${r.rulePayload}` : (r.rule || "Match")),
          render: (r) => {
            const isMatch = !r.rule || /^match$/i.test(r.rule);
            const text = r.rulePayload ? `${r.rule}/${r.rulePayload}` : (r.rule || "Match");
            return {
              html: `<button type="button" class="sig-tag is-wrap ${isMatch ? "is-muted" : "is-rule"}" data-rule="${esc(r.rule || "Match")}" title="按 ${esc(r.rule || "Match")} 筛选">${esc(text)}</button>`,
            };
          },
        },
        {
          title: "出口",
          width: "152px",
          titleOf: (r) => (isDirect(r.proxy) ? "直连" : r.proxy),
          render: (r) => {
            const direct = isDirect(r.proxy);
            const sp = direct ? { main: "DIRECT" } : splitNodeLabel(r.proxy);
            return {
              html: `<span class="cell-mono ${direct ? "dim" : "is-accent"}">${esc(sp.main)}</span>`,
            };
          },
        },
        { title: "下行", align: "right", width: "78px", render: (r) => ({ html: `<span class="num-down">${fmtBytes(r.down)}</span>` }) },
        { title: "上行", align: "right", width: "78px", render: (r) => ({ html: `<span class="num-up">${fmtBytes(r.up)}</span>` }) },
        { title: "连接", align: "right", width: "54px", render: (r) => r.count },
        { title: "持续", align: "right", width: "62px", render: (r) => ({ html: `<span class="cell-mono dim">${fmtDur(r.dur)}</span>` }) },
        {
          title: "操作",
          align: "right",
          width: "72px",
          titleOf: () => "断开这条链路下的所有连接",
          render: (r) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "kill-btn";
            btn.dataset.closeIds = r.ids.join(",");
            btn.title = `断开 ${r.proc} → ${r.host} 的 ${r.ids.length} 条连接`;
            btn.textContent = "断开";
            return btn;
          },
        },
      ],
      rows: grouped.map((g) => ({
        ...g,
        __click: { key: "flowQ", value: g.host, title: `点击按 ${g.host} 筛选` },
      })),
    });

    // 顶部「断开全部」按钮：只在有多条连接时渲染
    const head = document.querySelector(".chain-detail-head");
    if (head) {
      let allBtn = head.querySelector("[data-close-all]");
      if (!allBtn) {
        allBtn = document.createElement("button");
        allBtn.type = "button";
        allBtn.className = "kill-btn kill-btn--all";
        allBtn.dataset.closeAll = "1";
        allBtn.title = "断开当前全部活跃连接（内核会立即关闭所有连接）";
        allBtn.textContent = "断开全部";
        head.appendChild(allBtn);
      }
    }
  }
}
