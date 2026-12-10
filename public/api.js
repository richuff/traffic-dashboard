"use strict";

/* 统一 API 请求层：按槽位管理 AbortController、校验 HTTP 状态与解析错误 */

const controllers = new Map();

export function abortSlot(slot) {
  const prev = controllers.get(slot);
  if (prev) {
    prev.abort();
    controllers.delete(slot);
  }
}

export function isSlotBusy(slot) {
  return controllers.has(slot);
}

export async function requestJson(slot, url, { priority = false, method = "GET", body = null } = {}) {
  if (priority) {
    abortSlot(slot);
  } else if (controllers.has(slot)) {
    return { skipped: true, data: null };
  }

  const ac = new AbortController();
  controllers.set(slot, ac);
  try {
    const opts = { method, signal: ac.signal };
    if (body != null) {
      opts.headers = { "Content-Type": "application/json" };
      opts.body = JSON.stringify(body);
    }
    const r = await fetch(url, opts);
    const text = await r.text();
    let j = null;
    try { j = text ? JSON.parse(text) : {}; } catch {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      throw new Error("响应 JSON 解析失败");
    }
    if (!r.ok) throw new Error((j && j.error) || `HTTP ${r.status}`);
    if (ac.signal.aborted) return { aborted: true, data: null };
    return { aborted: false, skipped: false, data: j };
  } finally {
    if (controllers.get(slot) === ac) controllers.delete(slot);
  }
}

export function fetchSnapshotApi(query, opts) {
  return requestJson("data", "/api/data?" + query, opts);
}

export function fetchRecordsApi(query, opts) {
  const p = new URLSearchParams(query);
  p.set("limit", "500");
  return requestJson("records", "/api/records?" + p.toString(), opts);
}

export function fetchInspectApi({ proc, host, day }, opts) {
  const p = new URLSearchParams({ proc, host });
  if (day) p.set("day", day);
  return requestJson("inspect", "/api/inspect?" + p.toString(), { priority: true, ...opts });
}

export function fetchStatsApi(query, range, opts) {
  const p = new URLSearchParams(query);
  p.set("range", String(range));
  return requestJson("stats", "/api/stats?" + p.toString(), opts);
}

const CLASH_ENDPOINTS = {
  status: "/api/clash/status",
  proxies: "/api/clash/proxies",
  rules: "/api/clash/rules",
  files: "/api/clash/files",
  quota: "/api/clash/quota",
};

export function fetchClashApi(view, opts) {
  const ep = CLASH_ENDPOINTS[view];
  if (!ep) return Promise.resolve({ skipped: true, data: null });
  return requestJson("clash", ep, { priority: true, ...opts });
}

export function fetchClashFileApi(key) {
  return requestJson("file", "/api/clash/file?key=" + encodeURIComponent(key), { priority: true });
}

export function saveSubscriptionApi(payload) {
  return requestJson("sub", "/api/clash/subscription", { priority: true, method: "POST", body: payload });
}

export function saveRuleApi(payload) {
  return requestJson("rule", "/api/clash/rules", { priority: true, method: "POST", body: payload });
}

/* ── 节点测速 / 切换 / 断开 / 预算 ──
 * 这些是用户主动触发的写操作：各自独立槽位，避免被轮询的 GET 抢占。 */

export function delayNodeApi(name, timeout = 5000) {
  const p = new URLSearchParams({ name, timeout: String(timeout) });
  return requestJson("delay-node", "/api/clash/delay?" + p.toString(), { priority: true });
}

export function delayGroupApi(group, timeout = 5000) {
  const p = new URLSearchParams({ group, timeout: String(timeout) });
  return requestJson("delay-group", "/api/clash/delay?" + p.toString(), { priority: true });
}

export function selectProxyApi(group, name) {
  return requestJson("select", "/api/clash/select", { priority: true, method: "POST", body: { group, name } });
}

export function closeConnApi(id) {
  return requestJson("close", "/api/clash/close", { priority: true, method: "POST", body: { id } });
}

export function closeAllConnsApi() {
  return requestJson("close", "/api/clash/close", { priority: true, method: "POST", body: { all: true } });
}

export function fetchBudgetApi() {
  return requestJson("budget", "/api/budget", { priority: true });
}

export function saveBudgetApi(payload) {
  return requestJson("budget", "/api/budget", { priority: true, method: "POST", body: payload });
}
