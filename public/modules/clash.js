"use strict";

import { createButton, createDrawer, createProgress, createSelect, createTag, toast } from "/vendor/richuff-ui/vanilla/index.js";
import {
  $, delayLevel, detectRegion, esc, fmtBytes, fmtBytesParts, fmtDate, fmtTime,
  isAbortError, isDirect, lastDelay, splitNodeLabel,
} from "../utils/format.js";
import { showEmpty, showError, showLoading } from "../utils/feedback.js";
import { renderTable } from "../utils/table.js";
import { fetchClashApi, fetchClashFileApi, saveSubscriptionApi, saveRuleApi, delayNodeApi, delayGroupApi, selectProxyApi, fetchBudgetApi, saveBudgetApi } from "../api.js";
import { bus, setState, state } from "../state.js";

const FILE_LINE_H = 20;
const FILE_OVERSCAN = 15;
let fileScrollRaf = 0;
let fileLayout = null;
let fileMeasureCtx = null;
let activeDrawer = null;

/* ── 节点测速 / 切换 ───────────────────────────────────────── */

/** 测速期间禁用按钮并显示进度文字，结束后恢复 */
async function withBusy(btn, busyText, fn) {
  if (!btn || btn.disabled) return null;
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = busyText;
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
}

async function refreshAfterAction() {
  await Promise.all([
    fetchClash("proxies", { force: true, silent: true }),
    fetchClash("status", { force: true, silent: true }),
  ]);
}

async function speedTestNode(nodeName, btn) {
  return withBusy(btn, "测速中…", async () => {
    try {
      const r = (await delayNodeApi(nodeName)).data;
      if (r && r.ok) toast.success(`${nodeName}：${r.delay} ms`);
      else toast.warning(`${nodeName} 测速失败：${(r && r.error) || "超时"}`);
      await refreshAfterAction();
      return r;
    } catch (e) {
      if (!isAbortError(e)) toast.error("测速失败：" + e.message);
      return null;
    }
  });
}

async function speedTestGroup(groupName, btn) {
  return withBusy(btn, "测速中…", async () => {
    try {
      const r = (await delayGroupApi(groupName)).data;
      if (!r) {
        toast.warning("未获取到代理组数据");
        return null;
      }
      const fastest = r.fastest ? `，最快 ${r.fastest.name} ${r.fastest.delay} ms` : "";
      if (r.alive) toast.success(`${groupName}：${r.alive}/${r.total} 可用${fastest}`);
      else toast.warning(`${groupName}：${r.total} 个节点全部超时`);
      await refreshAfterAction();
      return r;
    } catch (e) {
      if (!isAbortError(e)) toast.error("整组测速失败：" + e.message);
      return null;
    }
  });
}

async function switchGroupNode(groupName, nodeName, btn) {
  return withBusy(btn, "切换中…", async () => {
    try {
      await selectProxyApi(groupName, nodeName);
      toast.success(`已切换：${groupName} → ${nodeName}`);
      await refreshAfterAction();
      return true;
    } catch (e) {
      if (!isAbortError(e)) toast.error("切换失败：" + e.message);
      return false;
    }
  });
}

/** 依次对所有代理组测速（面板工具条的「全部测速」） */
async function speedAllGroups(btn) {
  const groups = (state.clashData.proxies && state.clashData.proxies.groups)
    || (state.clashData.status && state.clashData.status.groups)
    || [];
  if (!groups.length) {
    toast.warning("暂无代理组数据，请先刷新");
    return;
  }
  await withBusy(btn, `测速中 0/${groups.length}`, async () => {
    let alive = 0;
    let total = 0;
    for (let i = 0; i < groups.length; i++) {
      btn.textContent = `测速中 ${i + 1}/${groups.length}`;
      try {
        const r = (await delayGroupApi(groups[i].name)).data;
        if (r) {
          alive += r.alive || 0;
          total += r.total || 0;
        }
      } catch (e) {
        if (!isAbortError(e)) console.warn("测速失败", groups[i].name, e.message);
      }
    }
    await refreshAfterAction();
    if (total) toast.success(`全部测速完成：${alive}/${total} 个节点可用`);
    else toast.warning("全部测速完成，但没有可用节点");
  });
}

/* ── 流量预算 ─────────────────────────────────────────────── */

const GB = 1024 ** 3;

function budgetBarHtml(title, s) {
  if (!s || !s.limit) {
    return `<div class="budget-item is-none">
      <div class="budget-item__head"><span>${esc(title)}</span><b class="dim">未设置配额</b></div>
      <p class="cover-note">已用 ${fmtBytes(s ? s.used : 0)}。点击右上角「设置预算」填写配额。</p>
    </div>`;
  }
  const pct = Math.min(100, Math.max(0, (s.pct || 0) * 100));
  const level = s.level === "over" ? "over" : s.level === "warn" ? "warn" : "ok";
  const remainTxt = s.over > 0
    ? `<b class="is-err">已超出 ${fmtBytes(s.over)}</b>`
    : `<b>剩余 ${fmtBytes(s.remain || 0)}</b>`;
  return `<div class="budget-item is-${level}">
    <div class="budget-item__head">
      <span>${esc(title)}</span>
      <span class="budget-item__num">${fmtBytes(s.used)} / ${fmtBytes(s.limit)} · ${pct.toFixed(1)}%</span>
    </div>
    <div class="budget-track"><div class="budget-fill is-${level}" style="width:${pct.toFixed(2)}%"></div></div>
    <div class="budget-item__foot">${remainTxt}<span class="dim">${level === "over" ? "已超限" : level === "warn" ? "接近阈值" : "正常"}</span></div>
  </div>`;
}

export function renderBudget(status, budget) {
  const host = $("budget-box");
  if (!host) return;
  const st = status || (state.data && state.data.kpi && state.data.kpi.budgetStatus);
  if (!st) {
    host.innerHTML = `<p class="cover-note">正在读取预算…</p>`;
    return;
  }
  host.innerHTML =
    budgetBarHtml("今日流量", st.day) +
    budgetBarHtml(`本月流量${st.monthLabel ? " (" + st.monthLabel + ")" : ""}`, st.month);
}

/* 预算配置收进抽屉：卡片上只保留进度，避免把表单全堆在下面 */
function openBudgetDrawer() {
  const b = (state.data && state.data.kpi && state.data.kpi.budget) || {};

  const wrap = document.createElement("div");
  wrap.className = "rule-form";
  const field = (labelText, inputId, value, unit, attrs = "") => `
    <label class="rule-field"><span>${esc(labelText)}</span>
      <div class="budget-input">
        <input type="number" class="clash-search" id="${inputId}" value="${esc(value)}" placeholder="0 = 不限制" ${attrs} autocomplete="off">
        <em>${unit}</em>
      </div>
    </label>`;
  wrap.innerHTML =
    field("日配额", "budget-day", b.day ? String(Math.round((b.day / GB) * 100) / 100) : "", "GB", 'min="0" step="1"') +
    field("月配额", "budget-month", b.month ? String(Math.round((b.month / GB) * 100) / 100) : "", "GB", 'min="0" step="1"') +
    field("告警阈值", "budget-warn", String(b.warn || 80), "%", 'min="1" max="100" step="1"') +
    `<p class="cover-note">填 0 表示不限制；用量达到告警阈值后进度条会变为警示色。</p>`;

  const saveBtn = createButton({ label: "保存预算", variant: "primary" }).el;
  const actions = document.createElement("div");
  actions.className = "rule-form__actions";
  actions.appendChild(saveBtn);
  wrap.appendChild(actions);

  const drawer = createDrawer({
    title: "设置流量预算",
    placement: "right",
    content: wrap,
    onClose: () => { activeDrawer = null; },
  });
  activeDrawer = drawer;
  drawer.open();

  saveBtn.addEventListener("click", async () => {
    const day = Math.max(0, Number($("budget-day").value) || 0);
    const month = Math.max(0, Number($("budget-month").value) || 0);
    const warn = Math.min(100, Math.max(1, Number($("budget-warn").value) || 80));
    saveBtn.disabled = true;
    saveBtn.textContent = "保存中…";
    try {
      const r = (await saveBudgetApi({ day: Math.round(day * GB), month: Math.round(month * GB), warn })).data;
      if (r && r.status) renderBudget(r.status, r.budget);
      toast.success("预算已保存");
      drawer.close();
      bus.emit("data:refresh");
    } catch (e) {
      if (!isAbortError(e)) toast.error("保存预算失败：" + e.message);
      saveBtn.disabled = false;
      saveBtn.textContent = "保存预算";
    }
  });
}

