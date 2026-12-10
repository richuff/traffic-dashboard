"use strict";

import { initTooltip, toast } from "/vendor/richuff-ui/vanilla/index.js";
import { $, isAbortError } from "./utils/format.js";
import { fetchSnapshotApi } from "./api.js";
import { bus, buildQuery, CLASH_VIEWS, setState, state, TABS } from "./state.js";
import {
  getSearchInput, initFilters, initTabs, initTheme, initTopbar,
  renderFilterNote, renderFilterOptions, renderOfflineStatus, renderStatus,
  syncFilterControls, syncFilterInputs, syncTabUi,
} from "./modules/topbar.js";
import { initRail, renderEvents, renderKpi } from "./modules/rail.js";
import { initChain, renderChain, syncChainFilterUi } from "./modules/chain.js";
import { initProcs, renderProcs } from "./modules/procs.js";
import { initHosts, renderHosts } from "./modules/hosts.js";
import { renderRoutes } from "./modules/routes.js";
import { fetchStats, initStats, renderStats } from "./modules/stats.js";
import { fetchRecords, renderRecords } from "./modules/records.js";
import { openInspect } from "./modules/inspect.js";
import { initCapture, loadCapture } from "./modules/capture.js";
import { initExport } from "./modules/export.js";
import {
  fetchClash, initClash, openNodeDetail, syncClashViewUi, toggleClashGroup,
} from "./modules/clash.js";

let pollTick = 0;

/* ══════════════════════════ URL 路由 ══════════════════════════ */

function syncUrl() {
  const p = new URLSearchParams();
  if (state.q) p.set("q", state.q);
  if (state.exit) p.set("exit", state.exit);
  if (state.rule) p.set("rule", state.rule);
  if (state.day) p.set("day", state.day);
  if (state.tab === "clash" && state.clashView !== "status") p.set("view", state.clashView);
  const qs = p.toString();
  const url = "#" + state.tab + (qs ? "&" + qs : "");
  if (location.hash !== url) history.replaceState(null, "", url);
}

function readUrl() {
  const raw = location.hash.slice(1);
  const ampIdx = raw.indexOf("&");
  const tab = ampIdx >= 0 ? raw.slice(0, ampIdx) : raw;
  const qs = ampIdx >= 0 ? raw.slice(ampIdx + 1) : "";
  const p = new URLSearchParams(qs);
  const view = p.get("view") || "";
  setState({
    q: p.get("q") || "",
    exit: p.get("exit") || "",
    rule: p.get("rule") || "",
    day: p.get("day") || "",
    ...(CLASH_VIEWS.includes(view) ? { clashView: view } : {}),
  });
  syncFilterInputs();
  syncClashViewUi();
  return TABS.includes(tab) ? tab : "chain";
}

/* ══════════════════════════ 单向渲染调度（state → render） ══════════════════════════ */

function renderShared(d) {
  if (!d) return;
  renderStatus(d);
  renderKpi(d);
  renderFilterOptions(d);
  renderFilterNote(d);
  syncFilterControls();
  renderEvents(d);
}

function renderActiveTab() {
  const d = state.data;
  if (state.tab === "chain") renderChain(d);
  else if (state.tab === "procs") renderProcs(d);
  else if (state.tab === "hosts") renderHosts(d);
  else if (state.tab === "routes") renderRoutes(d);
  else if (state.tab === "stats" && state.stats) renderStats(state.stats);
  else if (state.tab === "records") renderRecords();
}

async function fetchData({ priority = false } = {}) {
  try {
    const res = await fetchSnapshotApi(buildQuery(), { priority });
    if (res.skipped || res.aborted) return;
    const data = res.data;
    // 将显式选中的今日日期归一化到 ""，确保渲染函数保持纯只读
    if (data && data.today && state.day === data.today) {
      setState({ day: "" });
    }
    setState({ data });
    renderShared(data);
    renderActiveTab();
  } catch (e) {
    if (isAbortError(e)) return;
    renderOfflineStatus();
  }
}

function refresh({ priority = true } = {}) {
  fetchData({ priority });
  if (state.tab === "records") fetchRecords({ priority });
  if (state.tab === "stats") fetchStats({ priority });
}

function activateTab(name, updateHash, { skipFetch = false } = {}) {
  const tab = TABS.includes(name) ? name : "chain";
  setState({ tab });
  syncTabUi(tab);
  document.querySelectorAll(".panel").forEach((p) => p.classList.add("is-hidden"));
  const panel = $("panel-" + tab);
  if (panel) panel.classList.remove("is-hidden");
  if (updateHash) syncUrl();

  if (tab === "stats") {
    if (state.stats) renderStats(state.stats);
    if (!skipFetch) fetchStats({ priority: true, silent: !!state.stats });
  } else if (tab === "records") {
    if (state.records.length) renderRecords();
    if (!skipFetch) fetchRecords({ priority: true });
  } else if (tab === "clash") {
    syncClashViewUi();
    if (!skipFetch) fetchClash(state.clashView);
  } else if (tab === "capture") {
    if (!skipFetch) loadCapture({ priority: true });
  } else if (state.data) {
    renderActiveTab();
  }
}

