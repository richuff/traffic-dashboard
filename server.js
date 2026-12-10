"use strict";

/**
 * 流量转发台 — Clash Verge Rev (Mihomo) 流量记录与转发链路台账
 * 数据源：Mihomo 内核 RESTful API（Windows 命名管道，无需开放 external-controller）
 */

const fs = require("fs");
const path = require("path");
const http = require("http");
const { DatabaseSync } = require("node:sqlite");

const PORT = Number(process.env.PORT || 7900);
// 轮询间隔：越短越不容易漏掉秒级短连接（可用环境变量 POLL_MS 调整）
const POLL_MS = Number(process.env.POLL_MS || 250);
const NODE_REFRESH_MS = 15000;
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, "public");
const DB_FILE = path.join(ROOT, "traffic.db");

/* Clash Verge 配置目录与订阅设置 */
const APPDATA = process.env.APPDATA || path.join(process.env.USERPROFILE || "", "AppData", "Roaming");
const CLASH_DIR = path.join(APPDATA, "io.github.clash-verge-rev.clash-verge-rev");
const SUB_FILE = path.join(ROOT, "subscription.json"); // { url, name } — 用户手动填的订阅地址

/* ══════════════════════════ 数据库 ══════════════════════════ */

const db = new DatabaseSync(DB_FILE);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;

  CREATE TABLE IF NOT EXISTS traffic_daily (
    day        TEXT NOT NULL,
    proc       TEXT NOT NULL,
    host       TEXT NOT NULL,
    proxy      TEXT NOT NULL,
    rule       TEXT,
    rule_payload TEXT,
    network    TEXT,
    up         INTEGER NOT NULL DEFAULT 0,
    down       INTEGER NOT NULL DEFAULT 0,
    hits       INTEGER NOT NULL DEFAULT 0,
    first_seen INTEGER,
    last_seen  INTEGER,
    PRIMARY KEY (day, proc, host, proxy)
  );
  CREATE INDEX IF NOT EXISTS idx_td_day ON traffic_daily(day);

  CREATE TABLE IF NOT EXISTS timeline (
    minute INTEGER PRIMARY KEY,
    up     INTEGER NOT NULL DEFAULT 0,
    down   INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS events (
    ts      INTEGER NOT NULL,
    kind    TEXT NOT NULL,
    message TEXT NOT NULL,
    detail  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_ev_ts ON events(ts);

  -- 每条连接上次被看到的字节数。必须落盘，否则进程重启后会把
  -- 长连接的累计字节当成新增流量再记一遍（曾因此虚高 6 倍）。
  CREATE TABLE IF NOT EXISTS conn_seen (
    id   TEXT PRIMARY KEY,
    up   INTEGER NOT NULL DEFAULT 0,
    down INTEGER NOT NULL DEFAULT 0,
    ts   INTEGER NOT NULL
  );

  -- 每分钟按 (进程, 域名) 聚合，用于异常流量检测的基线
  CREATE TABLE IF NOT EXISTS minute_agg (
    minute INTEGER NOT NULL,
    k      TEXT NOT NULL,
    proc   TEXT,
    host   TEXT,
    up     INTEGER NOT NULL DEFAULT 0,
    down   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (minute, k)
  );
  CREATE INDEX IF NOT EXISTS idx_ma_minute ON minute_agg(minute);

  -- 内核累计字节的当日快照。轮询看不到「2 秒内建立又关闭」的短连接，
  -- 台账会比内核少记一部分；用这张表把差额明确算出来，而不是假装没有。
  CREATE TABLE IF NOT EXISTS kernel_day (
    day  TEXT PRIMARY KEY,
    up   INTEGER NOT NULL DEFAULT 0,
    down INTEGER NOT NULL DEFAULT 0
  );
`);

const stUpsertTraffic = db.prepare(`
  INSERT INTO traffic_daily (day,proc,host,proxy,rule,rule_payload,network,up,down,hits,first_seen,last_seen)
  VALUES (?,?,?,?,?,?,?,?,?,0,?,?)
  ON CONFLICT(day,proc,host,proxy) DO UPDATE SET
    up = up + excluded.up,
    down = down + excluded.down,
    last_seen = excluded.last_seen,
    rule = excluded.rule,
    rule_payload = excluded.rule_payload,
    network = excluded.network
`);

// 命中次数只在「首次观测到这条连接」时 +1，和轮询频率无关
const stBumpHit = db.prepare(`
  INSERT INTO traffic_daily (day,proc,host,proxy,rule,rule_payload,network,up,down,hits,first_seen,last_seen)
  VALUES (?,?,?,?,?,?,?,0,0,1,?,?)
  ON CONFLICT(day,proc,host,proxy) DO UPDATE SET hits = hits + 1
`);

const stUpsertTimeline = db.prepare(`
  INSERT INTO timeline (minute,up,down) VALUES (?,?,?)
  ON CONFLICT(minute) DO UPDATE SET up = up + excluded.up, down = down + excluded.down
`);

const stInsertEvent = db.prepare(`INSERT INTO events (ts,kind,message,detail) VALUES (?,?,?,?)`);

const stUpsertMinuteAgg = db.prepare(`
  INSERT INTO minute_agg (minute, k, proc, host, up, down) VALUES (?,?,?,?,?,?)
  ON CONFLICT(minute, k) DO UPDATE SET
    up = up + excluded.up, down = down + excluded.down
`);

// 内核累计字节的当日累计值，用于衡量轮询漏掉了多少短连接流量
const stUpsertKernelDay = db.prepare(`
  INSERT INTO kernel_day (day, up, down) VALUES (?,?,?)
  ON CONFLICT(day) DO UPDATE SET up = up + excluded.up, down = down + excluded.down
`);

function logEvent(kind, message, detail) {
  try {
    stInsertEvent.run(Date.now(), kind, message, detail ? JSON.stringify(detail) : null);
  } catch { /* ignore */ }
}

/* ══════════════════════════ 内核 API ══════════════════════════ */

let pipeName = null;
const SECRETS = [];

function loadClashSecrets() {
  const found = [];
  const add = (s) => {
    if (typeof s !== "string") return;
    if (!found.includes(s)) found.push(s);
  };
  if (process.env.CLASH_SECRET) add(process.env.CLASH_SECRET);
  for (const fname of ["clash-verge.yaml", "config.yaml"]) {
    try {
      const txt = fs.readFileSync(path.join(CLASH_DIR, fname), "utf8");
      const m = txt.match(/^\s*secret:\s*['"]?([^'"#\r\n]*?)['"]?\s*(?:#.*)?$/m);
      if (m && m[1] !== undefined) add(m[1].trim());
    } catch { /* ignore */ }
  }
  add("set-your-secret");
  add("");
  add("clash");
  SECRETS.splice(0, SECRETS.length, ...found);
}

loadClashSecrets();

function discoverPipe() {
  try {
    const names = fs.readdirSync("\\\\.\\pipe\\").filter((n) => n.includes("verge-mihomo"));
    if (!names.length) return null;
    return names.find((n) => n.includes("production")) || names[0];
  } catch {
    return null;
  }
}

function apiGet(pathname, attempt = 0) {
  return new Promise((resolve, reject) => {
    if (!pipeName) pipeName = discoverPipe();
    if (!pipeName) return reject(new Error("未找到 Mihomo 内核管道（Verge 未运行？）"));
    if (!SECRETS.length) loadClashSecrets();

    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      fn(val);
    };

    const req = http.get(
      {
        socketPath: "\\\\.\\pipe\\" + pipeName,
        path: pathname,
        headers: { Authorization: "Bearer " + (SECRETS[0] || "") },
        timeout: 8000,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (d) => (body += d));
        res.on("end", () => {
          if (res.statusCode === 401) {
            if (attempt + 1 < SECRETS.length) {
              const next = SECRETS.shift();
              SECRETS.push(next);
              return apiGet(pathname, attempt + 1).then(
                (v) => done(resolve, v),
                (err) => done(reject, err)
              );
            }
            return done(reject, new Error("内核 API 鉴权失败（HTTP 401，请检查 secret）"));
          }
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return done(reject, new Error(`内核 API 返回 HTTP ${res.statusCode}: ${body.slice(0, 120)}`));
          }
          try {
            done(resolve, JSON.parse(body));
          } catch {
            done(reject, new Error("解析响应失败: " + body.slice(0, 160)));
          }
        });
      }
    );
    req.on("error", (e) => {
      pipeName = null;
      done(reject, e);
    });
    req.on("timeout", () => {
      pipeName = null;
      req.destroy();
      done(reject, new Error("内核 API 超时"));
    });
  });
}

/**
 * 向内核发写请求（PUT / PATCH / DELETE）。与 apiGet 同样走命名管道，
 * 401 时轮换 secret 重试；204 空响应体返回 {}。
 */
function apiWrite(method, pathname, bodyObj, attempt = 0) {
  return new Promise((resolve, reject) => {
    if (!pipeName) pipeName = discoverPipe();
    if (!pipeName) return reject(new Error("未找到 Mihomo 内核管道（Verge 未运行？）"));
    if (!SECRETS.length) loadClashSecrets();

    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      fn(val);
    };

    const payload = bodyObj === undefined ? null : Buffer.from(JSON.stringify(bodyObj), "utf8");
    const headers = { Authorization: "Bearer " + (SECRETS[0] || "") };
    if (payload) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = payload.length;
    }

    const req = http.request(
      {
        socketPath: "\\\\.\\pipe\\" + pipeName,
        path: pathname,
        method,
        headers,
        timeout: 15000,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (d) => (body += d));
        res.on("end", () => {
          if (res.statusCode === 401) {
            if (attempt + 1 < SECRETS.length) {
              const next = SECRETS.shift();
              SECRETS.push(next);
              return apiWrite(method, pathname, bodyObj, attempt + 1).then(
                (v) => done(resolve, v),
                (err) => done(reject, err)
              );
            }
            return done(reject, new Error("内核 API 鉴权失败（HTTP 401，请检查 secret）"));
          }
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return done(reject, new Error(`内核 API 返回 HTTP ${res.statusCode}: ${body.slice(0, 160)}`));
          }
          const txt = body.trim();
          if (!txt) return done(resolve, {});
          try {
            done(resolve, JSON.parse(txt));
          } catch {
            done(resolve, { raw: txt.slice(0, 200) });
          }
        });
      }
    );
    req.on("error", (e) => {
      pipeName = null;
      done(reject, e);
    });
    req.on("timeout", () => {
      pipeName = null;
      req.destroy();
      done(reject, new Error("内核 API 超时"));
    });
    if (payload) req.write(payload);
    req.end();
  });
}

/* ══════════════════════════ 采集状态 ══════════════════════════ */

const state = {
  online: false,
  version: "",
  lastPoll: 0,
  lastError: null,
  node: "",
  groups: [],
  conns: [],
  kernelUp: 0,
  kernelDown: 0,
  pollCount: 0,
};

/** connId -> {up, down, ts}，内存缓存；权威副本在 conn_seen 表 */
const seen = new Map();
let lastNodeRefresh = 0;

/** 启动时把上次的连接字节数读回内存，避免重启后重复计数 */
function loadSeen() {
  try {
    const rows = db.prepare("SELECT id, up, down, ts FROM conn_seen").all();
    for (const r of rows) seen.set(r.id, { up: r.up, down: r.down, ts: r.ts });
    return rows.length;
  } catch {
    return 0;
  }
}

const stSaveSeen = db.prepare(`
  INSERT INTO conn_seen (id, up, down, ts) VALUES (?,?,?,?)
  ON CONFLICT(id) DO UPDATE SET up = excluded.up, down = excluded.down, ts = excluded.ts
`);
const stDropSeen = db.prepare("DELETE FROM conn_seen WHERE id = ?");

/* ══════════════════════════ 异常流量检测 ══════════════════════════
 * 目的：回答「某个进程为什么突然吃掉全部带宽」。
 * 做法：以 (proc, host) 为键累计每分钟字节，和该键的历史均值比较；
 *       超过阈值倍数且绝对量够大才告警，避免小流量的倍数噪声。
 *       同一键 10 分钟内只告警一次。
 */

const ALERT_WINDOW_MIN = 5;        // 用最近 5 分钟做基线
const ALERT_RATIO = 4;             // 超过基线 4 倍
const ALERT_MIN_BYTES = 8 * 1024 * 1024;  // 且本分钟至少 8 MB
const ALERT_COOLDOWN_MS = 10 * 60 * 1000;

/** key = proc\0host -> {down, up, hits} 本分钟累计 */
const minuteAgg = new Map();
let aggMinute = -1;
let lastAggPrune = 0;
/** key -> 上次告警时间 */
const alertCooldown = new Map();

/** 上一轮读到的内核累计字节，用于算增量（首轮为 null，不计） */
let lastKernelUp = null;
let lastKernelDown = null;

/**
 * 本次运行的会话计数。覆盖率必须比「同一段时间内」的两组数：
 * 台账里可能还躺着本服务启动之前记的历史流量，而内核累计又会在内核重启时归零，
 * 直接拿全天总量相除只会得出一个被夹到 100% 的假数字。
 * 所以两边都只累计本进程启动之后观测到的增量。
 */
const session = { ledgerUp: 0, ledgerDown: 0, kernelUp: 0, kernelDown: 0 };

/**
 * 实时速率：保留最近 ~10 秒的台账累计采样，取窗口首尾差除以时间差。
 * 用台账增量而不是内核累计，因为台账才是页面上「今日流量」的同源数据；
 * 内核计数器在内核重启时会归零，用它算速率会出现负数。
 */
const rateSamples = [];
const RATE_WINDOW_MS = 10000;
const rate = { up: 0, down: 0 };

function sampleRate(now) {
  rateSamples.push({ t: now, up: session.ledgerUp, down: session.ledgerDown });
  while (rateSamples.length > 2 && now - rateSamples[0].t > RATE_WINDOW_MS) rateSamples.shift();
  const first = rateSamples[0];
  const dt = (now - first.t) / 1000;
  if (dt <= 0.4) return; // 窗口太短，速率抖动大，保留上一次的值
  rate.up = Math.max(0, Math.round((session.ledgerUp - first.up) / dt));
  rate.down = Math.max(0, Math.round((session.ledgerDown - first.down) / dt));
}

function checkAnomaly(key, proc, host, down, up, now) {
  if (down + up < ALERT_MIN_BYTES) return;

  const hist = db
    .prepare(
      `SELECT up, down FROM minute_agg
       WHERE minute >= ? AND minute < ? AND k = ? ORDER BY minute DESC`
    )
    .all(now - ALERT_WINDOW_MIN, now, key);

  if (hist.length < 2) return; // 样本太少，不下结论

  const avg = hist.reduce((s, r) => s + r.up + r.down, 0) / hist.length;
  if (avg <= 0) return;

  const cur = down + up;
  if (cur < avg * ALERT_RATIO) return;

  // 均值太小（几分钟前几乎没流量）时倍数会大到荒谬，倍数失去意义。
  // 这种情况只报绝对量，避免「是均值的 525.4 倍」这种看不懂的话。
  const meaningfulRatio = avg >= ALERT_MIN_BYTES / 8;

  const last = alertCooldown.get(key) || 0;
  if (Date.now() - last < ALERT_COOLDOWN_MS) return;
  alertCooldown.set(key, Date.now());

  const mb = (n) => (n / 1048576).toFixed(1) + " MB";
  const msg = meaningfulRatio
    ? `流量异常：${proc} → ${host} 本分钟 ${mb(cur)}，是前 ${ALERT_WINDOW_MIN} 分钟均值 ${mb(avg)} 的 ${(cur / avg).toFixed(1)} 倍`
    : `流量异常：${proc} → ${host} 本分钟 ${mb(cur)}，此前 ${ALERT_WINDOW_MIN} 分钟几乎无流量`;
  logEvent("alert", msg, { proc, host, current: cur, average: avg, ratio: avg > 0 ? cur / avg : null });
}


function dayStr(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function refreshNodes() {
  try {
    const p = await apiGet("/proxies");
    const groups = [];
    const candidates = [];
    for (const [name, v] of Object.entries(p.proxies || {})) {
      if (!Array.isArray(v.all)) continue;
      groups.push({ name, now: v.now || "", type: v.type, count: v.all.length });
      if (!v.now) continue;
      // 排除直连/拒绝这类占位出口，它们不是真正的节点
      if (v.now === "DIRECT" || v.now === "REJECT") continue;
      let score = 0;
      if (name.includes("选择节点")) score = 100;
      else if (name === "GLOBAL") score = 10;
      else if (/节点|Proxy|出口|自动|Auto/i.test(name)) score = 50;
      candidates.push({ score, now: v.now });
    }
    candidates.sort((a, b) => b.score - a.score);
    const node = candidates.length ? candidates[0].now : "";
    if (node && state.node && node !== state.node) {
      logEvent("node", `节点切换：${state.node} → ${node}`, { from: state.node, to: node });
    }
    state.node = node || state.node;
    state.groups = groups;
    lastNodeRefresh = Date.now();
  } catch (e) {
    /* 节点信息刷新失败不致命 */
  }
}

function normalizeConn(c) {
  const m = c.metadata || {};
  const host = m.host || m.destinationIP || m.remoteDestination || "(未知)";
  const proxy = (Array.isArray(c.chains) && c.chains[0]) || "DIRECT";
  return {
    id: c.id,
    proc: m.process || "(系统)",
    host,
    proxy,
    rule: c.rule || "Match",
    rulePayload: c.rulePayload || "",
    network: m.network || "tcp",
    sourceIP: m.sourceIP || "",
    destIP: m.destinationIP || m.remoteDestination || "",
    start: c.start,
    up: c.upload || 0,
    down: c.download || 0,
  };
}

let polling = false;

async function refreshVersion() {
  try {
    const v = await apiGet("/version");
    if (v && v.version) state.version = v.version;
  } catch { /* ignore */ }
}

async function poll() {
  if (polling) return;
  polling = true;
  try {
    const wasOnline = state.online;
    const data = await apiGet("/connections");
    const now = Date.now();
    state.online = true;
    state.lastError = null;
    state.lastPoll = now;
    state.pollCount++;
    state.kernelUp = data.uploadTotal || 0;
    state.kernelDown = data.downloadTotal || 0;

    if (!wasOnline || !state.version) {
      refreshVersion();
      lastNodeRefresh = 0;
      if (!wasOnline && state.pollCount > 1) {
        logEvent("system", "内核管道重新连接");
      }
    }

    const raw = data.connections || [];
    const conns = raw.map(normalizeConn);
    state.conns = conns;

    const day = dayStr(now);
    const minute = Math.floor(now / 60000);
    let mUp = 0;
    let mDown = 0;
    const activeIds = new Set();

    // 内核累计字节的增量，用来衡量轮询漏掉了多少（短连接）
    const kUp = data.uploadTotal || 0;
    const kDown = data.downloadTotal || 0;
    let kdUp = 0;
    let kdDown = 0;
    if (lastKernelDown !== null) {
      if (kUp < lastKernelUp || kDown < lastKernelDown) {
        // 内核重启导致累计计数器归零，重置基线并刷新版本/节点
        logEvent("system", "检测到内核重启，已重置流量增量基线");
        refreshVersion();
        lastNodeRefresh = 0;
      } else {
        kdUp = kUp - lastKernelUp;
        kdDown = kDown - lastKernelDown;
      }
    }
    lastKernelUp = kUp;
    lastKernelDown = kDown;

    // 每分钟重置一次按 (进程,域名) 的聚合桶
    if (minute !== aggMinute) {
      aggMinute = minute;
      minuteAgg.clear();
    }

    db.exec("BEGIN");
    try {
      if (kdUp || kdDown) {
        session.kernelUp += kdUp;
        session.kernelDown += kdDown;
        stUpsertKernelDay.run(day, kdUp, kdDown);
      }

      for (const c of conns) {
        activeIds.add(c.id);
        const prev = seen.get(c.id);
        let dUp = 0;
        let dDown = 0;
        if (!prev) {
          // 第一次见到这条连接。如果它早已建立，它累积的字节是我们开始观测
          // 之前发生的，不该算进台账——只把它当作基线记下来。
          const startedAt = c.start ? new Date(c.start).getTime() : now;
          if (now - startedAt <= 60000) {
            dUp = c.up;
            dDown = c.down;
          }
        } else {
          dUp = Math.max(0, c.up - prev.up);
          dDown = Math.max(0, c.down - prev.down);
        }
        seen.set(c.id, { up: c.up, down: c.down, ts: now });
        // 字节没变化的连接不必重复落盘，降低高频轮询的写放大
        if (!prev || prev.up !== c.up || prev.down !== c.down) {
          stSaveSeen.run(c.id, c.up, c.down, now);
        }
        if (dUp === 0 && dDown === 0) continue;

        // 每条连接只在第一次产生流量时计一次「发起」，和轮询频率无关
        if (!prev || (prev.up === 0 && prev.down === 0)) {
          stBumpHit.run(day, c.proc, c.host, c.proxy, c.rule, c.rulePayload, c.network, now, now);
        }

        mUp += dUp;
        mDown += dDown;
        session.ledgerUp += dUp;
        session.ledgerDown += dDown;
        stUpsertTraffic.run(day, c.proc, c.host, c.proxy, c.rule, c.rulePayload, c.network, dUp, dDown, now, now);

        // 累积到本分钟的 (进程,域名) 桶，并落盘供下分钟做基线
        const key = c.proc + "\u0000" + c.host;
        const bucket = minuteAgg.get(key) || { up: 0, down: 0 };
        bucket.up += dUp;
        bucket.down += dDown;
        minuteAgg.set(key, bucket);
        stUpsertMinuteAgg.run(minute, key, c.proc, c.host, dUp, dDown);
      }

      if (mUp || mDown) {
        stUpsertTimeline.run(minute, mUp, mDown);
      }

      // 清理已关闭超过 2 分钟的连接
      for (const [id, v] of seen) {
        if (!activeIds.has(id) && now - v.ts > 120000) {
          seen.delete(id);
          stDropSeen.run(id);
        }
      }

      db.exec("COMMIT");
    } catch (txErr) {
      try { db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw txErr;
    }

    // 实时速率采样（供 /api/data 的 kpi.upRate / downRate 使用）
    sampleRate(now);

    // 每分钟对累积量达标的桶做异常判定
    for (const [key, v] of minuteAgg) {
      if (v.down + v.up < ALERT_MIN_BYTES) continue;
      const [proc, host] = key.split("\u0000");
      checkAnomaly(key, proc, host, v.down, v.up, minute);
    }

    // 每天清一次两天前的分钟聚合，避免表无限增长
    if (now - lastAggPrune > 86400000) {
      lastAggPrune = now;
      try { db.prepare("DELETE FROM minute_agg WHERE minute < ?").run(Math.floor(now / 60000) - 2880); } catch { /* ignore */ }
      // 顺带清掉过期的告警冷却键
      for (const [k, t] of alertCooldown) {
        if (now - t > ALERT_COOLDOWN_MS * 6) alertCooldown.delete(k);
      }
    }

    if (now - lastNodeRefresh > NODE_REFRESH_MS) refreshNodes();
  } catch (e) {
    state.online = false;
    state.lastError = e.message;
  } finally {
    polling = false;
  }
}

/* ══════════════════════════ 查询接口 ══════════════════════════ */

function fmtBytes(n) {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)) + " " + u[i];
}

function buildTrafficWhere({ day, q, exit, ruleType }, defaultToday = true) {
  const today = dayStr(Date.now());
  const w = [];
  const a = [];
  let effectiveDay = day;
  if (day === "all") {
    effectiveDay = "all";
  } else if (day) {
    w.push("day = ?");
    a.push(day);
  } else if (defaultToday) {
    effectiveDay = today;
    w.push("day = ?");
    a.push(today);
  }
  if (q) {
    const like = "%" + q + "%";
    w.push("(proc LIKE ? OR host LIKE ? OR proxy LIKE ? OR rule LIKE ? OR rule_payload LIKE ?)");
    a.push(like, like, like, like, like);
  }
  if (exit === "proxied") {
    w.push("proxy IS NOT NULL AND proxy <> '' AND proxy NOT IN ('DIRECT','REJECT')");
  } else if (exit === "direct") {
    w.push("(proxy IS NULL OR proxy = '' OR proxy IN ('DIRECT','REJECT'))");
  }
  if (ruleType) {
    w.push("rule = ?");
    a.push(ruleType);
  }
  return {
    today,
    day: effectiveDay,
    whereSql: w.length ? "WHERE " + w.join(" AND ") : "",
    args: a,
  };
}

function buildSnapshot(day, opts = {}) {
  const { today, day: d, whereSql, args } = buildTrafficWhere({
    day,
    q: opts.q,
    exit: opts.exit,
    ruleType: opts.ruleType,
  }, true);
  const isAllDays = d === "all";
  const dayWhere = isAllDays ? "" : "WHERE day = ?";
  const dayArgs = isAllDays ? [] : [d];

  const totals = db
    .prepare(`SELECT COALESCE(SUM(up),0) AS up, COALESCE(SUM(down),0) AS down, COALESCE(SUM(hits),0) AS hits,
                     COUNT(DISTINCT proc) AS procs, COUNT(DISTINCT host) AS hosts
              FROM traffic_daily ${dayWhere}`)
    .get(...dayArgs);

  // 当前筛选命中的合计，用于"筛选后共多少"
  const filtered = db
    .prepare(`SELECT COALESCE(SUM(up),0) AS up, COALESCE(SUM(down),0) AS down, COALESCE(SUM(hits),0) AS hits,
                     COUNT(*) AS rows
              FROM traffic_daily ${whereSql}`)
    .get(...args);

  const procs = db
    .prepare(`SELECT proc, SUM(up) AS up, SUM(down) AS down, SUM(hits) AS hits, COUNT(DISTINCT host) AS hosts
              FROM traffic_daily ${whereSql} GROUP BY proc ORDER BY (SUM(up)+SUM(down)) DESC LIMIT 200`)
    .all(...args);

  const hosts = db
    .prepare(`SELECT host, SUM(up) AS up, SUM(down) AS down, SUM(hits) AS hits, COUNT(DISTINCT proc) AS procs
              FROM traffic_daily ${whereSql} GROUP BY host ORDER BY (SUM(up)+SUM(down)) DESC LIMIT 200`)
    .all(...args);

  const routes = db
    .prepare(`SELECT rule, rule_payload, proxy, SUM(up) AS up, SUM(down) AS down, SUM(hits) AS hits
              FROM traffic_daily ${whereSql} GROUP BY rule, rule_payload, proxy
              ORDER BY (SUM(up)+SUM(down)) DESC LIMIT 100`)
    .all(...args);

  // 供筛选下拉使用，始终基于所选日期范围（不受搜索/规则筛选收窄）
  const ruleTypes = db
    .prepare(`SELECT rule, COUNT(*) AS n, SUM(up+down) AS bytes FROM traffic_daily ${dayWhere}
              GROUP BY rule ORDER BY bytes DESC`)
    .all(...dayArgs);

  const procNames = db
    .prepare(`SELECT proc, SUM(up+down) AS bytes FROM traffic_daily ${dayWhere}
              GROUP BY proc ORDER BY bytes DESC LIMIT 200`)
    .all(...dayArgs);

  const timeline = db
    .prepare(`SELECT minute, up, down FROM timeline WHERE minute >= ? ORDER BY minute ASC`)
    .all(Math.floor(Date.now() / 60000) - 1440);

  const events = db
    .prepare(`SELECT ts, kind, message FROM events ORDER BY ts DESC LIMIT 60`)
    .all();

  const days = db
    .prepare(`SELECT day, SUM(up) AS up, SUM(down) AS down FROM traffic_daily GROUP BY day ORDER BY day DESC LIMIT 60`)
    .all();

  // 内核当日记的累计字节（跨多次重启累加），用于「今日内核总量」展示
  const kd = isAllDays
    ? (db.prepare("SELECT COALESCE(SUM(up),0) AS up, COALESCE(SUM(down),0) AS down FROM kernel_day").get() || { up: 0, down: 0 })
    : (db.prepare("SELECT up, down FROM kernel_day WHERE day = ?").get(d) || { up: 0, down: 0 });
  const kernelDayUp = Number(kd.up) || 0;
  const kernelDayDown = Number(kd.down) || 0;

  // 覆盖率只用本次运行的会话增量比，两边观测窗口严格一致。
  // 差额按总量算：上下行分别取正差会互相抵消，出现「覆盖率 100% 却还有未归因」的矛盾。
  const sessLedger = session.ledgerUp + session.ledgerDown;
  const sessKernel = session.kernelUp + session.kernelDown;
  const gapTotal = Math.max(0, sessKernel - sessLedger);

  return {
    now: Date.now(),
    today,
    status: {
      online: state.online,
      version: state.version,
      lastPoll: state.lastPoll,
      error: state.lastError,
      node: state.node,
      groups: state.groups,
      pollCount: state.pollCount,
      pollMs: POLL_MS,
    },
    day: d,
    kpi: {
      up: totals.up,
      down: totals.down,
      hits: totals.hits,
      procs: totals.procs,
      hosts: totals.hosts,
      active: state.conns.length,
      kernelUp: state.kernelUp,
      kernelDown: state.kernelDown,
      kernelDayUp,
      kernelDayDown,
      sessionUp: session.ledgerUp,
      sessionDown: session.ledgerDown,
      sessionKernelUp: session.kernelUp,
      sessionKernelDown: session.kernelDown,
      gapTotal,
      coverage: sessKernel > 0 ? Math.min(1, sessLedger / sessKernel) : 1,
      upRate: rate.up,
      downRate: rate.down,
      budget: readBudget(),
      budgetStatus: buildBudgetStatus(today),
    },
    filtered,
    active: state.conns
      .slice()
      .sort((a, b) => b.up + b.down - (a.up + a.down))
      .map((c) => ({
        ...c,
        dur: state.lastPoll && c.start ? Math.max(0, Math.floor((state.lastPoll - new Date(c.start).getTime()) / 1000)) : 0,
      })),
    procs,
    hosts,
    routes,
    ruleTypes,
    procNames,
    timeline,
    events,
    days,
  };
}

function buildRecords({ day, q, exit, ruleType, limit }) {
  // 默认查今天；仅当明确传 day="all" 时查全部日期
  const { whereSql, args } = buildTrafficWhere({ day, q, exit, ruleType }, true);
  const sql = `SELECT day, proc, host, proxy, rule, rule_payload, network, up, down, hits, first_seen, last_seen
               FROM traffic_daily ${whereSql}
               ORDER BY (up + down) DESC, day DESC LIMIT ?`;
  args.push(Math.min(Number(limit) || 300, 3000));
  return db.prepare(sql).all(...args);
}

/**
 * 单条 (进程, 域名) 的下钻排查数据：
 * 从台账看出口/规则/网络/按天分布，从 minute_agg 看分钟级趋势，
 * 再从 events 里挑出与该组合相关的异常告警，回答「为什么消耗这么多」。
 */
function buildInspect({ proc, host, day }) {
  proc = String(proc || "");
  host = String(host || "");
  if (!proc || !host) return { error: "缺少 proc 或 host 参数" };

  const scopedDay = day && day !== "all" ? day : "";
  const w = ["proc = ?", "host = ?"];
  const a = [proc, host];
  if (scopedDay) {
    w.push("day = ?");
    a.push(scopedDay);
  }
  const where = "WHERE " + w.join(" AND ");

  const overview = db
    .prepare(
      `SELECT COUNT(*) AS rows,
              COALESCE(SUM(up), 0) AS up, COALESCE(SUM(down), 0) AS down,
              COALESCE(SUM(hits), 0) AS hits,
              MIN(first_seen) AS first_seen, MAX(last_seen) AS last_seen,
              COUNT(DISTINCT day) AS days
       FROM traffic_daily ${where}`
    )
    .get(...a);

  const breakdown = (expr, alias, order = "(SUM(up)+SUM(down)) DESC") =>
    db
      .prepare(`SELECT ${expr} AS ${alias}, SUM(up) AS up, SUM(down) AS down, SUM(hits) AS hits
                FROM traffic_daily ${where}
                GROUP BY ${expr}
                ORDER BY ${order} LIMIT 30`)
      .all(...a);

  const byExit = breakdown("proxy", "name");
  const byRule = breakdown("COALESCE(NULLIF(rule, ''), 'Match')", "name");
  const byNetwork = breakdown("COALESCE(NULLIF(network, ''), 'tcp')", "name");
  const byDay = breakdown("day", "day", "day ASC");

  // minute_agg 只保留最近 48 小时，按日查看时把范围限制到那一天
  const mw = ["proc = ?", "host = ?"];
  const ma = [proc, host];
  if (scopedDay) {
    const start = new Date(scopedDay + "T00:00:00").getTime();
    if (!Number.isNaN(start)) {
      mw.push("minute >= ?", "minute < ?");
      ma.push(Math.floor(start / 60000), Math.floor(start / 60000) + 1440);
    }
  }
  const minutes = db
    .prepare(`SELECT minute, up, down FROM minute_agg WHERE ${mw.join(" AND ")} ORDER BY minute ASC LIMIT 3000`)
    .all(...ma);

  // 告警的 detail 里有结构化的 proc/host；老数据没有则退回文本匹配
  const alerts = db
    .prepare(`SELECT ts, kind, message, detail FROM events WHERE kind = 'alert' ORDER BY ts DESC LIMIT 800`)
    .all()
    .filter((ev) => {
      if (ev.detail) {
        try {
          const d = JSON.parse(ev.detail);
          if (d.proc === proc && d.host === host) return true;
        } catch { /* ignore */ }
      }
      return Boolean(ev.message && ev.message.includes(proc) && ev.message.includes(host));
    })
    .slice(0, 30);

  return { proc, host, day: scopedDay || "all", overview, byExit, byRule, byNetwork, byDay, minutes, alerts };
}

function buildStats({ range, day, q, exit, ruleType }) {
  const today = dayStr(Date.now());
  const rangeMode = range === "all" ? "all" : (Number(range) === 30 ? 30 : 7);
  const w = [];
  const a = [];
  let effectiveScope = "";

  if (day && day !== "all") {
    w.push("day = ?");
    a.push(day);
    effectiveScope = day;
  } else if (rangeMode !== "all") {
    w.push("day >= date(?, ?)");
    a.push(today, `-${rangeMode - 1} day`);
    effectiveScope = `${rangeMode}d`;
  } else {
    effectiveScope = "all";
  }

  if (q) {
    const like = "%" + q + "%";
    w.push("(proc LIKE ? OR host LIKE ? OR proxy LIKE ? OR rule LIKE ? OR rule_payload LIKE ?)");
    a.push(like, like, like, like, like);
  }
  if (exit === "proxied") {
    w.push("proxy IS NOT NULL AND proxy <> '' AND proxy NOT IN ('DIRECT','REJECT')");
  } else if (exit === "direct") {
    w.push("(proxy IS NULL OR proxy = '' OR proxy IN ('DIRECT','REJECT'))");
  }
  if (ruleType) {
    w.push("rule = ?");
    a.push(ruleType);
  }
  const whereSql = w.length ? "WHERE " + w.join(" AND ") : "";

  const days = db
    .prepare(`SELECT day, SUM(up) AS up, SUM(down) AS down, SUM(hits) AS hits
              FROM traffic_daily ${whereSql} GROUP BY day ORDER BY day ASC`)
    .all(...a);

  const procs = db
    .prepare(`SELECT proc, SUM(up) AS up, SUM(down) AS down, SUM(hits) AS hits
              FROM traffic_daily ${whereSql} GROUP BY proc ORDER BY (SUM(up)+SUM(down)) DESC LIMIT 20`)
    .all(...a);

  const hosts = db
    .prepare(`SELECT host, SUM(up) AS up, SUM(down) AS down, SUM(hits) AS hits
              FROM traffic_daily ${whereSql} GROUP BY host ORDER BY (SUM(up)+SUM(down)) DESC LIMIT 20`)
    .all(...a);

  const proxies = db
    .prepare(`SELECT CASE WHEN proxy IS NULL OR proxy = '' OR proxy IN ('DIRECT','REJECT') THEN '直连' ELSE proxy END AS name,
                     SUM(up) AS up, SUM(down) AS down, SUM(hits) AS hits
              FROM traffic_daily ${whereSql} GROUP BY name ORDER BY (SUM(up)+SUM(down)) DESC LIMIT 20`)
    .all(...a);

  const rules = db
    .prepare(`SELECT COALESCE(NULLIF(rule, ''), 'Match') AS name,
                     SUM(up) AS up, SUM(down) AS down, SUM(hits) AS hits
              FROM traffic_daily ${whereSql} GROUP BY name ORDER BY (SUM(up)+SUM(down)) DESC LIMIT 20`)
    .all(...a);

  // 分时段流量：单日查看该日 00-23 时；多日则按 timeline 区间汇总各时段
  const hours = new Array(24).fill(0);
  let hourLabel = today;
  let minStart = 0;
  let minEnd = Number.MAX_SAFE_INTEGER;
  if (day && day !== "all") {
    const startMs = new Date(day + "T00:00:00").getTime();
    if (!Number.isNaN(startMs)) {
      minStart = Math.floor(startMs / 60000);
      minEnd = minStart + 1440;
      hourLabel = day;
    }
  } else {
    const todayStartMs = new Date(today + "T00:00:00").getTime();
    if (rangeMode === "all") {
      minStart = 0;
      hourLabel = "全部记录";
    } else {
      minStart = Math.floor((todayStartMs - (rangeMode - 1) * 86400000) / 60000);
      hourLabel = rangeMode === 7 ? "近 7 天" : "近 30 天";
    }
  }
  const tlRows = db
    .prepare(`SELECT minute, up, down FROM timeline WHERE minute >= ? AND minute < ?`)
    .all(minStart, minEnd);
  const heatMap = new Map();
  for (const p of tlRows) {
    const ts = p.minute * 60000;
    const dt = new Date(ts);
    const h = dt.getHours();
    const bytes = (p.up || 0) + (p.down || 0);
    if (h >= 0 && h < 24) {
      hours[h] += bytes;
      const dk = dayStr(ts);
      let row = heatMap.get(dk);
      if (!row) {
        row = new Array(24).fill(0);
        heatMap.set(dk, row);
      }
      row[h] += bytes;
    }
  }
  const heatmap = [...heatMap.entries()]
    .sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))
    .slice(-14)
    .map(([d, hrs]) => ({ day: d, hours: hrs }));

  let up = 0;
  let down = 0;
  for (const r of days) { up += r.up || 0; down += r.down || 0; }

  return {
    scope: effectiveScope,
    range: rangeMode,
    day: day || "",
    today,
    hourLabel,
    totals: { up, down, total: up + down, days: days.length },
    days,
    hours,
    heatmap,
    procs,
    hosts,
    proxies,
    rules,
  };
}

/* ══════════════════════════ Clash Verge 状态 / 配置 / 流量余额 ══════════════════════════ */

/* 读取配置文件时全面遮盖敏感字段（密码 / uuid / secret / token / 节点 URI / 订阅链接参数） */
const SENSITIVE_KEY_RE =
  /(^|[\s,{[\-])(['"]?)(password|passwd|pwd|uuid|secret|token|access[-_]?token|refresh[-_]?token|auth[-_]?token|authorization|api[-_]?key|private[-_]?key|preshared[-_]?key|psk|auth[-_]?str|obfs[-_]?password|cookie|username|auth)(['"]?)\s*:\s*("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,}\]\r\n#]*)/gi;
const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi;
const URI_AUTH_RE = /((?:trojan|vless|tuic|hysteria2?|hy2|ss|ssr|socks5h?|https?):\/\/)([^@\s"'`<>]+)(@)/gi;
const URI_BLOB_RE = /\b((?:vmess|ssr|ss):\/\/)([A-Za-z0-9+/=_-]{8,})(?!@)/gi;
const URL_PARAM_RE = /([?&](?:token|secret|key|pass|password|auth|uuid|code|access_token|api_key|sub)=)([^&\s"'#<>]+)/gi;
const SUB_PATH_RE = /(\/(?:link|sub|subscribe|api\/v1\/client\/subscribe)\/)([^/?#\s"'<>]+)/gi;

function redactYaml(text) {
  return String(text)
    .split(/\r?\n/)
    .map((line) => {
      let out = line.replace(SENSITIVE_KEY_RE, (m, pre, q1, key, q2, val) => {
        const trimmed = val.trim();
        if (!trimmed || trimmed === '""' || trimmed === "''" || trimmed === "null" || trimmed === "~") {
          return m;
        }
        const trailing = val.slice(val.trimEnd().length);
        const quote = trimmed.startsWith('"') && trimmed.endsWith('"') ? '"'
          : trimmed.startsWith("'") && trimmed.endsWith("'") ? "'" : "";
        return `${pre}${q1}${key}${q2}: ${quote}****${quote}${trailing}`;
      });
      out = out.replace(BEARER_RE, "$1 ****");
      out = out.replace(URI_AUTH_RE, "$1****$3");
      out = out.replace(URI_BLOB_RE, "$1****");
      out = out.replace(URL_PARAM_RE, "$1****");
      out = out.replace(SUB_PATH_RE, "$1****");
      return out;
    })
    .join("\n");
}

/* 允许浏览的配置文件白名单（相对 CLASH_DIR） */
const CLASH_FILES = [
  { key: "clash-verge.yaml", label: "clash-verge.yaml · Verge 设置", path: "clash-verge.yaml" },
  { key: "config.yaml", label: "config.yaml · 内核运行配置", path: "config.yaml" },
  { key: "verge.yaml", label: "verge.yaml · Verge 偏好", path: "verge.yaml" },
  { key: "profiles.yaml", label: "profiles.yaml · 配置文件索引", path: "profiles.yaml" },
  { key: "dns_config.yaml", label: "dns_config.yaml · DNS 配置", path: "dns_config.yaml" },
  { key: "Merge.yaml", label: "Merge.yaml · 合并片段", path: path.join("profiles", "Merge.yaml") },
  { key: "Script.js", label: "Script.js · 脚本片段", path: path.join("profiles", "Script.js") },
];

/* 文件条目 = 固定白名单 + 当前生效的 profile（动态） */
function getFileEntries() {
  const list = CLASH_FILES.slice();
  const cur = currentProfile();
  if (cur && !list.some((f) => f.key === "profile-" + cur)) {
    list.push({
      key: "profile-" + cur,
      label: `profile · ${cur}（当前生效）`,
      path: path.join("profiles", cur + ".yaml"),
    });
  }
  return list;
}

const CLASH_ROOT = path.resolve(CLASH_DIR);
const SAFE_PROFILE_RE = /^[a-zA-Z0-9._-]+$/;

function resolveClashFile(key) {
  const item = getFileEntries().find((f) => f.key === key);
  if (!item) return null;
  const abs = path.resolve(CLASH_ROOT, item.path);
  const rel = path.relative(CLASH_ROOT, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return { ...item, abs };
}

function listClashFiles() {
  return getFileEntries().map((f) => {
    const abs = path.resolve(CLASH_ROOT, f.path);
    const rel = path.relative(CLASH_ROOT, abs);
    let size = 0;
    let mtime = 0;
    let exists = false;
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
      try {
        const st = fs.statSync(abs);
        if (st.isFile()) {
          size = st.size;
          mtime = st.mtimeMs;
          exists = true;
        }
      } catch { /* ignore */ }
    }
    return { key: f.key, label: f.label, size, mtime, exists };
  });
}

/* 当前生效的 profile（从 profiles.yaml 的 current 字段读，严控字符集防目录穿越） */
function currentProfile() {
  try {
    const txt = fs.readFileSync(path.join(CLASH_ROOT, "profiles.yaml"), "utf8");
    const m = txt.match(/^\s*current:\s*['"]?([^'"\s]+)/m);
    const cur = m ? m[1] : null;
    return cur && SAFE_PROFILE_RE.test(cur) ? cur : null;
  } catch {
    return null;
  }
}

/* ══════════════════════ 分流规则增删（写入运行配置 + 热重载） ══════════════════════
 * Clash Verge 把 profile 合并后落到 clash-verge.yaml，即内核当前运行的配置。
 * 这里直接改它的 rules 块，再让内核重载，改动立即生效；Verge 重新应用配置后会被覆盖。
 */

const RUNTIME_CFG = path.join(CLASH_ROOT, "clash-verge.yaml");

function validateRuleText(rule, action) {
  const s = String(rule || "").trim();
  if (!s || s.length > 300 || /[\r\n]/.test(s)) throw new Error("规则内容为空或过长");
  const parts = s.split(",").map((x) => x.trim());
  if (parts.length < 3) throw new Error("规则格式应为「类型,匹配内容,出口」");
  if (!/^[A-Za-z0-9-]+$/.test(parts[0])) throw new Error("规则类型不合法");
  if (!parts[1] || !parts[2]) throw new Error("匹配内容和出口不能为空");
  if (action === "add" && parts[0] === "MATCH") throw new Error("MATCH 是终结规则，不能新增");
  return parts.join(",");
}

/** 在 YAML 文本中增删 rules 块里的一条规则（保持原文格式，不整体重排） */
function modifyRulesYaml(text, action, rule) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^rules:\s*(?:#.*)?$/.test(l));
  if (start < 0) {
    const inline = lines.findIndex((l) => /^rules:\s*\[\s*\]\s*(?:#.*)?$/.test(l));
    if (inline < 0) throw new Error("配置中未找到 rules 块");
    if (action === "delete") throw new Error("规则不存在");
    lines[inline] = "rules:";
    lines.splice(inline + 1, 0, "- " + rule);
    return lines.join("\n");
  }
  const isItem = (l) => /^\s*-\s+/.test(l);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim() || isItem(l) || /^\s/.test(l) || l.trim().startsWith("#")) continue;
    end = i;
    break;
  }
  const valueOf = (l) => l.replace(/^\s*-\s+/, "").replace(/\s+#.*$/, "").trim().replace(/^['"]|['"]$/g, "");
  const items = [];
  for (let i = start + 1; i < end; i++) if (isItem(lines[i])) items.push({ i, v: valueOf(lines[i]) });

  if (action === "delete") {
    // 内核 /rules 返回的类型是 ProcessName / IPCIDR 这类写法，与配置里的
    // PROCESS-NAME / IP-CIDR 不同，比对时统一大小写并去掉连字符
    const key = (v) => {
      const p = v.split(",").map((x) => x.trim());
      return [p[0].toUpperCase().replace(/-/g, ""), p[1], p[2]].join(",");
    };
    const target = key(rule);
    const hit = items.find((it) => key(it.v) === target);
    if (!hit) throw new Error("规则不存在或已被修改");
    lines.splice(hit.i, 1);
    return lines.join("\n");
  }

  const indent = items.length ? (lines[items[0].i].match(/^(\s*)-/) || ["", ""])[1] : "";
  const safe = /[#'"]/.test(rule) ? "'" + rule.replace(/'/g, "''") + "'" : rule;
  const line = indent + "- " + safe;
  const matchItem = items.find((it) => /^MATCH\b/i.test(it.v));
  if (matchItem) lines.splice(matchItem.i, 0, line);
  else if (items.length) lines.splice(items[items.length - 1].i + 1, 0, line);
  else lines.splice(start + 1, 0, line);
  return lines.join("\n");
}

function readSubscription() {
  try {
    return JSON.parse(fs.readFileSync(SUB_FILE, "utf8"));
  } catch {
    return {};
  }
}

function writeSubscription(obj) {
  fs.writeFileSync(SUB_FILE, JSON.stringify(obj, null, 2), "utf8");
}

/* ══════════════════════════ 流量预算 ══════════════════════════
 * 用户自设的日 / 月流量配额（字节），落盘在 budget.json。
 * 只做「用了多少 / 配额的百分之几」的呈现与超限高亮，不阻断任何流量。
 */

const BUDGET_FILE = path.join(ROOT, "budget.json");
const BUDGET_MAX = 1024 ** 4; // 1 TB 上限，防止误填把进度条压成 0

function readBudget() {
  try {
    const j = JSON.parse(fs.readFileSync(BUDGET_FILE, "utf8"));
    const num = (v) => {
      const n = Math.floor(Number(v));
      return Number.isFinite(n) && n > 0 ? Math.min(n, BUDGET_MAX) : 0;
    };
    return { day: num(j.day), month: num(j.month), warn: num(j.warn) || 80 };
  } catch {
    return { day: 0, month: 0, warn: 80 };
  }
}

function writeBudget(obj) {
  const warn = Math.min(100, Math.max(1, Math.floor(Number(obj.warn) || 80)));
  const saved = {
    day: Math.min(BUDGET_MAX, Math.max(0, Math.floor(Number(obj.day) || 0))),
    month: Math.min(BUDGET_MAX, Math.max(0, Math.floor(Number(obj.month) || 0))),
    warn,
  };
  fs.writeFileSync(BUDGET_FILE, JSON.stringify(saved, null, 2), "utf8");
  return saved;
}

/** 当日 / 当月已用（取台账口径，与页面「今日流量」一致） */
function budgetUsage(today) {
  const month = today.slice(0, 7);
  const q = (where, args) => {
    try {
      const r = db.prepare(
        `SELECT COALESCE(SUM(up),0) AS up, COALESCE(SUM(down),0) AS down FROM traffic_daily WHERE ${where}`
      ).get(...args);
      return (Number(r.up) || 0) + (Number(r.down) || 0);
    } catch {
      return 0;
    }
  };
  return {
    dayUsed: q("day = ?", [today]),
    monthUsed: q("day LIKE ?", [month + "%"]),
    month,
  };
}

function buildBudgetStatus(today) {
  const b = readBudget();
  const u = budgetUsage(today || dayStr(Date.now()));
  const item = (limit, used) => {
    if (!limit) return { limit: 0, used, pct: 0, level: "none", remain: 0, over: 0 };
    const pct = used / limit;
    const level = pct >= 1 ? "over" : pct * 100 >= b.warn ? "warn" : "ok";
    return {
      limit,
      used,
      pct,
      level,
      remain: Math.max(0, limit - used),
      over: Math.max(0, used - limit),
    };
  };
  return { day: item(b.day, u.dayUsed), month: item(b.month, u.monthUsed), warn: b.warn, monthLabel: u.month };
}

function parseUserinfoHeader(header) {
  if (!header) return null;
  const out = {};
  for (const part of String(header).split(";")) {
    const [k, v] = part.split("=").map((s) => (s || "").trim());
    if (!k || !v) continue;
    const num = Number(v);
    if (!Number.isNaN(num)) out[k.toLowerCase()] = num;
  }
  if (out.total == null && out.upload == null && out.download == null) return null;
  const upload = out.upload || 0;
  const download = out.download || 0;
  const used = upload + download;
  const total = out.total != null ? out.total : null;
  const remain = total != null ? Math.max(0, total - used) : null;
  const expire = out.expire ? (out.expire > 1e12 ? out.expire : out.expire * 1000) : null;
  return { format: "userinfo", upload, download, used, total, remain, expire };
}

async function readLimitedText(res, maxBytes = 512 * 1024) {
  if (!res.body || typeof res.body.getReader !== "function") {
    const txt = await res.text();
    return { text: txt.slice(0, maxBytes), bytes: Buffer.byteLength(txt), truncated: txt.length > maxBytes };
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total <= maxBytes) {
        chunks.push(value);
      } else {
        const keep = maxBytes - (total - value.byteLength);
        if (keep > 0) chunks.push(value.subarray(0, keep));
        truncated = true;
        try { await reader.cancel(); } catch { /* ignore */ }
        break;
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
  return { text: Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8"), bytes: total, truncated };
}

/* 从订阅 URL 拉取 userinfo（优先解析标准 subscription-userinfo 响应头），带超时与体积上限 */
async function fetchSubscriptionInfo(url) {
  if (!url) return { error: "未配置订阅地址" };
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      return { error: "仅支持 http/https 订阅地址" };
    }
    const res = await fetch(u.toString(), {
      headers: { "User-Agent": "clash-verge/v1.19" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { error: "HTTP " + res.status };

    const headerInfo = parseUserinfoHeader(res.headers.get("subscription-userinfo"));
    if (headerInfo) {
      try { if (res.body) await res.body.cancel(); } catch { /* ignore */ }
      return headerInfo;
    }

    const { text, bytes, truncated } = await readLimitedText(res);
    try {
      const j = JSON.parse(text);
      return { format: "json", data: j };
    } catch {
      let decoded = text;
      const compact = text.trim();
      if (/^[A-Za-z0-9+/=\r\n]+$/.test(compact) && compact.length >= 16) {
        try { decoded = Buffer.from(compact, "base64").toString("utf8"); } catch { /* ignore */ }
      }
      const info = decoded.match(/(traffic|remaining|expire|userinfo)[^\n]{0,120}/i);
      return {
        format: "base64",
        bytes,
        truncated,
        hint: info ? redactYaml(info[0]) : "订阅未返回 subscription-userinfo 响应头，且正文未包含流量字段",
      };
    }
  } catch (e) {
    return { error: e.name === "TimeoutError" ? "请求订阅超时（8s）" : e.message };
  }
}

/* 本机流量消耗：今天 / 本月 / 近 30 天，直接来自台账数据库 */
function localUsage() {
  const today = dayStr(Date.now());
  const month = today.slice(0, 7);
  const row = (where, args) => {
    try {
      return db.prepare(
        `SELECT COALESCE(SUM(up),0) AS up, COALESCE(SUM(down),0) AS down,
                COALESCE(SUM(hits),0) AS hits, COUNT(DISTINCT day) AS days
         FROM traffic_daily WHERE ${where}`
      ).get(...args);
    } catch {
      return { up: 0, down: 0, hits: 0, days: 0 };
    }
  };
  const todayRow = row("day = ?", [today]);
  const monthRow = row("substr(day,1,7) = ?", [month]);
  const thirty = row("day >= date(?, '-30 day')", [today]);
  const sum = (r) => (Number(r.up) || 0) + (Number(r.down) || 0);
  return {
    today: { up: todayRow.up, down: todayRow.down, total: sum(todayRow), hits: todayRow.hits, label: today },
    month: { up: monthRow.up, down: monthRow.down, total: sum(monthRow), hits: monthRow.hits, label: month },
    last30: { up: thirty.up, down: thirty.down, total: sum(thirty), hits: thirty.hits, days: thirty.days },
  };
}

async function buildClashStatus() {
  const out = {
    online: state.online,
    version: state.version,
    lastError: state.lastError,
    pipe: pipeName,
    mode: "",
    tun: null,
    groups: state.groups,
    currentNode: state.node,
    rules: 0,
    connections: state.conns.length,
    proxyCount: 0,
    config: null,
  };
  const [cfgRes, proxyRes, ruleRes] = await Promise.allSettled([
    apiGet("/configs"),
    apiGet("/proxies"),
    apiGet("/rules"),
  ]);
  if (cfgRes.status === "fulfilled") {
    const c = cfgRes.value || {};
    out.mode = c.mode || "";
    out.tun = c.tun || null;
    out.config = {
      mixedPort: c["mixed-port"],
      socksPort: c["socks-port"],
      allowLan: c["allow-lan"],
      ipv6: c.ipv6,
      logLevel: c["log-level"],
      interfaceName: c["interface-name"] || "",
    };
  } else {
    out.configError = cfgRes.reason && cfgRes.reason.message ? cfgRes.reason.message : String(cfgRes.reason);
  }
  if (proxyRes.status === "fulfilled") {
    const p = proxyRes.value || {};
    out.proxyCount = Object.keys(p.proxies || {}).length;
    const detailedGroups = [];
    for (const [name, v] of Object.entries(p.proxies || {})) {
      if (!Array.isArray(v.all)) continue;
      detailedGroups.push({ name, now: v.now || "", type: v.type, count: v.all.length, all: v.all });
    }
    if (detailedGroups.length) out.groups = detailedGroups;
  }
  if (ruleRes.status === "fulfilled") {
    out.rules = ((ruleRes.value && ruleRes.value.rules) || []).length;
  }
  return out;
}

async function buildProxyDetail() {
  const p = await apiGet("/proxies");
  const proxies = p.proxies || {};
  const groups = [];
  const nodes = [];
  for (const [name, v] of Object.entries(proxies)) {
    const item = {
      name,
      type: v.type,
      alive: !!v.alive,
      now: v.now || null,
      all: v.all || null,
      provider: v["provider-name"] || "",
      history: (v.history || []).slice(-3),
    };
    if (Array.isArray(v.all)) groups.push(item);
    else nodes.push(item);
  }
  return { groups, nodes, nodeCount: nodes.length, groupCount: groups.length };
}

async function buildRuleDetail() {
  const r = await apiGet("/rules");
  const rules = (r.rules || []).map((x) => ({
    type: x.type,
    payload: x.payload,
    proxy: x.proxy,
    size: x.size,
    hit: (x.extra && x.extra.hitCount) || 0,
    miss: (x.extra && x.extra.missCount) || 0,
    disabled: !!(x.extra && x.extra.disabled),
  }));
  rules.sort((a, b) => b.hit - a.hit);
  return { rules, total: rules.length };
}

/* ══════════════════════════ 节点测速 / 切换 / 断开 ══════════════════════════ */

const DELAY_URL = "http://www.gstatic.com/generate_204";
const DELAY_CONCURRENCY = 8;

function delayQuery(timeout) {
  const t = Math.min(15000, Math.max(1000, Number(timeout) || 5000));
  return `?timeout=${t}&url=${encodeURIComponent(DELAY_URL)}`;
}

async function delayNode(name, timeout) {
  try {
    const r = await apiGet(`/proxies/${encodeURIComponent(name)}/delay${delayQuery(timeout)}`);
    const d = Number(r && r.delay);
    if (!Number.isFinite(d) || d <= 0) return { name, ok: false, delay: 0, error: "无有效延迟" };
    return { name, ok: true, delay: d };
  } catch (e) {
    return { name, ok: false, delay: 0, error: e && e.message ? e.message : String(e) };
  }
}

/** 整组测速：先取该组的成员，再按 DELAY_CONCURRENCY 并发逐个测 */
async function delayGroup(group, timeout) {
  const p = await apiGet("/proxies");
  const g = (p.proxies || {})[group];
  if (!g || !Array.isArray(g.all)) throw new Error(`代理组不存在：${group}`);
  const names = g.all.filter((n) => n !== "DIRECT" && n !== "REJECT");
  const results = new Array(names.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < names.length) {
      const i = cursor++;
      results[i] = await delayNode(names[i], timeout);
    }
  };
  await Promise.all(Array.from({ length: Math.min(DELAY_CONCURRENCY, names.length) }, worker));
  const alive = results.filter((r) => r && r.ok);
  return {
    group,
    total: names.length,
    alive: alive.length,
    failed: names.length - alive.length,
    fastest: alive.length ? alive.reduce((a, b) => (b.delay < a.delay ? b : a)) : null,
    results,
  };
}

async function selectProxy(group, name) {
  await apiWrite("PUT", `/proxies/${encodeURIComponent(group)}`, { name });
  lastNodeRefresh = 0;
  await refreshNodes();
  logEvent("node", `手动切换：${group} → ${name}`, { group, name });
  return { ok: true, group, name, node: state.node, groups: state.groups };
}

async function closeConn(id) {
  await apiWrite("DELETE", `/connections/${encodeURIComponent(id)}`);
  logEvent("system", `手动断开连接 ${id.slice(0, 12)}`, { id });
  return { ok: true, id };
}

async function closeAllConns() {
  await apiWrite("DELETE", "/connections");
  logEvent("system", `手动断开全部连接（${state.conns.length} 条）`);
  return { ok: true, all: true };
}

/* ══════════════════════════ HTTP ══════════════════════════ */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

const PUBLIC_ROOT = path.resolve(PUBLIC);

function readJsonBody(req, maxBytes = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let body = "";
    let size = 0;
    let aborted = false;
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      if (aborted) return;
      size += Buffer.byteLength(chunk);
      if (size > maxBytes) {
        aborted = true;
        const err = new Error("请求体过大");
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      body += chunk;
    });
    req.on("end", () => {
      if (aborted) return;
      try {
        resolve(JSON.parse(body || "{}"));
      } catch {
        const err = new Error("无效的 JSON 请求体");
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on("error", (err) => {
      if (!aborted) reject(err);
    });
  });
}

const server = http.createServer(async (req, res) => {
  try {
    let url;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      return json(res, 400, { error: "无效的请求地址" });
    }

    if (url.pathname === "/api/data") {
      try {
        return json(res, 200, buildSnapshot(url.searchParams.get("day"), {
          q: url.searchParams.get("q") || "",
          exit: url.searchParams.get("exit") || "",
          ruleType: url.searchParams.get("rule") || "",
        }));
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/inspect") {
      try {
        return json(res, 200, buildInspect({
          proc: url.searchParams.get("proc") || "",
          host: url.searchParams.get("host") || "",
          day: url.searchParams.get("day") || "",
        }));
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/stats") {
      try {
        return json(res, 200, buildStats({
          range: url.searchParams.get("range") || "7",
          day: url.searchParams.get("day") || "",
          q: url.searchParams.get("q") || "",
          exit: url.searchParams.get("exit") || "",
          ruleType: url.searchParams.get("rule") || "",
        }));
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/records") {
      try {
        return json(res, 200, {
          rows: buildRecords({
            day: url.searchParams.get("day"),
            q: url.searchParams.get("q"),
            exit: url.searchParams.get("exit"),
            ruleType: url.searchParams.get("rule"),
            limit: url.searchParams.get("limit"),
          }),
        });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    /* ── Clash Verge 状态 / 代理 / 规则 ── */
    if (url.pathname === "/api/clash/status") {
      try {
        return json(res, 200, await buildClashStatus());
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/clash/proxies") {
      try {
        return json(res, 200, await buildProxyDetail());
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/clash/rules" && req.method === "GET") {
      try {
        return json(res, 200, await buildRuleDetail());
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    /* ── 添加 / 删除分流规则：改运行配置后让内核热重载 ── */
    if (url.pathname === "/api/clash/rules" && req.method === "POST") {
      try {
        const obj = await readJsonBody(req);
        const action = String(obj.action || "");
        if (action !== "add" && action !== "delete") {
          return json(res, 400, { error: "action 只能是 add 或 delete" });
        }
        const rule = validateRuleText(obj.rule, action);
        const old = fs.readFileSync(RUNTIME_CFG, "utf8");
        const next = modifyRulesYaml(old, action, rule);
        if (next === old) return json(res, 400, { error: "规则没有变化" });
        try { fs.writeFileSync(RUNTIME_CFG + ".bak-traffic", old, "utf8"); } catch { /* 备份失败不阻断 */ }
        fs.writeFileSync(RUNTIME_CFG + ".tmp", next, "utf8");
        fs.renameSync(RUNTIME_CFG + ".tmp", RUNTIME_CFG);
        try {
          // 新版内核禁止从 SAFE_PATHS 之外按路径重载，改用 payload 直接下发整份配置
          await apiWrite("PUT", "/configs?force=true", { payload: next });
        } catch (e) {
          fs.writeFileSync(RUNTIME_CFG, old, "utf8");
          throw new Error("内核重载失败，已还原配置：" + e.message);
        }
        logEvent("system", action === "add" ? `添加分流规则：${rule}` : `删除分流规则：${rule}`);
        const after = await apiGet("/rules");
        return json(res, 200, { ok: true, action, rule, rules: (after.rules || []).length });
      } catch (e) {
        return json(res, e.statusCode || 500, { error: e.message });
      }
    }

    /* ── 节点测速（GET /api/clash/delay?name= 或 ?group=） ── */
    if (url.pathname === "/api/clash/delay") {
      const name = url.searchParams.get("name") || "";
      const group = url.searchParams.get("group") || "";
      const timeout = url.searchParams.get("timeout");
      try {
        if (group) return json(res, 200, await delayGroup(group, timeout));
        if (!name) return json(res, 400, { error: "缺少 name 或 group 参数" });
        const r = await delayNode(name, timeout);
        return json(res, r.ok ? 200 : 502, r);
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    /* ── 切换代理组节点 ── */
    if (url.pathname === "/api/clash/select" && req.method === "POST") {
      try {
        const obj = await readJsonBody(req);
        const group = String(obj.group || "").trim();
        const name = String(obj.name || "").trim();
        if (!group || !name) return json(res, 400, { error: "需要 group 与 name" });
        return json(res, 200, await selectProxy(group, name));
      } catch (e) {
        return json(res, e.statusCode || 500, { error: e.message });
      }
    }

    /* ── 断开连接（单条 id 或全部） ── */
    if (url.pathname === "/api/clash/close" && req.method === "POST") {
      try {
        const obj = await readJsonBody(req);
        const id = String(obj.id || "").trim();
        if (obj.all) return json(res, 200, await closeAllConns());
        if (!id) return json(res, 400, { error: "需要 id 或 all:true" });
        return json(res, 200, await closeConn(id));
      } catch (e) {
        return json(res, e.statusCode || 500, { error: e.message });
      }
    }

    /* ── 流量预算 ── */
    if (url.pathname === "/api/budget") {
      try {
        if (req.method === "POST") {
          const obj = await readJsonBody(req);
          const saved = writeBudget(obj || {});
          const dayLabel = saved.day ? fmtBytes(saved.day) : "未设";
          const monthLabel = saved.month ? fmtBytes(saved.month) : "未设";
          logEvent("system", `更新流量预算：日 ${dayLabel} / 月 ${monthLabel}`);
          return json(res, 200, { ok: true, budget: saved, status: buildBudgetStatus() });
        }
        return json(res, 200, { budget: readBudget(), status: buildBudgetStatus() });
      } catch (e) {
        return json(res, e.statusCode || 500, { error: e.message });
      }
    }

    /* ── 配置文件浏览 ── */
    if (url.pathname === "/api/clash/files") {
      try {
        return json(res, 200, { dir: CLASH_DIR, files: listClashFiles(), current: currentProfile() });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/clash/file") {
      const key = url.searchParams.get("key") || "";
      const f = resolveClashFile(key);
      if (!f) return json(res, 404, { error: "未知配置文件" });
      try {
        const raw = fs.readFileSync(f.abs, "utf8");
        return json(res, 200, {
          key: f.key,
          label: f.label,
          path: f.abs,
          content: redactYaml(raw),
          lines: raw.split(/\r?\n/).length,
          redacted: true,
        });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    /* ── 流量余额：本机用量 + 订阅信息 ── */
    if (url.pathname === "/api/clash/quota") {
      try {
        const sub = readSubscription();
        let remote = null;
        if (sub.url) remote = await fetchSubscriptionInfo(sub.url);
        return json(res, 200, {
          local: localUsage(),
          subscription: { url: sub.url || "", name: sub.name || "" },
          remote,
          updated: Date.now(),
        });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/clash/subscription" && req.method === "POST") {
      try {
        const obj = await readJsonBody(req);
        if (!obj.url || !/^https?:\/\//i.test(String(obj.url).trim())) {
          return json(res, 400, { error: "需要合法的 http(s) 订阅地址" });
        }
        const saved = { url: String(obj.url).trim(), name: String(obj.name || "").trim() };
        writeSubscription(saved);
        return json(res, 200, { ok: true, subscription: saved });
      } catch (e) {
        return json(res, e.statusCode || 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/reset" && req.method === "POST") {
      const day = url.searchParams.get("day");
      try {
        if (day) {
          db.prepare("DELETE FROM traffic_daily WHERE day = ?").run(day);
          db.prepare("DELETE FROM kernel_day WHERE day = ?").run(day);
        } else {
          db.exec("DELETE FROM traffic_daily; DELETE FROM timeline; DELETE FROM events; DELETE FROM conn_seen; DELETE FROM minute_agg; DELETE FROM kernel_day;");
          seen.clear();
          minuteAgg.clear();
          alertCooldown.clear();
          session.ledgerUp = 0;
          session.ledgerDown = 0;
          session.kernelUp = 0;
          session.kernelDown = 0;
          lastKernelUp = null;
          lastKernelDown = null;
          rateSamples.length = 0;
          rate.up = 0;
          rate.down = 0;
        }
        logEvent("system", day ? `清空 ${day} 的记录` : "清空全部记录");
        return json(res, 200, { ok: true });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    // 静态资源（防畸形编码崩溃与目录前缀绕过）
    let rel;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Bad Request");
    }
    if (rel === "/") rel = "/index.html";
    const file = path.resolve(PUBLIC_ROOT, rel.replace(/^[/\\]+/, ""));
    const relCheck = path.relative(PUBLIC_ROOT, file);
    if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("forbidden");
    }
    fs.readFile(file, (err, buf) => {
      if (err) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        return res.end("404");
      }
      res.writeHead(200, {
        "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
        "Cache-Control": "no-cache",
      });
      res.end(buf);
    });
  } catch (e) {
    if (!res.headersSent) {
      json(res, 500, { error: e && e.message ? e.message : "服务器内部错误" });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

/* ══════════════════════════ 启动 ══════════════════════════ */

(async function main() {
  pipeName = discoverPipe();
  if (pipeName) {
    try {
      const v = await apiGet("/version");
      state.version = v.version || "";
    } catch { /* ignore */ }
  }
  logEvent("system", `流量转发台启动（内核 ${state.version || "未知"}）`);
  await refreshNodes();
  // 先恢复上次的连接基线，再开始轮询；否则重启后会把长连接的历史字节重记一遍
  const restored = loadSeen();
  if (restored) console.log(`已恢复 ${restored} 条连接基线`);
  await poll();
  setInterval(poll, POLL_MS);

  server.listen(PORT, "127.0.0.1", () => {
    console.log(`流量转发台 → http://127.0.0.1:${PORT}`);
    console.log(`内核管道: ${pipeName || "未找到"}`);
    console.log(`内核版本: ${state.version || "未知"}`);
  });
})();