async function loadBudget() {
  try {
    const r = (await fetchBudgetApi()).data;
    if (r && r.status) renderBudget(r.status, r.budget);
  } catch (e) {
    if (!isAbortError(e)) {
      const host = $("budget-box");
      if (host) host.innerHTML = `<p class="cover-note is-err">读取预算失败：${esc(e.message)}</p>`;
    }
  }
}

function clashReadout(label, valueHtml, sub, cls = "", liveDot = "") {
  return `<div class="readout ${cls}">
    <div class="readout-label">${liveDot}${esc(label)}</div>
    <div class="readout-value" title="${esc(String(sub || ""))}">${valueHtml}</div>
    <div class="readout-sub mono" title="${esc(sub || "")}">${esc(sub || "—")}</div>
  </div>`;
}

/* 追踪代理组的完整跳转链路（如：选择节点 › 自动选择 › 🇺🇸 美国A01） */
function resolveProxyChain(startName, groupMap) {
  const chain = [];
  const visited = new Set([startName]);
  let cur = groupMap.get(startName);
  while (cur && cur.now) {
    chain.push(cur.now);
    if (visited.has(cur.now)) break;
    visited.add(cur.now);
    cur = groupMap.get(cur.now);
  }
  return chain;
}

/* 代理组列表：支持展示完整链路 + 点击展开全部候选节点 + 保持展开状态 */
function renderProxyGroupList(host, groups, allGroupsForChain, emptyText = "暂无代理组数据") {
  if (!groups || !groups.length) {
    showEmpty(host, emptyText, "inbox");
    return;
  }
  const groupMap = new Map();
  for (const g of (allGroupsForChain || groups)) groupMap.set(g.name, g);

  const list = document.createElement("div");
  list.className = "clash-group-list";
  for (const g of groups) {
    const candidates = Array.isArray(g.all) ? g.all : [];
    const expanded = state.clashExpandedGroups.has(g.name);
    const chain = resolveProxyChain(g.name, groupMap);

    const item = document.createElement("div");
    item.className = "clash-group-item" + (expanded ? " is-expanded" : "");

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "clash-group-btn";
    btn.dataset.group = g.name;
    btn.setAttribute("aria-expanded", String(expanded));
    btn.title = candidates.length ? "点击展开/收起全部候选节点" : g.name;

    const caret = document.createElement("span");
    caret.className = "clash-group-caret";
    caret.textContent = "▸";

    const name = document.createElement("span");
    name.className = "clash-group-name";
    name.innerHTML = `${esc(g.name)} <small>${esc(g.type || "")}</small>`;
    name.title = `${g.name}${g.type ? " (" + g.type + ")" : ""}`;

    const chainEl = document.createElement("span");
    chainEl.className = "clash-group-chain";
    if (chain.length) {
      chainEl.innerHTML = chain
        .map((step, i) => `<span class="clash-chain-step ${i === chain.length - 1 ? "is-leaf" : ""}">${esc(step)}</span>`)
        .join(`<span class="clash-chain-sep">›</span>`);
      chainEl.title = "当前链路：" + [g.name, ...chain].join(" › ");
    } else {
      chainEl.textContent = "—";
    }

    const meta = document.createElement("span");
    meta.className = "clash-group-meta";
    meta.textContent = `${candidates.length || g.count || 0} 个候选`;

    const speedBtn = document.createElement("button");
    speedBtn.type = "button";
    speedBtn.className = "kill-btn kill-btn--speed clash-group-speed";
    speedBtn.dataset.groupSpeed = g.name;
    speedBtn.title = `对「${g.name}」的全部候选节点测速（8 并发）`;
    speedBtn.textContent = "测速";

    btn.append(caret, name, chainEl, meta);
    item.append(btn, speedBtn);

    if (expanded && candidates.length) {
      const candBox = document.createElement("div");
      candBox.className = "clash-group-candidates";
      for (const c of candidates) {
        const chip = document.createElement("div");
        chip.className = "clash-cand" + (c === g.now ? " is-current" : "");

        const pick = document.createElement("button");
        pick.type = "button";
        pick.className = "clash-cand__pick";
        pick.dataset.switchGroup = g.name;
        pick.dataset.switchNode = c;
        pick.title = c === g.now ? `${c}（当前使用）` : `点击把「${g.name}」切换到「${c}」`;
        pick.textContent = c;

        const info = document.createElement("button");
        info.type = "button";
        info.className = "clash-cand__info";
        info.dataset.nodeDetail = c;
        info.title = `查看 ${c} 详情`;
        info.textContent = "详情";

        chip.append(pick, info);
        candBox.appendChild(chip);
      }
      item.appendChild(candBox);
    }
    list.appendChild(item);
  }
  host.innerHTML = "";
  host.appendChild(list);
}