function resetFilters() {
  setState({ q: "", exit: "", rule: "", day: "", filter: "all" });
  syncFilterInputs();
  syncChainFilterUi();
  syncFilterControls();
  syncUrl();
  refresh({ priority: true });
  toast.info("已清空全部筛选");
}

function pollScheduler() {
  if (document.visibilityState === "hidden") return;
  pollTick++;
  fetchData({ priority: false });

  if (state.tab === "records" && pollTick % 2 === 0) {
    fetchRecords({ priority: false, silent: true });
  } else if (state.tab === "stats" && pollTick % 3 === 0) {
    fetchStats({ priority: false, silent: true });
  } else if (state.tab === "clash") {
    if (state.clashView === "status" && pollTick % 2 === 0) {
      fetchClash("status", { silent: true });
    } else if ((state.clashView === "proxies" || state.clashView === "rules") && pollTick % 3 === 0) {
      fetchClash(state.clashView, { silent: true });
    }
  } else if (state.tab === "capture" && pollTick % 2 === 0) {
    loadCapture({ priority: false, silent: true });
  }
}

/* ══════════════════════════ 全局事件委托与快捷键 ══════════════════════════ */

function handleElementActivation(target) {
  const inspectBtn = target.closest("[data-inspect-proc]");
  if (inspectBtn) {
    openInspect(inspectBtn.dataset.inspectProc, inspectBtn.dataset.inspectHost, inspectBtn.dataset.inspectDay || "");
    return true;
  }

  const ruleTag = target.closest("[data-rule]");
  if (ruleTag) {
    const v = ruleTag.dataset.rule;
    setState({ rule: state.rule === v ? "" : v });
    syncFilterInputs();
    syncFilterControls();
    syncUrl();
    refresh({ priority: true });
    return true;
  }

  const procRow = target.closest("tr[data-proc]");
  if (procRow) {
    setState({ q: procRow.dataset.proc });
    syncFilterInputs();
    syncFilterControls();
    activateTab("records", true, { skipFetch: true });
    refresh({ priority: true });
    return true;
  }

  const hostRow = target.closest("tr[data-host]");
  if (hostRow) {
    setState({ q: hostRow.dataset.host });
    syncFilterInputs();
    syncFilterControls();
    activateTab("records", true, { skipFetch: true });
    refresh({ priority: true });
    return true;
  }

  const groupBtn = target.closest(".clash-group-btn[data-group]");
  if (groupBtn) {
    toggleClashGroup(groupBtn.dataset.group);
    return true;
  }

  const nodeTrigger = target.closest("[data-node-detail]");
  if (nodeTrigger) {
    openNodeDetail(nodeTrigger.dataset.nodeDetail);
    return true;
  }

  const flowFilter = target.closest("[data-flow-q]");
  if (flowFilter) {
    const val = flowFilter.dataset.flowQ;
    if (val === "DIRECT") {
      setState({ exit: state.exit === "direct" ? "" : "direct" });
    } else {
      setState({ q: state.q === val ? "" : val });
    }
    syncFilterInputs();
    syncFilterControls();
    syncUrl();
    refresh({ priority: true });
    return true;
  }

  return false;
}

document.addEventListener("click", (e) => {
  handleElementActivation(e.target);
});

document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  const searchEl = getSearchInput();
  const inField = e.target.matches("input, textarea, select, [contenteditable]");
  if (inField) {
    if (e.key === "Escape" && e.target === searchEl) {
      setState({ q: "" });
      syncFilterInputs();
      syncFilterControls();
      syncUrl();
      refresh({ priority: true });
    }
    return;
  }

  if (e.key === "Enter" || e.key === " ") {
    if (e.target.matches("tr.is-clickable, .rui-tag.is-clickable")) {
      e.preventDefault();
      handleElementActivation(e.target);
      return;
    }
  }

  const idx = ["1", "2", "3", "4", "5", "6", "7"].indexOf(e.key);
  if (idx >= 0) {
    activateTab(TABS[idx], true);
    return;
  }
  if (e.key === "/" && searchEl) {
    e.preventDefault();
    e.stopPropagation();
    requestAnimationFrame(() => {
      searchEl.focus();
      searchEl.select();
    });
  }
});

window.addEventListener("hashchange", () => {
  activateTab(readUrl(), false);
  syncFilterControls();
  fetchData({ priority: true });
});

/* ══════════════════════════ 事件总线连接与启动 ══════════════════════════ */

bus.on("tab:request", ({ tab, updateHash }) => activateTab(tab, updateHash));
bus.on("url:sync", syncUrl);
bus.on("data:refresh", (opts) => refresh(opts));
bus.on("filters:reset", resetFilters);
bus.on("stats:range-change", () => {
  // 区间按钮是跨天视图：顶部日期切到「全部日期」，由 statsRange 决定窗口
  if (state.day !== "all") {
    setState({ day: "all" });
    syncFilterInputs();
    syncFilterControls();
    syncUrl();
    fetchData({ priority: true });
  }
  fetchStats({ priority: true });
});

initTheme();
initTopbar();
initTabs();
initFilters();
initRail();
initChain();
initProcs();
initHosts();
initStats();
initExport();
initClash();
initCapture();
initTooltip();

activateTab(readUrl(), false);
syncFilterControls();
fetchData({ priority: true });
setInterval(pollScheduler, 2000);
