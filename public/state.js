"use strict";

export const TABS = ["chain", "procs", "hosts", "routes", "stats", "clash", "records", "capture"];
export const CLASH_VIEWS = ["status", "proxies", "rules", "files", "quota"];
export const THEME_KEY = "traffic-ledger-theme";

export const state = {
  theme: "light",
  tab: "chain",
  filter: "all",
  data: null,
  stats: null,
  records: [],
  day: "",
  sortProcs: "total",
  sortHosts: "total",
  statsRange: 7,
  clashView: "status",
  clashData: {},
  clashFileKey: "",
  clashFileMeta: null,
  clashFileLines: [],
  clashFileFilter: "",
  clashFileVisibleIdx: null,
  clashFileWrap: true,
  clashExpandedGroups: new Set(),
  clashProxyView: "grouped",   // "grouped" | "flat"
  clashProxySort: "default",   // "default" | "delay-asc" | "delay-desc" | "name"
  q: "",
  exit: "",
  rule: "",
};

/* 渲染签名缓存，统一管理以便在主题切换或强制刷新时精准失效 */
export const renderSig = Object.create(null);

export function invalidateSig(...keys) {
  if (!keys.length) {
    for (const k of Object.keys(renderSig)) delete renderSig[k];
    return;
  }
  for (const k of keys) delete renderSig[k];
}

/* 轻量事件总线：解耦模块通信，保持 state -> render 单向数据流 */
const listeners = new Map();

export const bus = {
  on(event, fn) {
    let set = listeners.get(event);
    if (!set) {
      set = new Set();
      listeners.set(event, set);
    }
    set.add(fn);
    return () => set.delete(fn);
  },
  emit(event, payload) {
    const set = listeners.get(event);
    if (!set) return;
    for (const fn of set) fn(payload);
  },
};

export function setState(patch) {
  Object.assign(state, patch);
}

export function buildQuery() {
  const p = new URLSearchParams();
  if (state.day) p.set("day", state.day);
  if (state.q) p.set("q", state.q);
  if (state.exit) p.set("exit", state.exit);
  if (state.rule) p.set("rule", state.rule);
  return p.toString();
}

export function hasFilter() {
  return Boolean(state.q || state.exit || state.rule);
}