/* 节点详情抽屉（使用 richuff-ui createDrawer） */
export function openNodeDetail(nodeName) {
  const proxiesData = state.clashData.proxies;
  const nodes = (proxiesData && proxiesData.nodes) || [];
  const groups = (proxiesData && proxiesData.groups) || (state.clashData.status && state.clashData.status.groups) || [];
  const node = nodes.find((n) => n.name === nodeName);
  const groupSelf = groups.find((g) => g.name === nodeName);

  if (activeDrawer) {
    activeDrawer.close();
    activeDrawer = null;
  }

  const body = document.createElement("div");
  body.className = "node-drawer-body";
  // 抽屉内容不在 #panel-clash 内，单独挂同一套操作委托
  body.addEventListener("click", handleClashAction);

  /* 抽屉内的操作区：测速 + 切换（按所属代理组） */
  const actionSec = document.createElement("div");
  actionSec.className = "node-drawer-sec node-drawer-actions";
  actionSec.innerHTML = `<h4 class="stats-block-title">操作</h4>`;
  const actionRow = document.createElement("div");
  actionRow.className = "node-action-row";
  actionSec.appendChild(actionRow);

  if (!node && groupSelf) {
    const groupMap = new Map(groups.map((g) => [g.name, g]));
    const chain = resolveProxyChain(groupSelf.name, groupMap);
    body.innerHTML = `
      <div class="node-drawer-sec">
        <h4 class="stats-block-title">代理组信息</h4>
        <div class="kv"><span>类型</span><b>${esc(groupSelf.type || "—")}</b></div>
        <div class="kv"><span>当前选择</span><b>${esc(groupSelf.now || "—")}</b></div>
        <div class="kv kv--stack"><span>解析链路</span><b>${esc(chain.length ? [groupSelf.name, ...chain].join(" › ") : "—")}</b></div>
        <div class="kv"><span>候选数量</span><b>${(groupSelf.all || []).length}</b></div>
      </div>
    `;
    const groupSpeedBtn = createButton({ label: "整组测速", variant: "ghost", size: "sm", icon: "zap" }).el;
    groupSpeedBtn.dataset.groupSpeed = groupSelf.name;
    actionRow.appendChild(groupSpeedBtn);
  } else if (node) {
    const region = detectRegion(node.name);
    const ms = lastDelay(node);
    const level = delayLevel(ms);
    const usedBy = groups.filter((g) => Array.isArray(g.all) && g.all.includes(node.name));
    const history = (node.history || []).slice().reverse();

    const metaSec = document.createElement("div");
    metaSec.className = "node-drawer-sec";
    metaSec.innerHTML = `
      <h4 class="stats-block-title">节点概览</h4>
      <div class="kv"><span>归属地区</span><b>${esc(region.flag + " " + region.label)}</b></div>
      <div class="kv"><span>协议类型</span><b>${esc(node.type || "—")}</b></div>
      <div class="kv"><span>存活状态</span><b class="${node.alive ? "is-ok" : "is-err"}">${node.alive ? "正常" : "失效"}</b></div>
      <div class="kv"><span>最近延迟</span><b class="delay-val ${level}">${ms != null ? ms + " ms" : "未测速"}</b></div>
      <div class="kv"><span>供应商</span><b>${esc(node.provider || "内置 / 订阅")}</b></div>
    `;
    body.appendChild(metaSec);

    const histSec = document.createElement("div");
    histSec.className = "node-drawer-sec";
    histSec.innerHTML = `<h4 class="stats-block-title">最近测速记录 (${history.length})</h4>`;
    if (history.length) {
      const list = document.createElement("div");
      list.className = "node-hist-list";
      for (const h of history) {
        const d = Number(h.delay) || 0;
        const row = document.createElement("div");
        row.className = "kv";
        const tsLabel = h.time ? fmtTime(h.time) + " · " + fmtDate(h.time) : "—";
        row.innerHTML = `<span>${esc(tsLabel)}</span><b class="delay-val ${delayLevel(d > 0 ? d : null)}">${d > 0 ? d + " ms" : "超时 / 失败"}</b>`;
        list.appendChild(row);
      }
      histSec.appendChild(list);
    } else {
      histSec.innerHTML += `<p class="cover-note">内核暂无该节点的历史测速记录。</p>`;
    }
    body.appendChild(histSec);

    const refSec = document.createElement("div");
    refSec.className = "node-drawer-sec";
    refSec.innerHTML = `<h4 class="stats-block-title">所属代理组 (${usedBy.length})</h4>`;
    if (usedBy.length) {
      const chips = document.createElement("div");
      chips.className = "node-ref-chips";
      for (const g of usedBy) {
        const isNow = g.now === node.name;
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "node-ref-chip" + (isNow ? " is-current" : "");
        chip.dataset.switchGroup = g.name;
        chip.dataset.switchNode = node.name;
        chip.title = isNow
          ? `${g.name} 当前正在使用该节点`
          : `点击把「${g.name}」切换到「${node.name}」`;
        chip.innerHTML = `<span class="node-ref-chip__name">${esc(g.name)}</span>` +
          `<span class="node-ref-chip__act">${isNow ? "使用中" : "切换"}</span>`;
        chips.appendChild(chip);
      }
      refSec.appendChild(chips);
    } else {
      refSec.innerHTML += `<p class="cover-note">未被任何代理组引用。</p>`;
    }
    body.appendChild(refSec);

    const speedBtn = createButton({ label: "测速此节点", variant: "ghost", size: "sm", icon: "zap" }).el;
    speedBtn.dataset.nodeSpeed = node.name;
    actionRow.appendChild(speedBtn);
  } else {
    body.innerHTML = `<p class="cover-note">未找到节点「${esc(nodeName)}」的详细信息（请先切换到「代理」视图加载节点列表）。</p>`;
  }

  body.insertBefore(actionSec, body.firstChild);

  activeDrawer = createDrawer({
    title: nodeName,
    placement: "right",
    content: body,
    onClose: () => { activeDrawer = null; },
  });
  activeDrawer.open();
}

export function renderClashStatus(s) {
  if (!s) return;
  const statusLabel = s.online ? "在线" : (s.lastError ? "离线" : "未知");
  const nodeSplit = splitNodeLabel(s.currentNode);
  const kpiHost = $("clash-kpis");
  kpiHost.className = "ribbon ribbon--compact";
  kpiHost.innerHTML = [
    clashReadout(
      "内核状态",
      `<span class="${s.online ? "is-ok" : "is-err"}">${esc(statusLabel)}</span>`,
      s.version ? "mihomo " + s.version : (s.lastError || "未连接"),
      "",
      `<span class="pulse ${s.online ? "" : "is-offline"}"></span>`,
    ),
    clashReadout(
      "当前节点",
      `<span class="readout-value--text is-accent" title="${esc(s.currentNode || "")}">${esc(nodeSplit.main)}</span>`,
      nodeSplit.sub || (s.mode ? "模式 " + s.mode : "—"),
      "is-live",
    ),
    clashReadout("代理节点", `${s.proxyCount || 0}<small>个</small>`, `${(s.groups || []).length} 个代理组`),
    clashReadout("分流规则", `${s.rules || 0}<small>条</small>`, s.mode ? `模式 ${s.mode}` : "—"),
    clashReadout("活跃连接", `${s.connections || 0}<small>条</small>`, "实时内核"),
    clashReadout(
      "TUN 模式",
      `<span class="${s.tun && s.tun.enable ? "is-ok" : "dim"}">${s.tun && s.tun.enable ? "已开启" : "关闭"}</span>`,
      s.tun && s.tun.stack ? "栈 " + s.tun.stack : "未启用",
    ),
  ].join("");

  const c = s.config || {};
  const kv = (k, v, opts = {}) => {
    const tone = opts.tone ? ` data-tone="${opts.tone}"` : "";
    return `<div class="kv${opts.wide ? " kv--stack" : ""}"><span>${esc(k)}</span><b${tone}>${esc(v == null || v === "" ? "—" : v)}</b></div>`;
  };
  const grid = (html) => `<div class="kv-grid">${html}</div>`;
  $("clash-config").innerHTML = grid(
    kv("HTTP 混合端口", c.mixedPort) +
    kv("SOCKS 端口", c.socksPort) +
    kv("模式", s.mode) +
    kv("日志级别", c.logLevel) +
    kv("允许局域网", c.allowLan ? "是" : "否", { tone: c.allowLan ? "on" : "off" }) +
    kv("IPv6", c.ipv6 ? "开启" : "关闭", { tone: c.ipv6 ? "on" : "off" }) +
    kv("系统代理", s.pipe ? "命名管道已连接" : "未连接", { tone: s.pipe ? "on" : "off" }) +
    kv("内核版本", s.version ? "mihomo " + s.version : "—"),
  ) +
    (s.configError ? `<p class="cover-note is-err">读取内核配置失败：${esc(s.configError)}</p>` : "");

  const t = s.tun;
  if (t) {
    const exclude = (t["route-exclude-address"] || []).join(", ");
    $("clash-tun").innerHTML = grid(
      kv("启用", t.enable ? "已开启" : "关闭", { tone: t.enable ? "on" : "off" }) +
      kv("设备名", t.device) +
      kv("网络栈", t.stack) +
      kv("自动路由", t["auto-route"] ? "是" : "否", { tone: t["auto-route"] ? "on" : "off" }) +
      kv("自动检测网卡", t["auto-detect-interface"] ? "是" : "否", { tone: t["auto-detect-interface"] ? "on" : "off" }) +
      kv("虚拟地址", (t["inet4-address"] || []).join(", ")) +
      kv("路由排除", exclude || "—", { wide: true }),
    );
  } else {
    $("clash-tun").innerHTML = `<p class="cover-note">未获取到 TUN 信息</p>`;
  }

  renderProxyGroupList($("clash-groups"), s.groups || [], s.groups || [], "暂无代理组数据");
}

