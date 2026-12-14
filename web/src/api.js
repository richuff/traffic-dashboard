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
    if (!r.ok) {
      const err = new Error((j && j.error) || `HTTP ${r.status}`);
      err.status = r.status;
      throw err;
    }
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

/** 某条 (进程, 域名) 组合的连接明细：live 实时 + history 最近 7 天 */
export function fetchConnsApi({ proc, host, day }, opts) {
  const p = new URLSearchParams({ proc, host });
  if (day && day !== "all") p.set("day", day);
  return requestJson("conns", "/api/conns?" + p.toString(), opts);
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
  capture: "/api/capture/status",
};

export function fetchCaptureFlowApi(id) {
  return requestJson("capture-flow", "/api/capture/flow?id=" + encodeURIComponent(id), { priority: true });
}

export function fetchCaptureFlowsApi(params = {}, opts = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== "" && v != null) qs.set(k, v);
  }
  return requestJson("capture-flows", "/api/capture/flows?" + qs.toString(), {
    priority: opts.priority !== false,
  });
}

export function deleteCaptureFlowApi(id) {
  return requestJson("capture-delete", "/api/capture/delete", {
    priority: true,
    method: "POST",
    body: { id },
  });
}

/** 抓包控制：install / start / stop / cert/install / clear */
export function captureActionApi(action, body) {
  return requestJson("capture-action", "/api/capture/" + action, {
    priority: true,
    method: "POST",
    body: body || {},
  });
}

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

export function fetchCheckinApi(auto = false) {
  return requestJson("checkin", "/api/checkin" + (auto ? "?auto=1" : ""), { priority: true });
}

export function saveCheckinCookieApi(fields) {
  // 传对象时按多输入框字段提交，传字符串时兼容整行 Cookie
  const body = typeof fields === "string" ? { action: "save", cookie: fields } : { action: "save", fields };
  return requestJson("checkin", "/api/checkin", { priority: true, method: "POST", body });
}

export function clearCheckinCookieApi() {
  return requestJson("checkin", "/api/checkin", { priority: true, method: "POST", body: { action: "clear" } });
}

export function runCheckinApi() {
  return requestJson("checkin", "/api/checkin", { priority: true, method: "POST", body: { action: "run" } });
}

export function markCheckinDoneApi() {
  return requestJson("checkin", "/api/checkin", { priority: true, method: "POST", body: { action: "mark-done" } });
}

export function probeCheckinApi() {
  return requestJson("checkin", "/api/checkin", { priority: true, method: "POST", body: { action: "probe" } });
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

export function delayGroupApi(group, timeout = 3000) {
  const p = new URLSearchParams({ group, timeout: String(timeout) });
  return requestJson("delay-group", "/api/clash/delay?" + p.toString(), { priority: true });
}

/** 批量测速：服务端去重后并发执行，适合整组/全部测速 */
export function delayBatchApi(names, timeout = 3000, slot = "delay-batch") {
  return requestJson(slot, "/api/clash/delay-batch", {
    priority: true,
    method: "POST",
    body: { names, timeout },
  });
}

export function selectProxyApi(group, name) {
  return requestJson("select", "/api/clash/select", { priority: true, method: "POST", body: { group, name } });
}

export function closeConnApi(id) {
  return requestJson("close", "/api/clash/close", { priority: true, method: "POST", body: { id } });
}

export function closeAllConnsApi() {
  return requestJson("close-open", "/api/clash/close", { priority: true, method: "POST", body: { all: true } });
}

export function fetchBudgetApi() {
  return requestJson("budget", "/api/budget", { priority: true });
}

export function saveBudgetApi(payload) {
  return requestJson("budget", "/api/budget", { priority: true, method: "POST", body: payload });
}

/* ── 抓包增强：重放 / 收藏 / 暂停 / 一键生成规则 ── */
export function replayCaptureFlowApi(id, patch = {}) {
  return requestJson("capture-replay", "/api/capture/replay", {
    priority: true, method: "POST", body: { id, ...patch },
  });
}

export function starCaptureFlowApi(ids, starred = true) {
  return requestJson("capture-star", "/api/capture/star", {
    priority: true, method: "POST", body: { ids, starred },
  });
}

export function pauseCaptureApi(paused) {
  return requestJson("capture-pause", "/api/capture/pause", {
    priority: true, method: "POST", body: { paused },
  });
}

export function captureRulesFromHostsApi(hosts, action = "proxy") {
  return requestJson("capture-rules", "/api/capture/rules/from-hosts", {
    priority: true, method: "POST", body: { hosts, action },
  });
}

/* ── 定时报告 ── */
export function fetchReportsApi() {
  return requestJson("reports", "/api/reports", { priority: true });
}

export function saveReportsApi(payload) {
  return requestJson("reports", "/api/reports", { priority: true, method: "POST", body: payload });
}

export function pushReportApi() {
  return requestJson("report-push", "/api/reports/push", { priority: true, method: "POST", body: {} });
}

/* ── 数据库维护 ── */
export function dbBackupApi() {
  return requestJson("db-backup", "/api/db/backup", { priority: true, method: "POST", body: {} });
}

export function dbVacuumApi() {
  return requestJson("db-vacuum", "/api/db/vacuum", { priority: true, method: "POST", body: {} });
}

export function dbRestoreApi(file) {
  return requestJson("db-restore", "/api/db/restore", { priority: true, method: "POST", body: { file } });
}

export function fetchDbBackupsApi() {
  return requestJson("db-backups", "/api/db/backups", { priority: true });
}

export function loginApi(password, remember = true) {
  return requestJson("auth-login", "/api/login", { priority: true, method: "POST", body: { password, remember } });
}

export function logoutApi() {
  return requestJson("auth-logout", "/api/logout", { priority: true, method: "POST", body: {} });
}