function sortProxyNodes(nodes, mode) {
  if (mode === "default") return nodes;
  const list = nodes.slice();
  if (mode === "name") {
    return list.sort((a, b) => String(a.name).localeCompare(String(b.name), "zh-CN"));
  }
  return list.sort((a, b) => {
    const da = lastDelay(a);
    const db = lastDelay(b);
    if (da == null && db == null) return String(a.name).localeCompare(String(b.name), "zh-CN");
    if (da == null) return 1;
    if (db == null) return -1;
    return mode === "delay-desc" ? db - da : da - db;
  });
}

function renderGroupedNodes(host, nodes, activeSet) {
  const buckets = new Map();
  for (const n of nodes) {
    const r = detectRegion(n.name);
    let b = buckets.get(r.key);
    if (!b) {
      b = { region: r, items: [] };
      buckets.set(r.key, b);
    }
    b.items.push(n);
  }

  const frag = document.createDocumentFragment();
  const wrapper = document.createElement("div");
  wrapper.className = "region-groups";

  const orderedBuckets = [...buckets.values()].sort((a, b) => (a.region.order || 50) - (b.region.order || 50));
  for (const { region, items } of orderedBuckets) {
    const aliveCount = items.filter((x) => x.alive).length;
    const delays = items.map(lastDelay).filter((x) => x != null);
    const minDelay = delays.length ? Math.min(...delays) : null;

    const sec = document.createElement("div");
    sec.className = "region-card";

    const head = document.createElement("div");
    head.className = "region-head";
    head.innerHTML = `
      <span class="region-title">${esc(region.flag)} ${esc(region.label)}</span>
      <span class="region-meta">
        <span>${aliveCount}/${items.length} 正常</span>
        ${minDelay != null ? `<span class="delay-pill ${delayLevel(minDelay)}">最低 ${minDelay} ms</span>` : ""}
      </span>
    `;

    const grid = document.createElement("div");
    grid.className = "node-card-grid";
    for (const n of items) {
      const ms = lastDelay(n);
      const isCurrent = activeSet.has(n.name);
      const card = document.createElement("button");
      card.type = "button";
      card.className = "node-card" + (isCurrent ? " is-current" : "") + (n.alive ? "" : " is-dead");
      card.dataset.nodeDetail = n.name;
      card.title = `${n.name} · ${n.type}${ms != null ? " · " + ms + " ms" : ""}`;
      card.innerHTML = `
        <div class="node-card__top">
          <span class="node-card__name">${esc(n.name)}</span>
          <span class="node-card__dot ${n.alive ? "is-alive" : "is-dead"}" aria-hidden="true"></span>
        </div>
        <div class="node-card__meta">
          <span class="cell-tag">${esc(n.type || "—")}</span>
          <span class="delay-val ${delayLevel(ms)}">${ms != null ? ms + " ms" : "—"}</span>
        </div>
      `;
      grid.appendChild(card);
    }

    sec.append(head, grid);
    wrapper.appendChild(sec);
  }
  frag.appendChild(wrapper);
  host.innerHTML = "";
  host.appendChild(frag);
}

export function renderClashProxies(d) {
  if (!d) return;
  const q = ($("clash-proxy-search").value || "").trim().toLowerCase();
  const match = (name, type) => !q || (name || "").toLowerCase().includes(q) || (type || "").toLowerCase().includes(q);

  const allGroups = d.groups || [];
  const allNodes = d.nodes || [];
  const groups = allGroups.filter((g) => match(g.name, g.type));
  const filteredNodes = allNodes.filter((n) => match(n.name, n.type));
  const nodes = sortProxyNodes(filteredNodes, state.clashProxySort);

  const activeSet = new Set(allGroups.map((g) => g.now).filter(Boolean));

  $("clash-proxy-count").textContent = q
    ? `匹配 ${nodes.length} / ${d.nodeCount} 节点 · ${groups.length} / ${d.groupCount} 组`
    : `${d.nodeCount} 节点 / ${d.groupCount} 组`;
  $("clash-node-count").textContent = q
    ? `(${nodes.length} / ${d.nodeCount})`
    : `(${d.nodeCount})`;

  const groupHost = $("clash-proxy-groups");
  if (groups.length) {
    renderProxyGroupList(groupHost, groups, allGroups);
  } else {
    groupHost.innerHTML = "";
  }

  const nodeHost = $("clash-nodes");
  if (!nodes.length) {
    showEmpty(nodeHost, q ? "没有匹配该关键词的节点。" : "暂无节点数据。", q ? "search" : "inbox");
    return;
  }

  const MAX_NODES = 300;
  const shown = nodes.slice(0, MAX_NODES);
  const limitNote = nodes.length > MAX_NODES
    ? `当前仅展示前 ${MAX_NODES} / ${nodes.length} 个节点，请输入关键词缩小范围。`
    : "";

  if (state.clashProxyView === "grouped") {
    renderGroupedNodes(nodeHost, shown, activeSet);
    if (limitNote) {
      const note = document.createElement("div");
      note.className = "table-limit-note";
      note.textContent = limitNote;
      nodeHost.appendChild(note);
    }
    return;
  }

  renderTable(nodeHost, {
    compact: true,
    limitNote,
    columns: [
      {
        title: "节点名",
        titleOf: (r) => r.name,
        render: (r) => ({
          html: `<span class="cell-with-dot"><i class="sig-dot ${r.alive ? "is-alive" : "is-alert"}"></i><span class="cell-name">${esc(r.name)}</span></span>`,
        }),
      },
      { title: "地区", width: "92px", render: (r) => { const rg = detectRegion(r.name); return `${rg.flag} ${rg.label}`; } },
      { title: "类型", width: "110px", render: (r) => ({ html: `<span class="cell-tag">${esc(r.type)}</span>` }) },
      {
        title: "状态",
        width: "76px",
        render: (r) => ({ html: `<span class="cell-tag ${r.alive ? "is-ok" : "is-err"}">${r.alive ? "正常" : "失效"}</span>` }),
      },
      {
        title: "延迟",
        align: "right",
        width: "88px",
        render: (r) => {
          const ms = lastDelay(r);
          return ms != null
            ? { html: `<span class="cell-mono delay-val ${delayLevel(ms)}">${ms} ms</span>` }
            : { html: `<span class="dim">—</span>` };
        },
      },
      {
        title: "供应商",
        width: "120px",
        titleOf: (r) => r.provider || "",
        render: (r) => ({ html: `<span class="dim">${esc(r.provider || "—")}</span>` }),
      },
    ],
    rows: shown.map((n) => ({
      ...n,
      __click: { key: "nodeDetail", value: n.name, title: `点击查看 ${n.name} 详情` },
    })),
  });
}

export function renderClashRules(d) {
  if (!d) return;
  const q = ($("clash-rule-search").value || "").trim().toLowerCase();
  const allRules = d.rules || [];
  const rows = allRules.filter((r) =>
    !q || [r.type, r.payload, r.proxy].some((x) => (x || "").toLowerCase().includes(q))
  );

  $("clash-rule-count").textContent = q
    ? `匹配 ${rows.length} / ${d.total} 条规则`
    : `${d.total} 条规则`;

  const host = $("clash-rules");
  if (!rows.length) {
    showEmpty(host, q ? "没有匹配该关键词的规则。" : "暂无分流规则。", q ? "search" : "inbox");
    return;
  }

  const MAX_RULES = 400;
  const shown = rows.slice(0, MAX_RULES);
  const limitNote = rows.length > MAX_RULES
    ? `当前仅展示前 ${MAX_RULES} / ${rows.length} 条规则，请输入关键词缩小范围。`
    : "";

  renderTable(host, {
    compact: true,
    limitNote,
    columns: [
      { title: "#", align: "right", width: "48px", render: (_, i) => ({ html: `<span class="cell-mono dim">${i + 1}</span>` }) },
      {
        title: "类型",
        width: "136px",
        render: (r) => {
          const isMatch = /^match$/i.test(r.type || "");
          return { html: `<span class="sig-tag ${isMatch ? "is-muted" : "is-rule"}">${esc(r.type)}</span>` };
        },
      },
      {
        title: "匹配内容",
        titleOf: (r) => r.payload || "",
        render: (r) => ({ html: `<span class="cell-mono">${esc(r.payload || "—")}</span>` }),
      },
      {
        title: "出口",
        width: "160px",
        titleOf: (r) => (isDirect(r.proxy) ? (r.proxy || "DIRECT") : r.proxy),
        render: (r) => {
          const direct = isDirect(r.proxy);
          const isReject = r.proxy === "REJECT";
          const dotCls = isReject ? "is-alert" : (direct ? "is-direct" : "is-proxy");
          const label = direct ? (isReject ? "REJECT" : "DIRECT") : splitNodeLabel(r.proxy).main;
          return {
            html: `<span class="cell-with-dot"><i class="sig-dot ${dotCls}"></i><span class="cell-mono ${direct ? "dim" : "is-accent"}">${esc(label)}</span></span>`,
          };
        },
      },
      { title: "命中", align: "right", width: "76px", render: (r) => ({ html: `<span class="cell-mono ${r.hit ? "is-ok" : "dim"}">${Number(r.hit || 0).toLocaleString("en-US")}</span>` }) },
      { title: "未命中", align: "right", width: "76px", render: (r) => ({ html: `<span class="cell-mono dim">${Number(r.miss || 0).toLocaleString("en-US")}</span>` }) },
      {
        title: "操作",
        align: "right",
        width: "76px",
        render: (r) => {
          if (/^match$/i.test(r.type || "")) return { html: `<span class="dim" title="MATCH 是兜底规则，不支持删除">—</span>` };
          return { html: `<button type="button" class="rule-del" data-rule-del="${esc(`${r.type},${r.payload},${r.proxy}`)}">删除</button>` };
        },
      },
    ],
    rows: shown,
  });
}

/* ── 规则增删：写入内核运行配置并热重载 ── */

async function refreshRules() {
  await Promise.all([
    fetchClash("rules", { force: true }),
    fetchClash("status", { force: true, silent: true }),
  ]);
}

/** 表格里的删除按钮：第一次点击进入确认态，3 秒内再点才真正删除 */
async function handleRuleDelete(btn) {
  if (btn.dataset.confirm !== "1") {
    btn.dataset.confirm = "1";
    btn.textContent = "确认？";
    setTimeout(() => {
      if (btn.isConnected) {
        btn.dataset.confirm = "";
        btn.textContent = "删除";
      }
    }, 3000);
    return;
  }
  btn.disabled = true;
  btn.textContent = "删除中…";
  try {
    await saveRuleApi({ action: "delete", rule: btn.dataset.ruleDel });
    toast.success("规则已删除并生效");
    await refreshRules();
  } catch (e) {
    if (!isAbortError(e)) toast.error("删除失败：" + e.message);
    btn.disabled = false;
    btn.dataset.confirm = "";
    btn.textContent = "删除";
  }
}

const RULE_TYPE_OPTIONS = [
  { value: "DOMAIN", label: "DOMAIN · 精确域名" },
  { value: "DOMAIN-SUFFIX", label: "DOMAIN-SUFFIX · 域名后缀" },
  { value: "DOMAIN-KEYWORD", label: "DOMAIN-KEYWORD · 域名关键词" },
  { value: "IP-CIDR", label: "IP-CIDR · IPv4 网段" },
  { value: "IP-CIDR6", label: "IP-CIDR6 · IPv6 网段" },
  { value: "GEOIP", label: "GEOIP · IP 归属地" },
  { value: "GEOSITE", label: "GEOSITE · 域名集合" },
  { value: "PROCESS-NAME", label: "PROCESS-NAME · 进程名" },
];

/** 出口候选：DIRECT / REJECT + 全部代理组（主选择组排最前） */
function ruleTargetOptions(groups) {
  const list = groups || [];
  const main = list.filter((g) => /选择节点/.test(g.name || ""));
  const rest = list.filter((g) => !/选择节点/.test(g.name || ""));
  return [
    { value: "DIRECT", label: "DIRECT · 直连" },
    { value: "REJECT", label: "REJECT · 拦截" },
    ...main.concat(rest).map((g) => ({ value: g.name, label: g.name })),
  ];
}

function openAddRuleDrawer() {
  const groups = (state.clashData.status && state.clashData.status.groups) || [];

  const wrap = document.createElement("div");
  wrap.className = "rule-form";

  const typeSel = createSelect({
    options: RULE_TYPE_OPTIONS,
    value: "DOMAIN-SUFFIX",
    fullWidth: true,
    className: "rule-select",
    placeholder: "选择规则类型",
  });
  const targetSel = createSelect({
    options: ruleTargetOptions(groups),
    value: "DIRECT",
    fullWidth: true,
    className: "rule-select",
    placeholder: "选择出口",
    searchPlaceholder: "搜索代理组…",
    searchable: true,
  });
  // 直接从「规则」标签进入时状态数据可能还没拉过，补拉一次并刷新候选
  if (!groups.length) {
    fetchClash("status", { silent: true })
      .then((s) => {
        if (s && s.groups && s.groups.length) targetSel.setOptions(ruleTargetOptions(s.groups));
      })
      .catch(() => { /* 保持 DIRECT/REJECT 兜底 */ });
  }

  const field = (labelText, control) => {
    const box = document.createElement("div");
    box.className = "rule-field";
    const sp = document.createElement("span");
    sp.textContent = labelText;
    box.append(sp, control);
    return box;
  };

  const payloadInput = document.createElement("input");
  payloadInput.id = "rule-payload";
  payloadInput.className = "clash-search";
  payloadInput.placeholder = "example.com / 10.0.0.0/8 / chrome.exe";
  payloadInput.autocomplete = "off";

  const nores = document.createElement("label");
  nores.className = "rule-check";
  nores.innerHTML = `<input type="checkbox" id="rule-nores"> 跳过 DNS 解析（no-resolve，仅 IP-CIDR / GEOIP 有效）`;

  const note = document.createElement("p");
  note.className = "cover-note";
  note.textContent = "规则会插入到 MATCH 之前，保存后内核立即热重载；Clash Verge 重新应用配置后可能被覆盖。";

  wrap.append(
    field("规则类型", typeSel.el),
    field("匹配内容", payloadInput),
    field("出口", targetSel.el),
    nores,
    note,
  );

  const saveBtn = createButton({ label: "添加并生效", variant: "primary" }).el;
  const actions = document.createElement("div");
  actions.className = "rule-form__actions";
  actions.appendChild(saveBtn);
  wrap.appendChild(actions);

  const drawer = createDrawer({
    title: "添加分流规则",
    placement: "right",
    content: wrap,
    onClose: () => { activeDrawer = null; },
  });
  activeDrawer = drawer;
  drawer.open();

  saveBtn.addEventListener("click", async () => {
    const type = typeSel.getValue();
    const target = targetSel.getValue();
    const payload = payloadInput.value.trim();
    if (!payload || !target) return toast.warning("请填写匹配内容并选择出口");
    let rule = `${type},${payload},${target}`;
    if ($("rule-nores").checked && /^(IP-CIDR|IP-CIDR6|GEOIP)$/.test(type)) rule += ",no-resolve";
    saveBtn.disabled = true;
    saveBtn.textContent = "保存中…";
    try {
      await saveRuleApi({ action: "add", rule });
      toast.success("规则已添加并生效");
      drawer.close();
      await refreshRules();
    } catch (e) {
      if (!isAbortError(e)) toast.error("添加失败：" + e.message);
      saveBtn.disabled = false;
      saveBtn.textContent = "添加并生效";
    }
  });
}

/* ── Clash 配置文件虚拟滚动查看器 ── */

function computeFilteredIndices(lines, filterText) {
  const q = (filterText || "").trim().toLowerCase();
  if (!q) return null;
  const idx = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].toLowerCase().includes(q)) idx.push(i);
  }
  return idx;
}

/** 在 offsets 中查找第一个 >= value 的下标 */
function lowerBoundOffset(offsets, value, hi) {
  let lo = 0;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 按当前换行模式与可视宽度，为每一行计算高度和累计偏移（供虚拟滚动定位） */
function computeFileLayout(viewport, seq, count) {
  const lines = state.clashFileLines;
  const wrap = state.clashFileWrap !== false;
  const width = viewport.clientWidth || 760;
  const heights = new Float32Array(count);
  const offsets = new Float64Array(count + 1);
  let total = 0;

  if (!wrap) {
    for (let i = 0; i < count; i++) {
      heights[i] = FILE_LINE_H;
      offsets[i] = total;
      total += FILE_LINE_H;
    }
  } else {
    if (!fileMeasureCtx) fileMeasureCtx = document.createElement("canvas").getContext("2d");
    const cs = getComputedStyle(viewport);
    fileMeasureCtx.font = `${cs.fontSize} ${cs.fontFamily}`;
    // 扣除行号列(54px)与右侧内边距(14px)，再留 1px 余量避免半像素误差
    const avail = Math.max(120, width - 54 - 14 - 1);
    for (let i = 0; i < count; i++) {
      const text = lines[seq ? seq[i] : i] || " ";
      const rows = Math.max(1, Math.ceil((fileMeasureCtx.measureText(text).width + 1) / avail));
      heights[i] = rows * FILE_LINE_H;
      offsets[i] = total;
      total += heights[i];
    }
  }
  offsets[count] = total;
  return { lines, seq, count, wrap, width, heights, offsets, total };
}

function ensureFileLayout(viewport, seq, count) {
  const width = viewport.clientWidth || 760;
  const wrap = state.clashFileWrap !== false;
  if (!fileLayout || fileLayout.lines !== state.clashFileLines || fileLayout.seq !== seq
      || fileLayout.count !== count || fileLayout.wrap !== wrap || fileLayout.width !== width) {
    fileLayout = computeFileLayout(viewport, seq, count);
  }
  return fileLayout;
}

function renderVirtualFileWindow() {
  const viewport = $("clash-file-viewport");
  if (!viewport) return;
  const lines = state.clashFileLines;
  if (!lines.length) return;
  viewport.classList.toggle("is-wrap", state.clashFileWrap !== false);

  const filteredIdx = state.clashFileVisibleIdx;
  const count = filteredIdx ? filteredIdx.length : lines.length;

  let spacer = viewport.querySelector(".clash-file-spacer");
  let layer = viewport.querySelector(".clash-file-lines");
  if (!spacer || !layer) {
    viewport.innerHTML = "";
    spacer = document.createElement("div");
    spacer.className = "clash-file-spacer";
    layer = document.createElement("div");
    layer.className = "clash-file-lines";
    spacer.appendChild(layer);
    viewport.appendChild(spacer);
  }

  if (count === 0) {
    spacer.style.height = "auto";
    layer.style.transform = "translateY(0px)";
    layer.innerHTML = `<div class="clash-file-placeholder">当前文件没有匹配 “${esc(state.clashFileFilter)}” 的行</div>`;
    return;
  }

  const layout = ensureFileLayout(viewport, filteredIdx, count);
  const { offsets, heights } = layout;
  spacer.style.height = layout.total + "px";

  const viewH = viewport.clientHeight || 520;
  const scrollTop = viewport.scrollTop || 0;
  const start = Math.max(0, lowerBoundOffset(offsets, scrollTop, count + 1) - 1 - FILE_OVERSCAN);
  const firstPastEnd = lowerBoundOffset(offsets, scrollTop + viewH, count + 1);
  const end = Math.min(count, firstPastEnd + FILE_OVERSCAN);

  layer.style.transform = `translateY(${offsets[start]}px)`;
  const frag = document.createDocumentFragment();
  for (let i = start; i < end; i++) {
    const lineNo = filteredIdx ? filteredIdx[i] : i;
    const row = document.createElement("div");
    row.className = "clash-file-line";
    row.style.height = heights[i] + "px";
    const ln = document.createElement("span");
    ln.className = "clash-file-ln";
    ln.textContent = String(lineNo + 1);
    const code = document.createElement("span");
    code.className = "clash-file-code";
    code.textContent = lines[lineNo];
    row.append(ln, code);
    frag.appendChild(row);
  }
  layer.innerHTML = "";
  layer.appendChild(frag);
}

function updateClashFileActiveHighlight() {
  const listEl = $("clash-file-list");
  if (!listEl) return;
  listEl.querySelectorAll(".clash-file-item").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.key === state.clashFileKey);
  });
}

export function renderClashFiles(meta) {
  if (!meta) return;
  const list = meta.files || [];
  const listEl = $("clash-file-list");
  listEl.innerHTML = `<div class="clash-dir">${esc(meta.dir)}</div>` + list.map((f) => `
    <button type="button" class="clash-file-item ${f.exists ? "" : "is-missing"} ${f.key === state.clashFileKey ? "is-active" : ""}"
            data-key="${esc(f.key)}" ${f.exists ? "" : "disabled"}>
      <span class="clash-file-name">${esc(f.label)}</span>
      <span class="clash-file-size">${f.exists ? fmtBytes(f.size) : "不存在"}</span>
    </button>`).join("") + `
    <div class="clash-dir-note">当前生效配置：<b>${esc(meta.current || "—")}</b></div>`;

  if (!state.clashFileKey) {
    const curItem = meta.current && list.find((f) => f.exists && f.key === "profile-" + meta.current);
    const fallback = list.find((f) => f.exists);
    const pick = curItem || fallback;
    if (pick) loadClashFile(pick.key);
  } else {
    updateClashFileActiveHighlight();
  }
}

export async function loadClashFile(key, { preserveScroll = false } = {}) {
  const viewport = $("clash-file-viewport");
  const prevTop = preserveScroll && viewport ? viewport.scrollTop : 0;
  setState({ clashFileKey: key });
  updateClashFileActiveHighlight();

  if (!preserveScroll && viewport) {
    viewport.innerHTML = `<div class="clash-file-placeholder">加载中…</div>`;
  }

  try {
    const res = await fetchClashFileApi(key);
    if (res.skipped || res.aborted) return;
    const j = res.data;
    const lines = String(j.content || "").split(/\r?\n/);
    const nextFilter = preserveScroll ? state.clashFileFilter : "";
    setState({
      clashFileLines: lines,
      clashFileFilter: nextFilter,
      clashFileVisibleIdx: computeFilteredIndices(lines, nextFilter),
    });

    const head = $("clash-file-head");
    head.innerHTML = `
      <div class="clash-file-head-meta">
        <b>${esc(j.label)}</b>
        <span class="dim">${esc(j.path)} · ${j.lines} 行 · 已脱敏</span>
      </div>
      <div class="clash-file-head-tools">
        <button type="button" class="clash-file-wrapbtn" id="clash-file-wrap"
                aria-pressed="${state.clashFileWrap !== false}" title="长行自动换行显示">自动换行</button>
        <input type="text" class="clash-file-filter" id="clash-file-filter"
               placeholder="文件内过滤行…" value="${esc(state.clashFileFilter)}" autocomplete="off">
        <span class="clash-count" id="clash-file-match-count"></span>
      </div>
    `;
    const filterInput = $("clash-file-filter");
    if (filterInput) {
      let ft = null;
      filterInput.addEventListener("input", () => {
        clearTimeout(ft);
        ft = setTimeout(() => {
          const val = filterInput.value;
          const idx = computeFilteredIndices(state.clashFileLines, val);
          setState({ clashFileFilter: val, clashFileVisibleIdx: idx });
          if (viewport) viewport.scrollTop = 0;
          renderVirtualFileWindow();
          const mc = $("clash-file-match-count");
          if (mc) mc.textContent = idx ? `命中 ${idx.length} 行` : "";
        }, 120);
      });
    }
    const wrapBtn = $("clash-file-wrap");
    if (wrapBtn) {
      wrapBtn.addEventListener("click", () => {
        setState({ clashFileWrap: state.clashFileWrap === false });
        wrapBtn.setAttribute("aria-pressed", String(state.clashFileWrap));
        fileLayout = null;
        if (viewport) viewport.scrollTop = 0;
        renderVirtualFileWindow();
      });
    }

    if (viewport) {
      viewport.innerHTML = "";
      viewport.scrollTop = prevTop;
    }
    renderVirtualFileWindow();
  } catch (e) {
    if (isAbortError(e)) return;
    setState({ clashFileLines: [], clashFileVisibleIdx: null });
    if (viewport) {
      viewport.innerHTML = `<div class="clash-file-placeholder is-err">加载失败：${esc(e.message)}</div>`;
    }
  }
}

/* ── 订阅地址配置：收进抽屉，不再常驻在页面上 ── */
function openSubscriptionDrawer() {
  const sub = (state.clashData.quota && state.clashData.quota.subscription) || {};

  const wrap = document.createElement("div");
  wrap.className = "rule-form";
  wrap.innerHTML = `
    <label class="rule-field"><span>订阅 / 用户信息接口地址</span>
      <input id="quota-sub-url" class="clash-search" placeholder="https://…/api/v1/user/… 或订阅链接" autocomplete="off">
    </label>
    <label class="rule-field"><span>备注名（可选）</span>
      <input id="quota-sub-name" class="clash-search" placeholder="例如：主力机场" autocomplete="off">
    </label>
    <p class="cover-note">支持标准 subscription-userinfo 响应头与 JSON 接口；地址仅保存在本机，不会上传。</p>
  `;
  const urlInput = wrap.querySelector("#quota-sub-url");
  const nameInput = wrap.querySelector("#quota-sub-name");
  urlInput.value = sub.url || "";
  nameInput.value = sub.name || "";

  const saveBtn = createButton({ label: "保存并查询", variant: "primary" }).el;
  const actions = document.createElement("div");
  actions.className = "rule-form__actions";
  actions.appendChild(saveBtn);
  wrap.appendChild(actions);

  const drawer = createDrawer({
    title: "配置订阅地址",
    placement: "right",
    content: wrap,
    onClose: () => { activeDrawer = null; },
  });
  activeDrawer = drawer;
  drawer.open();

  saveBtn.addEventListener("click", async () => {
    const url = urlInput.value.trim();
    const name = nameInput.value.trim();
    if (!url) return toast.warning("请填写订阅地址");
    saveBtn.disabled = true;
    saveBtn.textContent = "查询中…";
    try {
      await saveSubscriptionApi({ url, name });
      const quota = await fetchClash("quota", { force: true });
      if (quota && quota.remote && quota.remote.error) {
        toast.warning("已保存，但拉取失败：" + quota.remote.error);
      } else {
        toast.success("已保存并查询");
      }
      drawer.close();
    } catch (e) {
      if (!isAbortError(e)) toast.error("保存失败：" + e.message);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = "保存并查询";
    }
  });
}

export function renderQuota(q) {
  if (!q) return;
  const l = q.local || {};
  const today = l.today || {};
  const month = l.month || {};
  const last30 = l.last30 || {};

  const todayP = fmtBytesParts(today.total);
  const monthP = fmtBytesParts(month.total);
  const last30P = fmtBytesParts(last30.total);
  const downP = fmtBytesParts(today.down);

  const qKpiHost = $("quota-kpis");
  qKpiHost.className = "ribbon ribbon--compact";
  qKpiHost.innerHTML = [
    clashReadout("今日消耗", `${todayP.num}<small>${todayP.unit}</small>`, `${Number(today.hits || 0).toLocaleString("en-US")} 次命中`, "is-live"),
    clashReadout("本月消耗", `${monthP.num}<small>${monthP.unit}</small>`, month.label || "—", "is-peak"),
    clashReadout("近 30 天", `${last30P.num}<small>${last30P.unit}</small>`, `${last30.days || 0} 天有数据`),
    clashReadout("今日下行", `${downP.num}<small>${downP.unit}</small>`, `↑ ${fmtBytes(today.up)}`, "is-down"),
  ].join("");

  const todayTag = today.label || (state.data && state.data.today) || "今日";
  const rows = [
    { label: `今日 (${todayTag})`, up: today.up, down: today.down, total: today.total, hits: today.hits },
    { label: `本月 (${month.label || "—"})`, up: month.up, down: month.down, total: month.total, hits: month.hits },
    { label: "近 30 天", up: last30.up, down: last30.down, total: last30.total, hits: last30.hits },
  ];

  renderTable($("quota-local"), {
    compact: true,
    columns: [
      { title: "范围", render: (r) => r.label },
      { title: "上行", align: "right", render: (r) => ({ html: `<span class="num-up">${fmtBytes(r.up)}</span>` }) },
      { title: "下行", align: "right", render: (r) => ({ html: `<span class="num-down">${fmtBytes(r.down)}</span>` }) },
      { title: "合计", align: "right", render: (r) => ({ html: `<b>${fmtBytes(r.total)}</b>` }) },
      { title: "命中", align: "right", render: (r) => Number(r.hits || 0).toLocaleString("en-US") },
    ],
    rows,
  });

  const r = q.remote;
  const resHost = $("quota-sub-result");
  resHost.innerHTML = "";
  if (!r) {
    resHost.innerHTML = `<p class="cover-note">未配置订阅地址，点击右上角「配置订阅」填写链接。</p>`;
  } else if (r.error) {
    resHost.innerHTML = `<p class="cover-note is-err">拉取失败：${esc(r.error)}</p>`;
  } else if (r.format === "userinfo") {
    const pct = r.total ? Math.min(100, (r.used / r.total) * 100) : 0;
    const box = document.createElement("div");
    box.className = "quota-remote";
    box.innerHTML = `
      <div class="kv"><span>套餐总量</span><b>${r.total != null ? fmtBytes(r.total) : "—"}</b></div>
      <div class="kv"><span>已用（↑ ${fmtBytes(r.upload)} / ↓ ${fmtBytes(r.download)}）</span><b>${fmtBytes(r.used)} (${pct.toFixed(1)}%)</b></div>
      <div class="kv"><span>剩余</span><b class="is-peak">${r.remain != null ? fmtBytes(r.remain) : "—"}</b></div>
      <div class="kv"><span>到期时间</span><b>${r.expire ? fmtDate(r.expire) : "长期有效 / 未提供"}</b></div>
    `;
    if (r.total) {
      const prog = createProgress({
        percent: pct,
        showText: false,
        className: "quota-remote-bar" + (pct >= 90 ? " rui-progress--danger" : pct >= 75 ? " rui-progress--warning" : ""),
      }).el;
      box.insertBefore(prog, box.firstChild);
    }
    resHost.appendChild(box);
  } else if (r.format === "json") {
    const d = r.data || {};
    const total = d.plan_traffic || d.total_traffic || d.traffic || d.total;
    const used = d.traffic_used || d.used || d.download;
    const remain = d.remaining_traffic || d.remain || (total != null && used != null ? total - used : null);
    resHost.innerHTML = `<div class="quota-remote">
      <div class="kv"><span>套餐总量</span><b>${total != null ? fmtBytes(total) : "—"}</b></div>
      <div class="kv"><span>已用</span><b>${used != null ? fmtBytes(used) : "—"}</b></div>
      <div class="kv"><span>剩余</span><b class="is-peak">${remain != null ? fmtBytes(remain) : "—"}</b></div>
      <div class="kv"><span>原始字段</span><b class="dim">${esc(Object.keys(d).slice(0, 12).join(", "))}</b></div>
    </div>`;
  } else {
    resHost.innerHTML = `<p class="cover-note">订阅内容为节点列表（${fmtBytes(r.bytes)}${r.truncated ? "+，已截断读取" : ""}），未直接包含流量字段。</p>
      ${r.hint ? `<p class="cover-note dim">${esc(r.hint)}</p>` : ""}`;
  }
}

function feedbackHostFor(view) {
  if (view === "status") return $("clash-groups");
  if (view === "proxies") return $("clash-nodes");
  if (view === "rules") return $("clash-rules");
  if (view === "files") return $("clash-file-list");
  if (view === "quota") return $("quota-local");
  return null;
}

export async function fetchClash(view, { force = false, silent = false } = {}) {
  const v = view || state.clashView;
  const host = feedbackHostFor(v);
  if (!silent && !state.clashData[v] && host) {
    showLoading(host, 4);
  }

  try {
    const res = await fetchClashApi(v, { priority: true });
    if (res.skipped || res.aborted) return null;
    const j = res.data;
    state.clashData[v] = j;
    if (v === "files") setState({ clashFileMeta: j });

    if (state.clashView === v) {
      if (v === "status") renderClashStatus(j);
      else if (v === "proxies") renderClashProxies(j);
      else if (v === "rules") renderClashRules(j);
      else if (v === "files") renderClashFiles(j);
      else if (v === "quota") {
        renderQuota(j);
        loadBudget();
      }
    }
    return j;
  } catch (e) {
    if (isAbortError(e)) return null;
    if (!silent || !state.clashData[v]) {
      if (host) showError(host, `读取 Clash ${v} 失败：${e.message}`, () => fetchClash(v, { force: true }));
    }
    return null;
  }
}

export function syncClashViewUi() {
  document.querySelectorAll("#clash-refresh .seg-btn").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.view === state.clashView);
  });
  document.querySelectorAll(".clash-view").forEach((v) => v.classList.add("is-hidden"));
  const viewEl = $("clash-view-" + state.clashView);
  if (viewEl) viewEl.classList.remove("is-hidden");
}

export function toggleClashGroup(groupName) {
  if (state.clashExpandedGroups.has(groupName)) state.clashExpandedGroups.delete(groupName);
  else state.clashExpandedGroups.add(groupName);
  if (state.clashView === "status" && state.clashData.status) {
    renderProxyGroupList($("clash-groups"), state.clashData.status.groups || [], state.clashData.status.groups || []);
  } else if (state.clashView === "proxies" && state.clashData.proxies) {
    renderClashProxies(state.clashData.proxies);
  }
}

export function initClash() {
  const refreshHost = $("clash-manual-refresh-host");
  if (refreshHost) {
    refreshHost.innerHTML = "";
    refreshHost.appendChild(createButton({
      label: "刷新",
      variant: "ghost",
      size: "sm",
      icon: "refresh-cw",
      onClick: () => {
        if (state.clashView === "files") {
          fetchClash("files", { force: true }).then(() => {
            if (state.clashFileKey) loadClashFile(state.clashFileKey, { preserveScroll: true });
          });
        } else {
          fetchClash(state.clashView, { force: true });
        }
      },
    }).el);
  }

  document.querySelectorAll("#clash-refresh .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      setState({ clashView: btn.dataset.view });
      syncClashViewUi();
      bus.emit("url:sync");
      fetchClash(state.clashView);
    });
  });

  document.querySelectorAll("#clash-proxy-mode .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#clash-proxy-mode .seg-btn").forEach((b) => b.classList.remove("is-active"));
      btn.classList.add("is-active");
      setState({ clashProxyView: btn.dataset.mode });
      if (state.clashData.proxies) renderClashProxies(state.clashData.proxies);
    });
  });

  document.querySelectorAll("#clash-proxy-sort .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#clash-proxy-sort .seg-btn").forEach((b) => b.classList.remove("is-active"));
      btn.classList.add("is-active");
      setState({ clashProxySort: btn.dataset.sort });
      if (state.clashData.proxies) renderClashProxies(state.clashData.proxies);
    });
  });

  let proxyTimer = null;
  $("clash-proxy-search").addEventListener("input", () => {
    clearTimeout(proxyTimer);
    proxyTimer = setTimeout(() => {
      if (state.clashData.proxies) renderClashProxies(state.clashData.proxies);
    }, 150);
  });

  let ruleTimer = null;
  $("clash-rule-search").addEventListener("input", () => {
    clearTimeout(ruleTimer);
    ruleTimer = setTimeout(() => {
      if (state.clashData.rules) renderClashRules(state.clashData.rules);
    }, 150);
  });

  $("clash-rule-add").addEventListener("click", openAddRuleDrawer);
  $("clash-rules").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-rule-del]");
    if (btn && !btn.disabled) handleRuleDelete(btn);
  });

  $("clash-file-list").addEventListener("click", (e) => {
    const btn = e.target.closest(".clash-file-item[data-key]");
    if (!btn || btn.disabled) return;
    loadClashFile(btn.dataset.key);
  });

  $("clash-file-viewport").addEventListener("scroll", () => {
    if (fileScrollRaf) return;
    fileScrollRaf = requestAnimationFrame(() => {
      fileScrollRaf = 0;
      renderVirtualFileWindow();
    });
  });

  // 面板宽度变化（窗口缩放 / 侧栏切换）时重算换行布局
  const fileViewportEl = $("clash-file-viewport");
  if (fileViewportEl && typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => {
      if (!state.clashFileLines.length) return;
      fileLayout = null;
      renderVirtualFileWindow();
    }).observe(fileViewportEl);
  }

  $("quota-sub-config").addEventListener("click", openSubscriptionDrawer);

  /* ── 测速 / 切换 / 预算：事件委托挂在面板根节点上，重绘后无需重新绑定 ── */
  const panel = $("panel-clash");
  if (panel) panel.addEventListener("click", handleClashAction);

  const budgetConfig = $("budget-config");
  if (budgetConfig) budgetConfig.addEventListener("click", openBudgetDrawer);
}

/** 面板与抽屉共用的操作事件委托（节点测速 / 整组测速 / 切换 / 全部测速） */
function handleClashAction(e) {
  const speedNodeBtn = e.target.closest("[data-node-speed]");
  if (speedNodeBtn) {
    e.stopPropagation();
    speedTestNode(speedNodeBtn.dataset.nodeSpeed, speedNodeBtn);
    return;
  }
  const speedGroupBtn = e.target.closest("[data-group-speed]");
  if (speedGroupBtn) {
    e.stopPropagation();
    speedTestGroup(speedGroupBtn.dataset.groupSpeed, speedGroupBtn);
    return;
  }
  const switchBtn = e.target.closest("[data-switch-group][data-switch-node]");
  if (switchBtn) {
    e.stopPropagation();
    const group = switchBtn.dataset.switchGroup;
    const nodeName = switchBtn.dataset.switchNode;
    if (switchBtn.classList.contains("is-current")) {
      toast.info(`${group} 当前已在使用「${nodeName}」`);
      return;
    }
    switchGroupNode(group, nodeName, switchBtn);
    return;
  }
  const speedAllBtn = e.target.closest("#clash-speed-all");
  if (speedAllBtn) {
    e.stopPropagation();
    speedAllGroups(speedAllBtn);
  }
}
