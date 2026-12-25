"use strict";

/**
 * 流量转发台 — Clash Verge Rev (Mihomo) 流量记录与转发链路台账
 * 数据源：Mihomo 内核 RESTful API（Windows 命名管道，无需开放 external-controller）
 */

const fs = require("fs");
const path = require("path");
const http = require("http");
const net = require("net");
const tls = require("tls");
const os = require("os");
const crypto = require("crypto");
const zlib = require("zlib");
const { spawn, execFile, execFileSync } = require("child_process");
const { DatabaseSync } = require("node:sqlite");

const PORT = Number(process.env.PORT || 7900);
const IS_SERVER = process.env.TRAFFIC_MODE === "server";
const HOST = process.env.HOST || (IS_SERVER ? "0.0.0.0" : "127.0.0.1");
// 轮询间隔：越短越不容易漏掉秒级短连接（可用环境变量 POLL_MS 调整）
const POLL_MS = Number(process.env.POLL_MS || 250);
const NODE_REFRESH_MS = 15000;
const ROOT = __dirname;
const DATA_DIR = process.env.TRAFFIC_DATA ? path.resolve(process.env.TRAFFIC_DATA) : ROOT;
fs.mkdirSync(DATA_DIR, { recursive: true });
const PUBLIC = path.join(ROOT, "public");
const DB_FILE = path.join(DATA_DIR, IS_SERVER ? "traffic-server.sqlite" : "traffic.db");
const RESOLVED_DB_FILE = process.env.TL_DB_FILE ? path.resolve(process.env.TL_DB_FILE) : DB_FILE;

const PASSWORD = process.env.TRAFFIC_PASSWORD || "";
const INGEST_TOKEN = process.env.TRAFFIC_INGEST_TOKEN || "";
const shaBuf = (s) => crypto.createHash("sha256").update(String(s)).digest();
const shaHex = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const pwDigest = shaHex(PASSWORD);
const boardKey = process.env.CREDENTIALS_DIRECTORY && fs.existsSync(path.join(process.env.CREDENTIALS_DIRECTORY, "traffic-board"))
  ? fs.readFileSync(path.join(process.env.CREDENTIALS_DIRECTORY, "traffic-board"), "utf8").trim()
  : "";
function fromHanami(req) {
  const key = req.headers["x-hanami-service"];
  return boardKey.length >= 32
    && ["127.0.0.1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)
    && typeof key === "string"
    && crypto.timingSafeEqual(shaBuf(key), shaBuf(boardKey));
}

/* Clash Verge 配置目录与订阅设置 */
const APPDATA = process.env.APPDATA || path.join(process.env.USERPROFILE || "", "AppData", "Roaming");
const CLASH_DIR = path.join(APPDATA, "io.github.clash-verge-rev.clash-verge-rev");
const SUB_FILE = path.join(DATA_DIR, "subscription.json"); // { url, name } — 用户手动填的订阅地址
const CHECKIN_FILE = path.join(DATA_DIR, "checkin.json"); // iKuuu 每日签到配置与状态

/* ══════════════════════════ 数据库 ══════════════════════════ */

const db = new DatabaseSync(RESOLVED_DB_FILE);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA temp_store = MEMORY;
  PRAGMA cache_size = -16000;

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
  CREATE INDEX IF NOT EXISTS idx_td_proc_host ON traffic_daily(proc, host);
  CREATE INDEX IF NOT EXISTS idx_td_rule ON traffic_daily(rule);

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

  -- 每条连接的元数据明细（目标 IP:端口、协议、规则、链路、收发字节）。
  -- 台账只聚合到 (进程, 域名)，排查时经常需要看具体连到了哪里；
  -- 这里保留最近 7 天，供排查抽屉的「历史连接明细」使用（不含报文正文）。
  CREATE TABLE IF NOT EXISTS conn_log (
    id          TEXT PRIMARY KEY,
    day         TEXT NOT NULL,
    proc        TEXT,
    proc_path   TEXT,
    host        TEXT,
    dest_ip     TEXT,
    dest_port   TEXT,
    network     TEXT,
    type        TEXT,
    proxy       TEXT,
    chains      TEXT,
    rule        TEXT,
    rule_payload TEXT,
    start       INTEGER,
    first_seen  INTEGER,
    last_seen   INTEGER,
    up          INTEGER NOT NULL DEFAULT 0,
    down        INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_cl_day ON conn_log(day);
  CREATE INDEX IF NOT EXISTS idx_cl_proc_host ON conn_log(proc, host);

  -- mitmproxy 解密后的 HTTP 流（请求/响应摘要与正文预览），仅本机保存
  CREATE TABLE IF NOT EXISTS capture_flow (
    id           TEXT PRIMARY KEY,
    ts           INTEGER NOT NULL,
    method       TEXT,
    scheme       TEXT,
    host         TEXT,
    port         TEXT,
    path         TEXT,
    url          TEXT,
    status       INTEGER,
    content_type TEXT,
    req_size     INTEGER,
    resp_size    INTEGER,
    duration     REAL,
    client       TEXT,
    req_headers  TEXT,
    resp_headers TEXT,
    req_body     TEXT,
    resp_body    TEXT,
    body_encoding TEXT,
    body_truncated INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_cf_ts ON capture_flow(ts);
  CREATE INDEX IF NOT EXISTS idx_cf_host ON capture_flow(host);

  CREATE TABLE IF NOT EXISTS sessions (
    token   TEXT PRIMARY KEY,
    expires INTEGER NOT NULL,
    pw      TEXT NOT NULL
  );
`);

// 旧库补列：进程归因与完整正文标记
{
  const cols = db.prepare("PRAGMA table_info(capture_flow)").all().map((c) => c.name);
  for (const [col, ddl] of [
    ["proc", "TEXT"],
    ["proc_path", "TEXT"],
    ["req_body_full", "INTEGER NOT NULL DEFAULT 0"],
    ["resp_body_full", "INTEGER NOT NULL DEFAULT 0"],
    ["starred", "INTEGER NOT NULL DEFAULT 0"],
    ["ws_kind", "TEXT"],
    ["ws_direction", "TEXT"],
    ["ws_opcode", "INTEGER NOT NULL DEFAULT 0"],
  ]) {
    if (!cols.includes(col)) db.exec(`ALTER TABLE capture_flow ADD COLUMN ${col} ${ddl}`);
  }
}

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

const stUpsertConnLog = db.prepare(`
  INSERT INTO conn_log (id, day, proc, proc_path, host, dest_ip, dest_port, network, type,
                        proxy, chains, rule, rule_payload, start, first_seen, last_seen, up, down)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(id) DO UPDATE SET
    last_seen = excluded.last_seen,
    up = excluded.up,
    down = excluded.down,
    proxy = excluded.proxy,
    chains = excluded.chains,
    rule = excluded.rule,
    rule_payload = excluded.rule_payload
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

const stSelectMinuteHist = db.prepare(
  `SELECT up, down FROM minute_agg
   WHERE minute >= ? AND minute < ? AND k = ? ORDER BY minute DESC`
);

function checkAnomaly(key, proc, host, down, up, now) {
  if (down + up < ALERT_MIN_BYTES) return;

  const hist = stSelectMinuteHist.all(now - ALERT_WINDOW_MIN, now, key);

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
    procPath: m.processPath || "",
    host,
    proxy,
    chains: Array.isArray(c.chains) ? c.chains.slice() : [],
    rule: c.rule || "Match",
    rulePayload: c.rulePayload || "",
    network: m.network || "tcp",
    type: m.type || "",
    sourceIP: m.sourceIP || "",
    destIP: m.destinationIP || m.remoteDestination || "",
    destPort: m.destinationPort || "",
    sniffHost: m.sniffHost || "",
    inbound: m.inboundName || "",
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
        reapplyCustomRules().catch(() => {});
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
          const startedAt = c.start ? (Date.parse(c.start) || now) : now;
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
          // 保留连接级明细（仅记录真正传输过数据的连接），供排查抽屉回看具体目标
          if (c.up || c.down) {
            stUpsertConnLog.run(
              c.id, day, c.proc, c.procPath, c.host, c.destIP, String(c.destPort || ""),
              c.network, c.type, c.proxy, JSON.stringify(c.chains || []),
              c.rule, c.rulePayload, c.start ? (Date.parse(c.start) || now) : now,
              now, now, c.up, c.down
            );
          }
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

    // 每天清一次过期数据，避免表无限增长（另有独立定时器兜底）
    if (now - lastAggPrune > 86400000) {
      lastAggPrune = now;
      pruneRetention(now);
    }

    if (now - lastNodeRefresh > NODE_REFRESH_MS) refreshNodes();
  } catch (e) {
    state.online = false;
    state.lastError = e.message;
  } finally {
    polling = false;
  }
}

/**
 * 过期数据清理。抽成独立函数，既跟随 poll 每天触发一次，
 * 也由启动时的定时器兜底——即使长期离线/轮询异常，保留策略仍会生效。
 */
function pruneRetention(now = Date.now()) {
  // 分钟聚合保留 2 天
  try { db.prepare("DELETE FROM minute_agg WHERE minute < ?").run(Math.floor(now / 60000) - 2880); } catch { /* ignore */ }
  // 连接明细保留 7 天
  try { db.prepare("DELETE FROM conn_log WHERE last_seen < ?").run(now - 7 * 86400000); } catch { /* ignore */ }
  // 事件流保留 30 天，且最多 2000 条
  try {
    db.prepare("DELETE FROM events WHERE ts < ?").run(now - 30 * 86400000);
    db.prepare("DELETE FROM events WHERE rowid NOT IN (SELECT rowid FROM events ORDER BY ts DESC LIMIT 2000)").run();
  } catch { /* ignore */ }
  // 抓包结果保留 2 天，且最多 3000 条
  try {
    const cutoffTs = now - 2 * 86400000;
    const expiredIds = db.prepare(
      `SELECT id FROM capture_flow
       WHERE ts < ? OR id NOT IN (SELECT id FROM capture_flow ORDER BY ts DESC LIMIT 3000)`
    ).all(cutoffTs);
    if (expiredIds.length) {
      for (const r of expiredIds) {
        for (const kind of ["req", "resp"]) {
          try { fs.unlinkSync(captureBodyFile(r.id, kind)); } catch { /* ignore */ }
        }
      }
      db.prepare("DELETE FROM capture_flow WHERE ts < ?").run(cutoffTs);
      db.prepare("DELETE FROM capture_flow WHERE id NOT IN (SELECT id FROM capture_flow ORDER BY ts DESC LIMIT 3000)").run();
    }
    // 同步清理超过 2 天的完整正文文件
    if (fs.existsSync(CAPTURE_BODIES)) {
      for (const name of fs.readdirSync(CAPTURE_BODIES)) {
        const file = path.join(CAPTURE_BODIES, name);
        try { if (now - fs.statSync(file).mtimeMs > 2 * 86400000) fs.unlinkSync(file); } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }
  // 顺带清掉过期的告警冷却键
  for (const [k, t] of alertCooldown) {
    if (now - t > ALERT_COOLDOWN_MS * 6) alertCooldown.delete(k);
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

  // 供筛选下拉使用：日期列表保留全部日期，但每日字节数跟随当前搜索/出口/规则筛选，
// 与选中该日期后统计页显示的总量保持一致，避免「下拉写 4 GB、统计只有 200 MB」。
  const labelScope = buildTrafficWhere({ day: "all", q: opts.q, exit: opts.exit, ruleType: opts.ruleType }, true);
  const labelWhere = labelScope.whereSql ? labelScope.whereSql.replace(/^WHERE /, "") : "1=1";
  const days = db
    .prepare(`SELECT d.day, COALESCE(SUM(t.up),0) AS up, COALESCE(SUM(t.down),0) AS down
              FROM (SELECT DISTINCT day FROM traffic_daily) d
              LEFT JOIN traffic_daily t ON t.day = d.day AND (${labelWhere})
              GROUP BY d.day ORDER BY d.day DESC LIMIT 60`)
    .all(...labelScope.args);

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

  const now = Date.now();
  const stale = IS_SERVER && (!state.lastPoll || now - state.lastPoll > 240 * 1000);
  const effectiveOnline = stale ? false : state.online;
  const effectiveError = stale
    ? (state.lastPoll ? "本地客户端离线（超过 4 分钟未同步）" : "等待本地客户端同步")
    : state.lastError;
  const effectiveConns = stale ? [] : state.conns;

  return {
    now,
    today,
    mode: IS_SERVER ? "server" : "client",
    hasServerSync: !IS_SERVER && Boolean(readHanamiCfg().serverUrl),
    status: {
      online: effectiveOnline,
      stale,
      version: state.version,
      lastPoll: state.lastPoll,
      error: effectiveError,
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
      active: effectiveConns.length,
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
      upRate: stale ? 0 : rate.up,
      downRate: stale ? 0 : rate.down,
      budget: readBudget(),
      budgetStatus: buildBudgetDetail(today),
    },
    filtered,
    active: effectiveConns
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

/**
 * 某个 (进程, 域名) 组合的连接明细。
 * live：内核 /connections 的实时快照，能看目标 IP:端口、协议、规则、链路与收发字节；
 * history：从 conn_log 读最近 7 天的连接元数据（连接关闭后仍可回看）。
 * 注意：只有连接元数据，TLS 负载端到端加密，拿不到报文正文。
 */
function buildConns({ proc, host, day, limit }) {
  const cap = Math.min(Number(limit) || 100, 300);
  const match = (c) => (!proc || c.proc === proc) && (!host || c.host === host);

  const live = (state.conns || [])
    .filter(match)
    .sort((a, b) => ((b.up + b.down) - (a.up + a.down)))
    .slice(0, cap);

  const w = [];
  const a = [];
  if (proc) { w.push("proc = ?"); a.push(proc); }
  if (host) { w.push("host = ?"); a.push(host); }
  if (day && day !== "all") { w.push("day = ?"); a.push(day); }
  const history = db.prepare(
    `SELECT id, day, proc, proc_path AS procPath, host, dest_ip AS destIP, dest_port AS destPort,
            network, type, proxy, chains, rule, rule_payload AS rulePayload,
            start, first_seen AS firstSeen, last_seen AS lastSeen, up, down
     FROM conn_log ${w.length ? "WHERE " + w.join(" AND ") : ""}
     ORDER BY last_seen DESC LIMIT ?`
  ).all(...a, cap).map((r) => {
    let chains = [];
    try { chains = JSON.parse(r.chains || "[]"); } catch { /* ignore */ }
    return { ...r, chains };
  });

  return { live, history, liveTotal: live.length, historyTotal: history.length };
}

/* ══════════════════════════ 内容抓包（mitmproxy） ══════════════════════════
 * 目标：把「具体在传什么」从连接元数据推进到 HTTP 请求/响应正文。
 * 做法：本机起一个 mitmproxy（127.0.0.1:8899）做 MITM，addon 脚本把解密后的
 *       请求/响应摘要与正文预览 POST 回本服务；抓包时可选地把系统代理指到这里。
 * 限制：只有走系统代理的流量会被捕获；HTTPS 需信任 mitmproxy 根证书；
 *       做了证书固定（pinning）的应用无法解密。
 */

const CAPTURE_DIR = path.join(ROOT, "capture");
const CAPTURE_CONF = path.join(CAPTURE_DIR, "confdir");
const CAPTURE_ADDON = path.join(CAPTURE_DIR, "mitm_addon.py");
const CAPTURE_VENV = path.join(CAPTURE_DIR, "venv");
const CAPTURE_VENV_PY = path.join(CAPTURE_VENV, "Scripts", "python.exe");
const CAPTURE_VENV_MITM = path.join(CAPTURE_VENV, "Scripts", "mitmdump.exe");
const CAPTURE_SITE_PACKAGES = path.join(CAPTURE_VENV, "Lib", "site-packages");
const CAPTURE_PORT = Number(process.env.CAPTURE_PORT || 8899);
const CAPTURE_TOKEN = crypto.randomBytes(12).toString("hex");
const CAPTURE_CERT = path.join(CAPTURE_CONF, "mitmproxy-ca-cert.cer");
const CAPTURE_BODIES = path.join(CAPTURE_DIR, "bodies");
const PROXY_REG = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
const PROXY_BACKUP_FILE = path.join(CAPTURE_DIR, "proxy-backup.json");
const CERT_MARK_FILE = path.join(CAPTURE_DIR, "cert-installed.json");

const CAPTURE_STATE_FILE = path.join(DATA_DIR, "capture-state.json");
function readCapturePaused() {
  try { return Boolean(JSON.parse(fs.readFileSync(CAPTURE_STATE_FILE, "utf8")).paused); } catch { return false; }
}
function writeCapturePaused(paused) {
  try { fs.writeFileSync(CAPTURE_STATE_FILE, JSON.stringify({ paused: Boolean(paused) }), "utf8"); } catch { /* ignore */ }
}

const capture = {
  child: null,
  running: false,
  paused: readCapturePaused(),
  startedAt: 0,
  python: "",
  mitmdump: "",
  version: "",
  install: { running: false, done: false, error: "", log: "" },
  proxy: { enabled: false, prev: null },
  log: [],
  checkAt: 0,
};

function captureLog(line) {
  const text = String(line || "").trim();
  if (!text) return;
  for (const l of text.split(/\r?\n/)) {
    if (!l.trim()) continue;
    capture.log.push(`${new Date().toLocaleTimeString("zh-CN", { hour12: false })} ${l}`);
  }
  if (capture.log.length > 200) capture.log.splice(0, capture.log.length - 200);
}

function execP(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, {
      windowsHide: true,
      timeout: opts.timeout || 15000,
      maxBuffer: 8 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = String(stdout || "");
        err.stderr = String(stderr || "");
        return reject(err);
      }
      resolve(String(stdout || "").trim());
    });
  });
}

let pyCache = null;
async function resolvePython() {
  if (pyCache) return pyCache;
  const candidates = [];
  if (process.env.TL_PYTHON) candidates.push(process.env.TL_PYTHON);
  candidates.push("py", "python");
  for (const cmd of candidates) {
    const pre = cmd === "py" ? ["-3"] : [];
    try {
      const out = await execP(cmd, [...pre, "-c", "import sys;print(sys.executable)"], { timeout: 8000 });
      if (out && fs.existsSync(out)) {
        pyCache = { exe: out, pre };
        return pyCache;
      }
    } catch { /* 试下一个 */ }
  }
  pyCache = { exe: "", pre: [] };
  return pyCache;
}

let mitmCache = { at: 0, path: "" };
async function resolveMitmdump(force = false) {
  if (!force && Date.now() - mitmCache.at < 60000) return mitmCache.path;
  let found = "";
  let version = "";
  // 优先使用抓包专用的 venv（不与系统 Python 里的依赖互相污染）
  if (fs.existsSync(CAPTURE_VENV_MITM)) {
    found = CAPTURE_VENV_MITM;
    try {
      version = await execP(CAPTURE_VENV_PY,
        ["-c", "import importlib.metadata as m;print(m.version('mitmproxy'))"], { timeout: 15000 });
    } catch { /* ignore */ }
  } else {
    const py = await resolvePython();
    if (py.exe) {
      try {
        version = await execP(py.exe,
          ["-c", "import importlib.metadata as m;print(m.version('mitmproxy'))"], { timeout: 15000 });
        if (version) {
          const scripts = await execP(py.exe, ["-c", "import sysconfig;print(sysconfig.get_path('scripts'))"]);
          const exe = path.join(scripts, process.platform === "win32" ? "mitmdump.exe" : "mitmdump");
          if (fs.existsSync(exe)) found = exe;
        }
      } catch { /* 未安装 */ }
    }
  }
  capture.version = version;
  mitmCache = { at: Date.now(), path: found };
  if (found) capture.mitmdump = found;
  return found;
}

async function installMitmproxy() {
  if (capture.install.running) return { ok: false, error: "已经在安装中" };
  const py = await resolvePython();
  if (!py.exe) {
    capture.install = { running: false, done: false, error: "未找到 Python，请先安装 Python 3.10+", log: "" };
    return { ok: false, error: capture.install.error };
  }
  capture.install = { running: true, done: false, error: "", log: "准备独立环境 capture/venv…\n" };
  fs.mkdirSync(CAPTURE_DIR, { recursive: true });

  const runStep = (cmd, args) => new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    child.stdout.on("data", (d) => { capture.install.log = (capture.install.log + d.toString()).slice(-8000); });
    child.stderr.on("data", (d) => { capture.install.log = (capture.install.log + d.toString()).slice(-8000); });
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`退出码 ${code}`))));
  });

  (async () => {
    try {
      if (!fs.existsSync(CAPTURE_VENV_PY)) {
        capture.install.log += "创建 venv…\n";
        await runStep(py.exe, ["-m", "venv", CAPTURE_VENV]);
      }
      capture.install.log += "安装 mitmproxy（首次约需几分钟）…\n";
      await runStep(CAPTURE_VENV_PY, ["-m", "pip", "install", "--disable-pip-version-check",
        "-i", "https://pypi.tuna.tsinghua.edu.cn/simple", "mitmproxy"]);
      const bin = await resolveMitmdump(true);
      capture.install.done = Boolean(bin);
      if (!bin) capture.install.error = "安装完成但未找到 mitmdump";
      capture.install.log += `\n安装结束：${capture.install.error || "成功"}`;
    } catch (e) {
      capture.install.error = e.message;
      capture.install.log += `\n安装失败：${e.message}`;
    } finally {
      capture.install.running = false;
    }
  })();
  return { ok: true };
}

/* ── Windows 系统代理开关（保存并恢复原值） ── */

async function regQuery(name) {
  try {
    const out = await execP("reg", ["query", PROXY_REG, "/v", name]);
    const m = out.match(/REG_\w+\s+(.+?)\s*$/m);
    return m ? m[1] : "";
  } catch {
    return "";
  }
}

async function regSet(name, type, value) {
  await execP("reg", ["add", PROXY_REG, "/v", name, "/t", type, "/d", String(value), "/f"]);
}

async function regDel(name) {
  try {
    await execP("reg", ["delete", PROXY_REG, "/v", name, "/f"]);
  } catch { /* 值本来就不存在 */ }
}

async function notifyProxyChanged() {
  const script = [
    "Add-Type -Namespace Wi -Name N -MemberDefinition '[DllImport(\"wininet.dll\", SetLastError=true)] public static extern bool InternetSetOption(IntPtr h, int o, IntPtr b, int l);';",
    "[Wi.N]::InternetSetOption([IntPtr]::Zero,39,[IntPtr]::Zero,0) | Out-Null;",
    "[Wi.N]::InternetSetOption([IntPtr]::Zero,37,[IntPtr]::Zero,0) | Out-Null;",
  ].join(" ");
  try {
    await execP("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 10000 });
  } catch { /* 通知失败不影响代理设置本身 */ }
}

async function enableSystemProxy() {
  if (capture.proxy.enabled) return;
  fs.mkdirSync(CAPTURE_DIR, { recursive: true });
  const prev = {
    ProxyEnable: await regQuery("ProxyEnable"),
    ProxyServer: await regQuery("ProxyServer"),
    ProxyOverride: await regQuery("ProxyOverride"),
  };
  capture.proxy.prev = prev;
  try { fs.writeFileSync(PROXY_BACKUP_FILE, JSON.stringify(prev)); } catch { /* ignore */ }
  await regSet("ProxyEnable", "REG_DWORD", 1);
  await regSet("ProxyServer", "REG_SZ", `127.0.0.1:${CAPTURE_PORT}`);
  await regSet("ProxyOverride", "REG_SZ", "<local>");
  await notifyProxyChanged();
  capture.proxy.enabled = true;
}

async function disableSystemProxy() {
  let prev = capture.proxy.prev;
  if (!prev) {
    try { prev = JSON.parse(fs.readFileSync(PROXY_BACKUP_FILE, "utf8")); } catch { prev = null; }
  }
  if (!prev) {
    capture.proxy = { enabled: false, prev: null };
    return;
  }
  if (prev.ProxyEnable !== "") await regSet("ProxyEnable", "REG_DWORD", prev.ProxyEnable);
  else await regDel("ProxyEnable");
  if (prev.ProxyServer !== "") await regSet("ProxyServer", "REG_SZ", prev.ProxyServer);
  else await regDel("ProxyServer");
  if (prev.ProxyOverride !== "") await regSet("ProxyOverride", "REG_SZ", prev.ProxyOverride);
  else await regDel("ProxyOverride");
  await notifyProxyChanged();
  capture.proxy = { enabled: false, prev: null };
  try { fs.unlinkSync(PROXY_BACKUP_FILE); } catch { /* ignore */ }
}

/**
 * 同步版代理恢复，供「无法 await 的退出路径」使用：
 * 进程收到 SIGINT/SIGTERM、或 mitmdump 崩溃时，必须立刻把 HKCU 代理写回原值，
 * 否则浏览器会一直指向已经关闭的 127.0.0.1:8899，表现为整机断网。
 */
function restoreSystemProxySync() {
  let prev = capture.proxy.prev;
  if (!prev) {
    try { prev = JSON.parse(fs.readFileSync(PROXY_BACKUP_FILE, "utf8")); } catch { prev = null; }
  }
  if (!prev) return false;
  const run = (args) => {
    try {
      execFileSync("reg", args, { windowsHide: true, stdio: "ignore", timeout: 8000 });
    } catch { /* 值本来就不存在等情况忽略 */ }
  };
  if (prev.ProxyEnable !== "") {
    run(["add", PROXY_REG, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", String(prev.ProxyEnable), "/f"]);
  } else {
    run(["delete", PROXY_REG, "/v", "ProxyEnable", "/f"]);
  }
  if (prev.ProxyServer !== "") {
    run(["add", PROXY_REG, "/v", "ProxyServer", "/t", "REG_SZ", "/d", String(prev.ProxyServer), "/f"]);
  } else {
    run(["delete", PROXY_REG, "/v", "ProxyServer", "/f"]);
  }
  if (prev.ProxyOverride !== "") {
    run(["add", PROXY_REG, "/v", "ProxyOverride", "/t", "REG_SZ", "/d", String(prev.ProxyOverride), "/f"]);
  } else {
    run(["delete", PROXY_REG, "/v", "ProxyOverride", "/f"]);
  }
  try {
    const script = [
      "Add-Type -Namespace Wi -Name N -MemberDefinition '[DllImport(\"wininet.dll\", SetLastError=true)] public static extern bool InternetSetOption(IntPtr h, int o, IntPtr b, int l);';",
      "[Wi.N]::InternetSetOption([IntPtr]::Zero,39,[IntPtr]::Zero,0) | Out-Null;",
      "[Wi.N]::InternetSetOption([IntPtr]::Zero,37,[IntPtr]::Zero,0) | Out-Null;",
    ].join(" ");
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, stdio: "ignore", timeout: 8000 });
  } catch { /* 通知失败不影响代理设置本身 */ }
  capture.proxy = { enabled: false, prev: null };
  try { fs.unlinkSync(PROXY_BACKUP_FILE); } catch { /* ignore */ }
  return true;
}

/** 退出前尽力停掉抓包子进程，避免它继续监听端口、继续把流量引到死代理 */
function killCaptureChildSync() {
  const child = capture.child;
  if (!child || !child.pid) return;
  try {
    execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"],
      { windowsHide: true, stdio: "ignore", timeout: 8000 });
  } catch { /* 进程可能已退出 */ }
  capture.child = null;
  capture.running = false;
}

let exitHooksInstalled = false;
/** 注册 Ctrl+C / 关闭窗口 / 正常退出时的清理，保证系统代理不会留在抓包端口上 */
function installExitHooks() {
  if (exitHooksInstalled) return;
  exitHooksInstalled = true;
  const cleanup = () => {
    try { killCaptureChildSync(); } catch { /* ignore */ }
    try { if (capture.proxy.enabled) restoreSystemProxySync(); } catch { /* ignore */ }
  };
  process.on("exit", cleanup);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) {
    process.on(sig, () => {
      cleanup();
      try { if (db && typeof db.close === "function") db.close(); } catch { /* ignore */ }
      process.exit(0);
    });
  }
}

/** 从运行配置里挑一个会走代理的 select 组，优先「选择节点」 */
function pickProxiedGroup(yaml) {
  const m = yaml.match(/proxy-groups:\s*([\s\S]*?)\nrules:/);
  if (!m) return "";
  const names = [...m[1].matchAll(/- name:\s*([^\n]+)\n\s+type:\s*select/gi)]
    .map((x) => x[1].trim().replace(/^['"]|['"]$/g, ""));
  return names.find((n) => n.includes("选择节点")) || names.find((n) => n !== "DIRECT") || "";
}

/**
 * 确保 mitmproxy 有分流规则。
 * 该用户的规则以 PROCESS-NAME 为主、末尾 MATCH,DIRECT；mitmproxy 默认由
 * mitmdump.exe 拉起 python.exe 子进程做网络 IO，进程名不唯一也不好匹配。
 * 这里用改名后的 tl_capture.exe 启动，并按进程名精确分流。
 */
async function ensureCaptureProxyRule() {
  try {
    const old = fs.readFileSync(RUNTIME_CFG, "utf8");
    const desired = `PROCESS-NAME,tl_capture.exe,`;
    const group = pickProxiedGroup(old);
    if (!group) {
      captureLog("未找到可用的代理组，抓包出站可能被直连");
      return false;
    }
    let next = old;
    // 清理早期无效规则（mitmdump.exe / venv python 路径）
    const legacyName = `PROCESS-NAME,mitmdump.exe,${group}`;
    const legacyPath = `PROCESS-PATH,${CAPTURE_VENV_PY},${group}`;
    if (next.includes(legacyName)) next = modifyRulesYaml(next, "delete", legacyName);
    if (next.includes(legacyPath)) next = modifyRulesYaml(next, "delete", legacyPath);
    if (!next.includes(`${desired}${group}`)) {
      next = modifyRulesYaml(next, "add", `${desired}${group}`);
    }
    if (next === old) return false;
    try { fs.writeFileSync(RUNTIME_CFG + ".bak-traffic", old, "utf8"); } catch { /* ignore */ }
    fs.writeFileSync(RUNTIME_CFG + ".tmp", next, "utf8");
    fs.renameSync(RUNTIME_CFG + ".tmp", RUNTIME_CFG);
    try {
      await apiWrite("PUT", "/configs?force=true", { payload: next });
      logEvent("system", `抓包自动添加出口规则：${desired}${group}`);
      captureLog(`已添加抓包出口规则：${desired}${group}`);
      return true;
    } catch (e) {
      fs.writeFileSync(RUNTIME_CFG, old, "utf8");
      captureLog(`添加抓包出口规则失败，已还原：${e.message}`);
      return false;
    }
  } catch (e) {
    captureLog(`检查抓包出口规则失败：${e.message}`);
    return false;
  }
}

/**
 * 生成 mitmproxy 的启动器：复制基础解释器为 tl_capture.exe。
 * venv 里的 python.exe 是重定向器，会拉起另一个 python.exe 子进程做网络 IO，
 * 导致 Clash 的 PROCESS-NAME 分流无法命中；直接改名的解释器进程内运行，进程名稳定。
 */
async function resolveCaptureLauncher() {
  const basePrefix = await execP(CAPTURE_VENV_PY, ["-c", "import sys;print(sys.base_prefix)"]);
  const src = path.join(basePrefix, "python.exe");
  const dst = path.join(basePrefix, "tl_capture.exe");
  if (!fs.existsSync(dst)) {
    if (!fs.existsSync(src)) throw new Error("未找到基础 Python 解释器：" + src);
    try { fs.copyFileSync(src, dst); }
    catch (e) { throw new Error("无法创建抓包启动器：" + e.message); }
  }
  return dst;
}

/** 找 Clash 的本地混合端口，作为 mitmproxy 的上游代理 */
async function detectClashProxy() {
  try {
    const ps = await regQuery("ProxyServer");
    const m = ps.match(/^(?:https?:\/\/)?(127\.0\.0\.1|localhost):(\d+)/i);
    if (m && Number(m[2]) !== CAPTURE_PORT) return `http://${m[1]}:${m[2]}`;
  } catch { /* ignore */ }
  try {
    const yml = fs.readFileSync(RUNTIME_CFG, "utf8");
    const m = yml.match(/^mixed-port:\s*(\d+)/m);
    if (m) return `http://127.0.0.1:${m[1]}`;
  } catch { /* ignore */ }
  return "";
}

async function startCapture({ withProxy = true } = {}) {
  if (capture.running) return { ok: true };
  const bin = await resolveMitmdump(true);
  if (!bin) throw new Error("mitmdump 未安装，请先点「安装 mitmproxy」");
  if (!fs.existsSync(CAPTURE_ADDON)) throw new Error("缺少抓包脚本 capture/mitm_addon.py");
  fs.mkdirSync(CAPTURE_CONF, { recursive: true });
  const launcher = await resolveCaptureLauncher();

  // mitmproxy 的出站流量如果不走代理，遇到被墙站点会全部失败（表现为整网 502）。
  await ensureCaptureProxyRule();

  const upstream = await detectClashProxy();
  const bootstrap = "import sys;from mitmproxy.tools.main import mitmdump;sys.argv[0]='mitmdump';mitmdump()";
  const args = [
    "-c", bootstrap,
    "-q", "-s", CAPTURE_ADDON,
    "--listen-host", "127.0.0.1",
    "--listen-port", String(CAPTURE_PORT),
    "--mode", upstream ? `upstream:${upstream}/` : "regular",
    "--set", `confdir=${CAPTURE_CONF}`,
    "--set", "block_global=false",
    "--set", "stream_large_bodies=2m",
  ];
  const child = spawn(launcher, args, {
    cwd: CAPTURE_DIR,
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONPATH: [CAPTURE_SITE_PACKAGES, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter),
      TL_FLOW_ENDPOINT: `http://127.0.0.1:${PORT}/api/capture/flow`,
      TL_BODY_ENDPOINT: `http://127.0.0.1:${PORT}/api/capture/body`,
      TL_CAPTURE_TOKEN: CAPTURE_TOKEN,
    },
  });
  capture.child = child;
  capture.running = true;
  capture.startedAt = Date.now();
  captureLog(`mitmdump 已启动，监听 127.0.0.1:${CAPTURE_PORT}${upstream ? "，上游代理 " + upstream : ""}`);
  child.stdout.on("data", (d) => captureLog(d.toString()));
  child.stderr.on("data", (d) => captureLog(d.toString()));
  child.on("exit", (code) => {
    capture.running = false;
    capture.child = null;
    captureLog(`mitmdump 退出（code=${code}）`);
    // 内核异常退出时系统代理仍指向已消失的 127.0.0.1:8899，会导致整机断网。
    // 这里同步恢复抓包前的代理设置；正常停止时备份已被清掉，调用是空操作。
    if (capture.proxy.enabled) {
      const ok = restoreSystemProxySync();
      if (ok) captureLog("抓包进程意外退出，已自动恢复系统代理");
    }
  });

  await new Promise((r) => setTimeout(r, 1500));
  if (!capture.running) {
    if (withProxy) { /* 启动失败不碰代理 */ }
    throw new Error("mitmdump 启动失败，请查看抓包日志");
  }
  if (withProxy) await enableSystemProxy();
  return { ok: true };
}

async function stopCapture() {
  if (capture.child && capture.child.pid) {
    try {
      await execP("taskkill", ["/PID", String(capture.child.pid), "/T", "/F"], { timeout: 8000 });
    } catch { /* 进程可能已退出 */ }
  }
  capture.child = null;
  capture.running = false;
  await disableSystemProxy();
  return { ok: true };
}

/* ── 抓包数据落库 ── */

const stInsertFlow = db.prepare(`
  INSERT OR REPLACE INTO capture_flow
    (id, ts, method, scheme, host, port, path, url, status, content_type,
     req_size, resp_size, duration, client, req_headers, resp_headers,
     req_body, resp_body, body_encoding, body_truncated,
     proc, proc_path, req_body_full, resp_body_full,
     ws_kind, ws_direction, ws_opcode)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
`);

function ingestFlow(f) {
  if (!f || !f.id || capture.paused) return false;
  const body = typeof f.respBody === "object" && f.respBody ? f.respBody : {};
  const reqBody = typeof f.reqBody === "object" && f.reqBody ? f.reqBody : {};
  stInsertFlow.run(
    String(f.id).slice(0, 80),
    Number(f.ts) || Date.now(),
    String(f.method || "").slice(0, 16),
    String(f.scheme || "").slice(0, 12),
    String(f.host || "").slice(0, 300),
    String(f.port || "").slice(0, 8),
    String(f.path || "").slice(0, 4000),
    String(f.url || "").slice(0, 4000),
    Number(f.status) || 0,
    String(f.contentType || "").slice(0, 200),
    Number(f.reqSize) || 0,
    Number(f.respSize) || 0,
    Number(f.duration) || 0,
    String(f.client || "").slice(0, 64),
    JSON.stringify(f.reqHeaders || {}).slice(0, 20000),
    JSON.stringify(f.respHeaders || {}).slice(0, 20000),
    String(reqBody.text || "").slice(0, 8192),
    String(body.text || "").slice(0, 8192),
    String(body.encoding || "text"),
    body.truncated ? 1 : 0,
    String(f.proc || "").slice(0, 200),
    String(f.procPath || "").slice(0, 500),
    f.reqBodyFull ? 1 : 0,
    f.respBodyFull ? 1 : 0,
    String(f.wsKind || "").slice(0, 16),
    String(f.wsDirection || "").slice(0, 16),
    Number(f.wsOpcode) || 0
  );
  return true;
}

function replayCaptureFlow(id, patch) {
  const row = db.prepare("SELECT * FROM capture_flow WHERE id = ?").get(id);
  if (!row) throw new Error("未找到该请求");
  const method = String(patch.method || row.method || "GET").toUpperCase();
  let url;
  try {
    url = new URL(String(patch.url || row.url || ""));
  } catch {
    throw new Error("URL 不合法");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("仅支持 http / https 协议重放");
  }
  const headers = {};
  const setHeaderCI = (name, value) => {
    const low = String(name).toLowerCase();
    for (const existing of Object.keys(headers)) {
      if (existing.toLowerCase() === low) delete headers[existing];
    }
    if (value !== null && value !== "") headers[name] = String(value);
  };
  const original = parseHeaderPairs(row.req_headers);
  for (const h of original) setHeaderCI(h.name, h.value);
  for (const [k, v] of Object.entries(patch.headers || {})) {
    setHeaderCI(k, v);
  }
  for (const skip of ["host", "content-length", "accept-encoding"]) {
    setHeaderCI(skip, null);
  }
  const rawBody = patch.body != null ? String(patch.body) : (row.body_encoding === "text" ? (row.req_body || "") : "");
  const reqBodyBuf = !["GET", "HEAD"].includes(method) && rawBody ? Buffer.from(rawBody, "utf8") : null;
  if (reqBodyBuf) headers["content-length"] = String(reqBodyBuf.length);
  const httpModule = url.protocol === "http:" ? require("http") : require("https");
  const port = url.port || (url.protocol === "https:" ? 443 : 80);
  const MAX_REPLAY_BYTES = 2 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };
    const req = httpModule.request({
      hostname: url.hostname, port, path: url.pathname + url.search, method, headers,
      rejectUnauthorized: patch.insecure !== true, timeout: 15000,
    }, (res) => {
      const chunks = [];
      let total = 0;
      let truncated = false;
      res.on("data", (c) => {
        total += c.length;
        if (total <= MAX_REPLAY_BYTES) {
          chunks.push(c);
        } else {
          const remain = MAX_REPLAY_BYTES - (total - c.length);
          if (remain > 0) chunks.push(c.subarray(0, remain));
          truncated = true;
          res.destroy();
        }
      });
      const doneRes = () => {
        const buf = Buffer.concat(chunks);
        finish(resolve, {
          status: res.statusCode,
          statusText: res.statusMessage || "",
          headers: res.headers,
          bodyPreview: buf.slice(0, 8192).toString("utf8"),
          size: total,
          truncated,
        });
      };
      res.on("end", doneRes);
      res.on("close", () => { if (truncated) doneRes(); });
      res.on("error", (err) => { if (!truncated) finish(reject, err); });
    });
    const timer = setTimeout(() => req.destroy(new Error("重放请求超时")), 15000);
    req.on("timeout", () => req.destroy(new Error("重放请求超时")));
    req.on("error", (err) => finish(reject, err));
    if (reqBodyBuf) req.write(reqBodyBuf);
    req.end();
  });
}

function captureRulesFromHosts(hosts, action, proxyTarget = "PROXY") {
  const rules = [];
  const seen = new Set();
  for (const raw of hosts) {
    const host = String(raw || "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/^\*\.?/, "");
    if (!host || !/^[a-z0-9.-]+$/.test(host) || seen.has(host)) continue;
    seen.add(host);
    if (action === "reject") rules.push(`DOMAIN,${host},REJECT`);
    else if (action === "direct") rules.push(`DOMAIN,${host},DIRECT`);
    else rules.push(`DOMAIN,${host},${proxyTarget || "PROXY"}`);
  }
  if (!rules.length) throw new Error("没有可用的域名");
  return rules;
}

/** 从 capture_flow 里派生 (进程, 域名) 口径的预算使用量 */
function buildBudgetDetail(today) {
  const b = readBudget();
  today = today || dayStr(Date.now());
  const u = budgetUsage(today);
  const items = [];
  if (Array.isArray(b.limits)) {
    for (const entry of b.limits) {
      const type = entry.type === "host" ? "host" : "proc";
      const key = String(entry.key || "").trim();
      const limit = Number(entry.limit) || 0;
      if (!key || !limit) continue;
      const col = type === "host" ? "host" : "COALESCE(proc, '')";
      const usedRow = db.prepare(
        `SELECT COALESCE(SUM(up),0) AS up, COALESCE(SUM(down),0) AS down
         FROM traffic_daily WHERE day = ? AND ${col} = ? AND ${PROXIED_SQL}`
      ).get(today, key);
      const used = (Number(usedRow.up) || 0) + (Number(usedRow.down) || 0);
      const pct = used / limit;
      items.push({
        type, key, limit, used, pct,
        level: pct >= 1 ? "over" : pct * 100 >= b.warn ? "warn" : "ok",
        remain: Math.max(0, limit - used), over: Math.max(0, used - limit),
      });
    }
  }
  return { ...buildBudgetStatus(today), items };
}

function escHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtCount(n) {
  return Number(n || 0).toLocaleString("en-US");
}

function fmtPct(part, whole) {
  if (!whole || whole <= 0) return "0.0%";
  return ((part / whole) * 100).toFixed(1) + "%";
}

function fmtNowTimestamp(ts = Date.now()) {
  const d = new Date(ts);
  const p = (v) => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function buildReportMeta(kind, stats) {
  const rangeDays = kind === "weekly" ? 7 : 30;
  const today = stats.today || dayStr(Date.now());
  const todayMs = new Date(today + "T12:00:00").getTime();
  const startDay = Number.isNaN(todayMs) ? today : dayStr(todayMs - (rangeDays - 1) * 86400000);
  const days = Array.isArray(stats.days) ? stats.days : [];
  const total = Number(stats.totals?.total) || 0;
  const up = Number(stats.totals?.up) || 0;
  const down = Number(stats.totals?.down) || 0;
  const activeDays = Number(stats.totals?.days) || days.length;
  const avgDaily = activeDays > 0 ? total / activeDays : 0;

  let totalHits = 0;
  let peakDay = null;
  for (const d of days) {
    const dt = (Number(d.up) || 0) + (Number(d.down) || 0);
    totalHits += Number(d.hits) || 0;
    if (!peakDay || dt > peakDay.total) peakDay = { day: d.day, total: dt, up: Number(d.up) || 0, down: Number(d.down) || 0 };
  }

  let directBytes = 0;
  let proxyBytes = 0;
  for (const p of (stats.proxies || [])) {
    const bt = (Number(p.up) || 0) + (Number(p.down) || 0);
    if (p.name === "直连" || p.name === "DIRECT" || p.name === "REJECT") directBytes += bt;
    else proxyBytes += bt;
  }

  // 生成每日柱状图序列：周报固定补齐 7 天，月报展示最近 14 天（含缺失日 0 填充，节奏更直观）
  const dayMap = new Map();
  for (const d of days) {
    dayMap.set(d.day, { day: d.day, up: Number(d.up) || 0, down: Number(d.down) || 0, total: (Number(d.up) || 0) + (Number(d.down) || 0) });
  }
  const barCount = rangeDays === 7 ? 7 : 14;
  const series = [];
  if (!Number.isNaN(todayMs)) {
    for (let i = barCount - 1; i >= 0; i--) {
      const ds = dayStr(todayMs - i * 86400000);
      series.push(dayMap.get(ds) || { day: ds, up: 0, down: 0, total: 0 });
    }
  } else {
    for (const d of days.slice(-barCount)) {
      series.push({ day: d.day, up: Number(d.up) || 0, down: Number(d.down) || 0, total: (Number(d.up) || 0) + (Number(d.down) || 0) });
    }
  }

  const periodTag = kind === "weekly" ? "周报 · 近 7 天" : "月报 · 近 30 天";
  return {
    rangeDays,
    today,
    startDay,
    dateRange: `${startDay} ~ ${today}`,
    periodTag,
    generatedAt: fmtNowTimestamp(),
    total,
    up,
    down,
    activeDays,
    avgDaily,
    totalHits,
    peakDay,
    directBytes,
    proxyBytes,
    series,
  };
}

function reportMarkdown(kind, stats, budget, title) {
  const m = buildReportMeta(kind, stats);
  const reportTitle = String(title || "流量转发台报告").trim() || "流量转发台报告";
  const lines = [
    `# ${reportTitle}（${m.periodTag} · 仅 Clash 代理）`,
    `> 统计区间：${m.dateRange} · 生成于 ${m.generatedAt} · 已排除 DIRECT / REJECT`,
    "",
    "## 核心概览",
    `- 代理总流量：**${fmtBytes(m.total)}**（日均 ${fmtBytes(m.avgDaily)}）`,
    `- 下行 / 上行：↓ ${fmtBytes(m.down)}（${fmtPct(m.down, m.total)}） / ↑ ${fmtBytes(m.up)}（${fmtPct(m.up, m.total)}）`,
    `- 活跃天数 / 连接数：${m.activeDays} / ${m.rangeDays} 天 · ${fmtCount(m.totalHits)} 次命中 · ${(stats.proxies || []).length} 个出口节点`,
  ];
  if (m.peakDay && m.peakDay.total > 0) {
    lines.push(`- 峰值日：${m.peakDay.day}（${fmtBytes(m.peakDay.total)}）`);
  }

  const hasBudget = Boolean(
    (budget?.day?.limit > 0) || (budget?.month?.limit > 0) || (budget?.items && budget.items.length)
  );
  if (hasBudget) {
    lines.push("", "## 预算消耗");
    if (budget.day?.limit > 0) {
      lines.push(`- 今日预算：${fmtBytes(budget.day.used)} / ${fmtBytes(budget.day.limit)}（${(budget.day.pct * 100).toFixed(1)}%）`);
    }
    if (budget.month?.limit > 0) {
      lines.push(`- 本月预算（${budget.monthLabel || ""}）：${fmtBytes(budget.month.used)} / ${fmtBytes(budget.month.limit)}（${(budget.month.pct * 100).toFixed(1)}%）`);
    }
    for (const it of (budget.items || []).slice(0, 5)) {
      const flag = it.level === "over" ? "[超限]" : it.level === "warn" ? "[预警]" : "[正常]";
      lines.push(`- ${flag} ${it.type === "host" ? "域名" : "进程"} ${it.key}：${fmtBytes(it.used)} / ${fmtBytes(it.limit)}（${(it.pct * 100).toFixed(1)}%）`);
    }
  }

  const topHosts = (stats.hosts || []).slice(0, 5);
  if (topHosts.length) {
    lines.push("", "## 流量 Top 5 域名");
    topHosts.forEach((h, i) => {
      const bt = (Number(h.up) || 0) + (Number(h.down) || 0);
      lines.push(`${i + 1}. ${h.host} — ${fmtBytes(bt)}（${fmtPct(bt, m.total)}，↓ ${fmtBytes(h.down || 0)} / ↑ ${fmtBytes(h.up || 0)}）`);
    });
  }

  const topProcs = (stats.procs || []).slice(0, 5);
  if (topProcs.length) {
    lines.push("", "## 流量 Top 5 进程");
    topProcs.forEach((p, i) => {
      const bt = (Number(p.up) || 0) + (Number(p.down) || 0);
      lines.push(`${i + 1}. ${p.proc || "(未知进程)"} — ${fmtBytes(bt)}（${fmtPct(bt, m.total)}，${fmtCount(p.hits || 0)} 次）`);
    });
  }

  const topProxies = (stats.proxies || []).slice(0, 5);
  if (topProxies.length) {
    lines.push("", "## 出口节点分布");
    topProxies.forEach((x, i) => {
      const bt = (Number(x.up) || 0) + (Number(x.down) || 0);
      lines.push(`${i + 1}. ${x.name} — ${fmtBytes(bt)}（${fmtPct(bt, m.total)}）`);
    });
  }

  return lines.join("\n");
}

function reportHtml(kind, stats, budget, title) {
  const m = buildReportMeta(kind, stats);
  const reportTitle = String(title || "流量转发台报告").trim() || "流量转发台报告";
  const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',Helvetica,Arial,sans-serif";
  const MONO = "'JetBrains Mono','Cascadia Mono',Consolas,'SFMono-Regular',Menlo,monospace";

  const downPctNum = m.total > 0 ? Math.max(0, Math.min(100, (m.down / m.total) * 100)) : 50;
  const upPctNum = m.total > 0 ? Math.max(0, 100 - downPctNum) : 50;
  const proxyTotal = m.proxyBytes + m.directBytes;

  const sectionHead = (label, rightHtml = "") => `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:10px;">
      <tr>
        <td width="3" style="width:3px;background-color:#4F46E5;border-radius:2px;font-size:0;line-height:0;">&nbsp;</td>
        <td style="padding-left:8px;font-family:${SANS};font-size:12px;font-weight:700;letter-spacing:0.06em;color:#0F172A;text-transform:uppercase;">${escHtml(label)}</td>
        ${rightHtml ? `<td align="right" style="font-family:${MONO};font-size:11px;color:#64748B;white-space:nowrap;">${rightHtml}</td>` : ""}
      </tr>
    </table>`;

  // ── 每日趋势迷你柱状条（兼容桌面 640px 与手机 360px，14 天自动抽稀标签防重叠）──
  const maxDayVal = m.series.reduce((mx, d) => Math.max(mx, d.total), 0);
  const barMaxPx = 48;
  const totalBars = m.series.length;
  const showAllVals = totalBars <= 7;
  const colWidthPct = (100 / Math.max(totalBars, 1)).toFixed(2);
  const labelIndices = new Set();
  if (totalBars <= 7) {
    for (let i = 0; i < totalBars; i++) labelIndices.add(i);
  } else {
    labelIndices.add(0);
    labelIndices.add(totalBars - 1);
    for (let i = 3; i < totalBars - 2; i += 3) labelIndices.add(i);
  }
  const barCells = m.series.map((d, idx) => {
    const isPeak = Boolean(m.peakDay && m.peakDay.total > 0 && d.day === m.peakDay.day);
    const barH = maxDayVal > 0 && d.total > 0 ? Math.max(4, Math.round((d.total / maxDayVal) * barMaxPx)) : 2;
    const barBg = d.total <= 0 ? "#E2E8F0" : isPeak ? "#4F46E5" : "#A5B4FC";
    const lblColor = isPeak ? "#4F46E5" : "#64748B";
    const lblWeight = isPeak ? "700" : "400";
    const showLbl = labelIndices.has(idx);
    const md = showLbl ? d.day.slice(5) : "";
    const valTxt = showAllVals && d.total > 0 ? fmtBytes(d.total).replace(/\s+/g, "") : "";
    return `
      <td width="${colWidthPct}%" valign="bottom" align="center" style="padding:0 1px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          ${showAllVals ? `
          <tr>
            <td align="center" style="padding-bottom:3px;font-family:${MONO};font-size:8.5px;font-weight:${isPeak ? "700" : "500"};color:${isPeak ? "#4F46E5" : "#64748B"};white-space:nowrap;">${valTxt ? escHtml(valTxt) : "&nbsp;"}</td>
          </tr>` : ""}
          <tr>
            <td height="${barMaxPx}" valign="bottom" align="center" style="height:${barMaxPx}px;">
              <div title="${escHtml(d.day)}: ${escHtml(fmtBytes(d.total))}" style="width:72%;max-width:24px;height:${barH}px;margin:0 auto;background-color:${barBg};border-radius:3px 3px 0 0;font-size:0;line-height:0;">&nbsp;</div>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding-top:5px;font-family:${MONO};font-size:9px;font-weight:${lblWeight};color:${lblColor};white-space:nowrap;overflow:visible;">${md ? escHtml(md) : "&nbsp;"}</td>
          </tr>
        </table>
      </td>`;
  }).join("");

  const peakBadge = m.peakDay && m.peakDay.total > 0
    ? `<span style="display:inline-block;padding:2px 7px;background-color:#EEF2FF;border:1px solid #C7D2FE;border-radius:999px;font-family:${MONO};font-size:10px;font-weight:600;color:#4F46E5;">峰值 ${escHtml(m.peakDay.day.slice(5))} · ${escHtml(fmtBytes(m.peakDay.total))}</span>`
    : `<span style="color:#94A3B8;">暂无峰值</span>`;

  const trendBlock = `
    <tr>
      <td style="padding:12px 14px 0 14px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#FFFFFF;border:1px solid #E2E8F0;border-radius:10px;">
          <tr>
            <td style="padding:12px 12px 11px 12px;">
              ${sectionHead(m.rangeDays === 7 ? "近 7 日流量趋势" : "近 14 日流量趋势", peakBadge)}
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed;border-bottom:1px solid #F1F5F9;padding-bottom:2px;">
                <tr>${barCells}</tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>`;

  // ── 预算进度卡片（条件展示）──
  const renderBudgetCard = (label, b) => {
    const pctNum = Math.min(100, Math.max(0, (Number(b.pct) || 0) * 100));
    const pctText = ((Number(b.pct) || 0) * 100).toFixed(1) + "%";
    const statusMap = {
      over: { text: "已超限", color: "#E11D48", bg: "#FFF1F2", border: "#FECDD3", bar: "#E11D48" },
      warn: { text: "预警", color: "#D97706", bg: "#FFFBEB", border: "#FDE68A", bar: "#D97706" },
      ok: { text: "正常", color: "#047857", bg: "#ECFDF5", border: "#A7F3D0", bar: "#4F46E5" },
    };
    const st = statusMap[b.level] || statusMap.ok;
    const footText = b.level === "over"
      ? `超额 ${fmtBytes(b.over)}`
      : `剩余 ${fmtBytes(b.remain)}`;
    return `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;">
        <tr>
          <td style="padding:10px 12px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td style="font-family:${SANS};font-size:11.5px;font-weight:700;color:#334155;">${escHtml(label)}</td>
                <td align="right">
                  <span style="display:inline-block;padding:1px 7px;background-color:${st.bg};border:1px solid ${st.border};border-radius:999px;font-family:${SANS};font-size:10px;font-weight:700;color:${st.color};">${st.text} ${escHtml(pctText)}</span>
                </td>
              </tr>
            </table>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 6px 0;background-color:#E2E8F0;border-radius:999px;overflow:hidden;">
              <tr>
                <td width="${pctNum.toFixed(1)}%" style="height:6px;background-color:${st.bar};border-radius:999px;font-size:0;line-height:0;">&nbsp;</td>
                <td style="height:6px;font-size:0;line-height:0;">&nbsp;</td>
              </tr>
            </table>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td style="font-family:${MONO};font-size:11px;color:#0F172A;font-weight:600;">${escHtml(fmtBytes(b.used))} <span style="color:#94A3B8;font-weight:400;">/ ${escHtml(fmtBytes(b.limit))}</span></td>
                <td align="right" style="font-family:${SANS};font-size:10.5px;color:${b.level === "over" ? "#E11D48" : "#64748B"};">${escHtml(footText)}</td>
              </tr>
            </table>
          </td>
        </tr>
      </table>`;
  };

  const hasDayBudget = Boolean(budget?.day?.limit > 0);
  const hasMonthBudget = Boolean(budget?.month?.limit > 0);
  const budgetItems = Array.isArray(budget?.items) ? budget.items : [];
  let budgetBlock = "";
  if (hasDayBudget || hasMonthBudget || budgetItems.length) {
    let cardsRow = "";
    if (hasDayBudget && hasMonthBudget) {
      cardsRow = `
        <div style="font-size:0;text-align:left;">
          <!--[if mso]><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td width="49%" valign="top"><![endif]-->
          <div class="half-col" style="display:inline-block;width:100%;max-width:286px;vertical-align:top;margin-bottom:8px;">
            ${renderBudgetCard("今日预算", budget.day)}
          </div>
          <!--[if mso]></td><td width="2%">&nbsp;</td><td width="49%" valign="top"><![endif]-->
          <div class="half-col half-col--right" style="display:inline-block;width:100%;max-width:286px;vertical-align:top;margin-left:10px;margin-bottom:8px;">
            ${renderBudgetCard(`本月预算 (${budget.monthLabel || ""})`, budget.month)}
          </div>
          <!--[if mso]></td></tr></table><![endif]-->
        </div>`;
    } else if (hasDayBudget) {
      cardsRow = renderBudgetCard("今日预算", budget.day);
    } else if (hasMonthBudget) {
      cardsRow = renderBudgetCard(`本月预算 (${budget.monthLabel || ""})`, budget.month);
    }

    let itemsHtml = "";
    if (budgetItems.length) {
      const sorted = [...budgetItems].sort((a, b) => (b.pct || 0) - (a.pct || 0)).slice(0, 5);
      const rows = sorted.map((it) => {
        const badgeColor = it.level === "over" ? "#E11D48" : it.level === "warn" ? "#D97706" : "#047857";
        const badgeBg = it.level === "over" ? "#FFF1F2" : it.level === "warn" ? "#FFFBEB" : "#ECFDF5";
        const tag = it.level === "over" ? "超限" : it.level === "warn" ? "预警" : "正常";
        return `
          <tr>
            <td style="padding:5px 0;border-top:1px solid #F1F5F9;font-family:${MONO};font-size:11px;color:#0F172A;word-break:break-all;">
              <span style="display:inline-block;padding:1px 5px;margin-right:6px;background-color:#EEF2FF;border-radius:4px;font-family:${SANS};font-size:10px;color:#4F46E5;">${it.type === "host" ? "域名" : "进程"}</span>${escHtml(it.key)}
            </td>
            <td align="right" style="padding:5px 0;border-top:1px solid #F1F5F9;font-family:${MONO};font-size:11px;color:#475569;white-space:nowrap;">
              ${escHtml(fmtBytes(it.used))} / ${escHtml(fmtBytes(it.limit))}
              <span style="display:inline-block;margin-left:6px;padding:1px 6px;background-color:${badgeBg};border-radius:999px;font-family:${SANS};font-size:10px;font-weight:700;color:${badgeColor};">${tag} ${((it.pct || 0) * 100).toFixed(0)}%</span>
            </td>
          </tr>`;
      }).join("");
      itemsHtml = `
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:${cardsRow ? "10px" : "0"};">
          ${rows}
        </table>`;
    }

    budgetBlock = `
      <tr>
        <td style="padding:12px 14px 0 14px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#FFFFFF;border:1px solid #E2E8F0;border-radius:10px;">
            <tr>
              <td style="padding:12px 12px 8px 12px;">
                ${sectionHead("预算消耗监控", `预警阈值 ${escHtml(budget?.warn ?? 80)}%`)}
                ${cardsRow}
                ${itemsHtml}
              </td>
            </tr>
          </table>
        </td>
      </tr>`;
  }

  // ── Top 5 域名表格 ──
  const topHosts = (stats.hosts || []).slice(0, 5);
  const topHostsSum = topHosts.reduce((s, h) => s + (Number(h.up) || 0) + (Number(h.down) || 0), 0);
  const hostRows = topHosts.length ? topHosts.map((h, i) => {
    const bt = (Number(h.up) || 0) + (Number(h.down) || 0);
    const share = m.total > 0 ? Math.min(100, (bt / m.total) * 100) : 0;
    const rankBg = i === 0 ? "#EEF2FF" : "#F1F5F9";
    const rankColor = i === 0 ? "#4F46E5" : "#64748B";
    const borderTop = i === 0 ? "" : "border-top:1px solid #F1F5F9;";
    return `
      <tr>
        <td width="24" valign="top" style="padding:7px 0;${borderTop}">
          <span style="display:inline-block;width:18px;height:18px;line-height:18px;text-align:center;background-color:${rankBg};border-radius:5px;font-family:${MONO};font-size:10.5px;font-weight:700;color:${rankColor};">${i + 1}</span>
        </td>
        <td valign="top" style="padding:7px 10px 7px 6px;${borderTop}">
          <div style="font-family:${MONO};font-size:12px;font-weight:600;color:#0F172A;word-break:break-all;line-height:1.35;">${escHtml(h.host || "(未知域名)")}</div>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:4px;background-color:#EEF2FF;border-radius:999px;">
            <tr>
              <td width="${Math.max(2, share).toFixed(1)}%" style="height:4px;background-color:#4F46E5;border-radius:999px;font-size:0;line-height:0;">&nbsp;</td>
              <td style="height:4px;font-size:0;line-height:0;">&nbsp;</td>
            </tr>
          </table>
        </td>
        <td valign="top" align="right" style="padding:7px 10px 7px 0;${borderTop}font-family:${MONO};font-size:10.5px;white-space:nowrap;line-height:1.45;">
          <span style="color:#4F46E5;">↓ ${escHtml(fmtBytes(h.down || 0))}</span><br/>
          <span style="color:#EA580C;">↑ ${escHtml(fmtBytes(h.up || 0))}</span>
        </td>
        <td valign="top" align="right" style="padding:7px 0;${borderTop}font-family:${MONO};white-space:nowrap;line-height:1.4;">
          <div style="font-size:12px;font-weight:700;color:#0F172A;">${escHtml(fmtBytes(bt))}</div>
          <div style="font-size:10.5px;color:#64748B;">${escHtml(fmtPct(bt, m.total))}</div>
        </td>
      </tr>`;
  }).join("") : `
      <tr>
        <td style="padding:12px 0;text-align:center;font-family:${SANS};font-size:12px;color:#94A3B8;">本统计周期内暂无域名流量记录</td>
      </tr>`;

  // ── Top 5 进程（左栏） ──
  const topProcs = (stats.procs || []).slice(0, 5);
  const procRows = topProcs.length ? topProcs.map((p, i) => {
    const bt = (Number(p.up) || 0) + (Number(p.down) || 0);
    const share = m.total > 0 ? Math.min(100, (bt / m.total) * 100) : 0;
    const borderTop = i === 0 ? "" : "border-top:1px solid #F1F5F9;";
    return `
      <tr>
        <td style="padding:6px 0;${borderTop}">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            <tr>
              <td style="font-family:${MONO};font-size:11.5px;font-weight:600;color:#0F172A;word-break:break-all;">${escHtml(p.proc || "(未知进程)")}</td>
              <td align="right" style="padding-left:6px;font-family:${MONO};font-size:11.5px;font-weight:700;color:#0F172A;white-space:nowrap;">${escHtml(fmtBytes(bt))}</td>
            </tr>
            <tr>
              <td style="padding-top:3px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#EEF2FF;border-radius:999px;">
                  <tr>
                    <td width="${Math.max(2, share).toFixed(1)}%" style="height:4px;background-color:#6366F1;border-radius:999px;font-size:0;line-height:0;">&nbsp;</td>
                    <td style="height:4px;font-size:0;line-height:0;">&nbsp;</td>
                  </tr>
                </table>
              </td>
              <td align="right" style="padding-top:3px;padding-left:6px;font-family:${MONO};font-size:10px;color:#64748B;white-space:nowrap;">${escHtml(fmtCount(p.hits || 0))} 次 · ${escHtml(fmtPct(bt, m.total))}</td>
            </tr>
          </table>
        </td>
      </tr>`;
  }).join("") : `<tr><td style="padding:12px 0;text-align:center;font-size:12px;color:#94A3B8;">暂无进程记录</td></tr>`;

  // ── 出口节点分布（右栏） ──
  const topProxies = (stats.proxies || []).slice(0, 5);
  const proxyRows = topProxies.length ? topProxies.map((x, i) => {
    const bt = (Number(x.up) || 0) + (Number(x.down) || 0);
    const share = m.total > 0 ? Math.min(100, (bt / m.total) * 100) : 0;
    const isDirect = x.name === "直连" || x.name === "DIRECT" || x.name === "REJECT";
    const barColor = isDirect ? "#94A3B8" : "#4F46E5";
    const trackColor = isDirect ? "#F1F5F9" : "#EEF2FF";
    const tagBg = isDirect ? "#F1F5F9" : "#EEF2FF";
    const tagColor = isDirect ? "#475569" : "#4F46E5";
    const displayName = x.name === "直连" ? "本地直连" : x.name;
    const borderTop = i === 0 ? "" : "border-top:1px solid #F1F5F9;";
    return `
      <tr>
        <td style="padding:6px 0;${borderTop}">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            <tr>
              <td style="font-family:${SANS};font-size:11.5px;font-weight:600;color:#0F172A;word-break:break-all;">
                <span style="display:inline-block;padding:0 5px;margin-right:5px;background-color:${tagBg};border-radius:4px;font-size:9.5px;font-weight:700;color:${tagColor};line-height:15px;">${isDirect ? "直连" : "代理"}</span>${escHtml(displayName)}
              </td>
              <td align="right" style="padding-left:6px;font-family:${MONO};font-size:11.5px;font-weight:700;color:#0F172A;white-space:nowrap;">${escHtml(fmtBytes(bt))}</td>
            </tr>
            <tr>
              <td style="padding-top:3px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${trackColor};border-radius:999px;">
                  <tr>
                    <td width="${Math.max(2, share).toFixed(1)}%" style="height:4px;background-color:${barColor};border-radius:999px;font-size:0;line-height:0;">&nbsp;</td>
                    <td style="height:4px;font-size:0;line-height:0;">&nbsp;</td>
                  </tr>
                </table>
              </td>
              <td align="right" style="padding-top:3px;padding-left:6px;font-family:${MONO};font-size:10px;color:#64748B;white-space:nowrap;">${escHtml(fmtPct(bt, m.total))}</td>
            </tr>
          </table>
        </td>
      </tr>`;
  }).join("") : `<tr><td style="padding:12px 0;text-align:center;font-size:12px;color:#94A3B8;">暂无出口记录</td></tr>`;

  const preheader = `区间总流量 ${fmtBytes(m.total)}（↓ ${fmtBytes(m.down)} / ↑ ${fmtBytes(m.up)}），活跃 ${m.activeDays} 天${m.peakDay && m.peakDay.total > 0 ? `，峰值 ${m.peakDay.day.slice(5)} ${fmtBytes(m.peakDay.total)}` : ""}。`;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1.0" />
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no" />
<title>${escHtml(reportTitle)}</title>
<style>
  @media only screen and (max-width: 580px) {
    .kpi-grid-cell { width: 49% !important; max-width: none !important; margin-bottom: 6px !important; }
    .half-col { max-width: 100% !important; margin-left: 0 !important; }
    .hdr-right { text-align: left !important; margin-top: 8px !important; }
    .ratio-right { display: block !important; text-align: left !important; margin-top: 3px !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background-color:#F8FAFC;font-family:${SANS};color:#0F172A;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;font-size:1px;line-height:1px;color:#F8FAFC;opacity:0;">${escHtml(preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#F8FAFC;padding:12px 6px;">
    <tr>
      <td align="center">
        <table role="presentation" width="640" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:640px;background-color:#FFFFFF;border:1px solid #E2E8F0;border-radius:14px;overflow:hidden;">
          <!-- 顶部品牌色带 -->
          <tr>
            <td style="height:4px;background-color:#4F46E5;font-size:0;line-height:0;">&nbsp;</td>
          </tr>

          <!-- Header Banner（流式自适应） -->
          <tr>
            <td style="padding:14px 16px;background-color:#F8FAFC;border-bottom:1px solid #E2E8F0;font-size:0;text-align:left;">
              <div style="display:inline-block;width:100%;max-width:370px;vertical-align:top;">
                <div style="font-family:${MONO};font-size:10px;font-weight:700;letter-spacing:0.1em;color:#4F46E5;text-transform:uppercase;">TRAFFIC LEDGER · 流量转发台</div>
                    <div style="margin-top:4px;font-family:${SANS};font-size:18px;font-weight:700;color:#0F172A;line-height:1.3;">
                      ${escHtml(reportTitle)}
                      <span style="display:inline-block;vertical-align:middle;margin-left:6px;padding:2px 8px;background-color:#EEF2FF;border:1px solid #C7D2FE;border-radius:999px;font-size:10px;font-weight:600;color:#4F46E5;">${escHtml(m.periodTag)} · 仅代理</span>
                    </div>
              </div>
              <div class="hdr-right" style="display:inline-block;width:100%;max-width:225px;vertical-align:top;text-align:right;margin-top:2px;">
                <div style="font-family:${MONO};font-size:11px;font-weight:700;color:#0F172A;text-decoration:none;">${escHtml(m.dateRange)}</div>
                <div style="margin-top:3px;font-family:${MONO};font-size:10px;color:#64748B;">生成于 ${escHtml(m.generatedAt)}</div>
              </div>
            </td>
          </tr>

          <!-- 核心 KPI（桌面 4 列，手机 2×2 宽松双列） -->
          <tr>
            <td style="padding:14px 14px 0 14px;">
              <div style="font-size:0;text-align:left;">
                <div class="kpi-grid-cell" style="display:inline-block;width:49%;max-width:148px;vertical-align:top;margin-right:1%;margin-bottom:6px;">
                  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:9px;">
                    <tr>
                      <td style="padding:10px 11px;">
                        <div style="font-family:${SANS};font-size:10.5px;font-weight:600;color:#64748B;">代理总流量</div>
                        <div style="margin-top:3px;font-family:${MONO};font-size:16px;font-weight:700;color:#0F172A;white-space:nowrap;">${escHtml(fmtBytes(m.total))}</div>
                        <div style="margin-top:2px;font-family:${MONO};font-size:10px;color:#64748B;white-space:nowrap;">日均 ${escHtml(fmtBytes(m.avgDaily))}</div>
                      </td>
                    </tr>
                  </table>
                </div>
                <div class="kpi-grid-cell" style="display:inline-block;width:49%;max-width:148px;vertical-align:top;margin-right:1%;margin-bottom:6px;">
                  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:9px;">
                    <tr>
                      <td style="padding:10px 11px;">
                        <div style="font-family:${SANS};font-size:10.5px;font-weight:600;color:#64748B;">↓ 下行流量</div>
                        <div style="margin-top:3px;font-family:${MONO};font-size:16px;font-weight:700;color:#4F46E5;white-space:nowrap;">${escHtml(fmtBytes(m.down))}</div>
                        <div style="margin-top:2px;font-family:${MONO};font-size:10px;color:#4F46E5;white-space:nowrap;">占比 ${escHtml(fmtPct(m.down, m.total))}</div>
                      </td>
                    </tr>
                  </table>
                </div>
                <div class="kpi-grid-cell" style="display:inline-block;width:49%;max-width:148px;vertical-align:top;margin-right:1%;margin-bottom:6px;">
                  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:9px;">
                    <tr>
                      <td style="padding:10px 11px;">
                        <div style="font-family:${SANS};font-size:10.5px;font-weight:600;color:#64748B;">↑ 上行流量</div>
                        <div style="margin-top:3px;font-family:${MONO};font-size:16px;font-weight:700;color:#EA580C;white-space:nowrap;">${escHtml(fmtBytes(m.up))}</div>
                        <div style="margin-top:2px;font-family:${MONO};font-size:10px;color:#EA580C;white-space:nowrap;">占比 ${escHtml(fmtPct(m.up, m.total))}</div>
                      </td>
                    </tr>
                  </table>
                </div>
                <div class="kpi-grid-cell" style="display:inline-block;width:49%;max-width:148px;vertical-align:top;margin-bottom:6px;">
                  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:9px;">
                    <tr>
                      <td style="padding:10px 11px;">
                        <div style="font-family:${SANS};font-size:10.5px;font-weight:600;color:#64748B;">活跃 / 命中</div>
                        <div style="margin-top:3px;font-family:${MONO};font-size:16px;font-weight:700;color:#0F172A;white-space:nowrap;">${m.activeDays}<span style="font-size:11.5px;font-weight:400;color:#94A3B8;">/${m.rangeDays}天</span></div>
                        <div style="margin-top:2px;font-family:${MONO};font-size:10px;color:#64748B;white-space:nowrap;">${escHtml(fmtCount(m.totalHits))} 次</div>
                      </td>
                    </tr>
                  </table>
                </div>
              </div>

              <!-- 下行/上行比例条 + 代理/直连摘要条 -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:4px;background-color:#EA580C;border-radius:999px;overflow:hidden;">
                <tr>
                  <td width="${downPctNum.toFixed(1)}%" style="height:5px;background-color:#4F46E5;font-size:0;line-height:0;">&nbsp;</td>
                  <td width="${upPctNum.toFixed(1)}%" style="height:5px;background-color:#EA580C;font-size:0;line-height:0;">&nbsp;</td>
                </tr>
              </table>
              <div style="margin-top:6px;font-family:${MONO};font-size:10.5px;color:#475569;line-height:1.5;">
                <span>
                  <span style="display:inline-block;width:7px;height:7px;border-radius:50%;background-color:#4F46E5;vertical-align:middle;margin-right:4px;"></span><span style="color:#4F46E5;font-weight:600;">↓ 下行 ${downPctNum.toFixed(1)}%</span>
                  &nbsp;&nbsp;
                  <span style="display:inline-block;width:7px;height:7px;border-radius:50%;background-color:#EA580C;vertical-align:middle;margin-right:4px;"></span><span style="color:#EA580C;font-weight:600;">↑ 上行 ${upPctNum.toFixed(1)}%</span>
                </span>
                <span class="ratio-right" style="float:right;color:#64748B;">
                  仅统计 Clash 代理 · ${(stats.proxies || []).length} 个出口节点
                </span>
                <div style="clear:both;font-size:0;line-height:0;">&nbsp;</div>
              </div>
            </td>
          </tr>

          <!-- 每日趋势柱状条 -->
          ${trendBlock}

          <!-- 预算消耗 -->
          ${budgetBlock}

          <!-- Top 5 域名 -->
          <tr>
            <td style="padding:12px 14px 0 14px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#FFFFFF;border:1px solid #E2E8F0;border-radius:10px;">
                <tr>
                  <td style="padding:12px 12px 10px 12px;">
                    ${sectionHead("流量 TOP 5 域名", topHosts.length ? `Top 5 占总流量 ${escHtml(fmtPct(topHostsSum, m.total))}` : "")}
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                      ${hostRows}
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Top 5 进程 + 出口节点分布（桌面双栏，手机自动全宽堆叠） -->
          <tr>
            <td style="padding:12px 14px 14px 14px;font-size:0;text-align:left;">
              <div class="half-col" style="display:inline-block;width:100%;max-width:298px;vertical-align:top;margin-bottom:10px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#FFFFFF;border:1px solid #E2E8F0;border-radius:10px;">
                  <tr>
                    <td style="padding:12px 12px 10px 12px;">
                      ${sectionHead("TOP 5 进程")}
                      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                        ${procRows}
                      </table>
                    </td>
                  </tr>
                </table>
              </div>
              <div class="half-col half-col--right" style="display:inline-block;width:100%;max-width:298px;vertical-align:top;margin-left:12px;margin-bottom:10px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#FFFFFF;border:1px solid #E2E8F0;border-radius:10px;">
                  <tr>
                    <td style="padding:12px 12px 10px 12px;">
                      ${sectionHead("出口节点分布")}
                      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                        ${proxyRows}
                      </table>
                    </td>
                  </tr>
                </table>
              </div>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:11px 16px;background-color:#F8FAFC;border-top:1px solid #E2E8F0;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="font-family:${SANS};font-size:10.5px;color:#64748B;">
                    <strong style="color:#334155;">流量转发台 · Traffic Ledger</strong> · 仅统计 Clash 代理订阅流量（已排除直连）
                  </td>
                  <td align="right" style="font-family:${MONO};font-size:10px;color:#94A3B8;white-space:nowrap;">
                    ${escHtml(m.periodTag)}
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/** 零依赖 SMTP 客户端：支持 SMTPS(465) / STARTTLS(587) / 明文(25) + AUTH LOGIN/PLAIN + multipart/alternative */
function sendSmtpMail({ host, port, security = "ssl", user = "", pass = "", from = "", to = "", subject = "流量报告", text = "", html = "" }) {
  return new Promise((resolve, reject) => {
    const cleanHost = String(host || "").trim();
    if (!cleanHost) return reject(new Error("请填写 SMTP 服务器地址"));
    const sec = ["ssl", "starttls", "none"].includes(security) ? security : "ssl";
    const defaultPort = sec === "ssl" ? 465 : sec === "starttls" ? 587 : 25;
    const numPort = Number(port) > 0 && Number(port) <= 65535 ? Number(port) : defaultPort;
    const cleanAddr = (s) => String(s || "").replace(/[\r\n<>]/g, "").trim();
    const toList = String(to || "").split(/[;,，\s]+/).map(cleanAddr).filter((s) => s.includes("@"));
    if (!toList.length) return reject(new Error("请填写有效的收件人邮箱"));
    const fromAddr = cleanAddr(from || user);
    if (!fromAddr || !fromAddr.includes("@")) return reject(new Error("请填写发件人邮箱或 SMTP 账号"));

    let sock = null;
    let settled = false;
    let buf = "";
    let pending = null;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      try { sock?.destroy(); } catch {}
      if (err) reject(err); else resolve(val);
    };

    const onData = (chunk) => {
      buf += chunk.toString("utf8");
      while (pending) {
        const idx = buf.indexOf("\n");
        if (idx === -1) break;
        const line = buf.slice(0, idx).replace(/\r$/, "");
        buf = buf.slice(idx + 1);
        pending.lines.push(line);
        // SMTP 多行响应形如 "250-..."，最后一行是 "250 ..."（第 4 字符为空格或行尾）
        if (/^\d{3}(?: |$)/.test(line)) {
          const cur = pending;
          pending = null;
          cur.resolve({ code: Number(line.slice(0, 3)), text: cur.lines.join("\n") });
        }
      }
    };

    const attachSocket = (s) => {
      sock = s;
      sock.setTimeout(15000, () => done(new Error("SMTP 连接超时（15s）")));
      sock.on("data", onData);
      sock.on("error", (err) => done(new Error(`SMTP 网络错误：${err.message}`)));
      sock.on("close", () => {
        if (!settled && pending) {
          const cur = pending;
          pending = null;
          cur.reject(new Error("SMTP 连接意外断开"));
        }
      });
    };

    const readResp = () => new Promise((res, rej) => {
      pending = { lines: [], resolve: res, reject: rej };
      onData(Buffer.alloc(0));
    });

    const cmd = async (line, expectCodes) => {
      if (line != null) sock.write(line + "\r\n", "utf8");
      const r = await readResp();
      const ok = Array.isArray(expectCodes) ? expectCodes.includes(r.code) : r.code === expectCodes;
      if (!ok) throw new Error(`SMTP 响应异常 (${r.code})：${r.text.split("\n").pop()}`);
      return r;
    };

    (async () => {
      const firstSock = sec === "ssl"
        ? tls.connect({ host: cleanHost, port: numPort, servername: cleanHost })
        : net.connect({ host: cleanHost, port: numPort });
      attachSocket(firstSock);

      await cmd(null, 220);
      let ehlo;
      try {
        ehlo = await cmd("EHLO traffic-dashboard.local", 250);
      } catch {
        ehlo = await cmd("HELO traffic-dashboard.local", 250);
      }

      if (sec === "starttls") {
        await cmd("STARTTLS", 220);
        sock.removeListener("data", onData);
        const tlsSock = tls.connect({ socket: sock, servername: cleanHost });
        buf = "";
        attachSocket(tlsSock);
        await new Promise((res, rej) => {
          tlsSock.once("secureConnect", res);
          tlsSock.once("error", rej);
        });
        ehlo = await cmd("EHLO traffic-dashboard.local", 250);
      }

      const authUser = String(user || "").trim();
      const authPass = String(pass || "");
      if (authUser && authPass) {
        const caps = (ehlo.text || "").toUpperCase();
        if (caps.includes("LOGIN") || !caps.includes("PLAIN")) {
          await cmd("AUTH LOGIN", 334);
          await cmd(Buffer.from(authUser, "utf8").toString("base64"), 334);
          await cmd(Buffer.from(authPass, "utf8").toString("base64"), 235);
        } else {
          const b64 = Buffer.from(`\0${authUser}\0${authPass}`, "utf8").toString("base64");
          await cmd(`AUTH PLAIN ${b64}`, 235);
        }
      }

      await cmd(`MAIL FROM:<${fromAddr}>`, 250);
      for (const rcpt of toList) {
        await cmd(`RCPT TO:<${rcpt}>`, [250, 251]);
      }
      await cmd("DATA", 354);

      const safeSubj = String(subject || "流量报告").replace(/[\r\n]+/g, " ").trim();
      const b64Subj = `=?UTF-8?B?${Buffer.from(safeSubj, "utf8").toString("base64")}?=`;
      const wrapB64 = (str) => Buffer.from(String(str || ""), "utf8").toString("base64").replace(/.{1,76}/g, "$&\r\n");
      const msgId = `<${Date.now()}.${crypto.randomBytes(6).toString("hex")}@traffic-dashboard.local>`;
      const baseHeaders = [
        `From: <${fromAddr}>`,
        `To: ${toList.map((a) => `<${a}>`).join(", ")}`,
        `Subject: ${b64Subj}`,
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: ${msgId}`,
        "MIME-Version: 1.0",
      ];

      let rawMessage = "";
      if (html) {
        const boundary = `----=_TrafficLedger_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`;
        const headers = [
          ...baseHeaders,
          `Content-Type: multipart/alternative; boundary="${boundary}"`,
        ].join("\r\n");
        const parts = [
          `--${boundary}`,
          "Content-Type: text/plain; charset=UTF-8",
          "Content-Transfer-Encoding: base64",
          "",
          wrapB64(text),
          `--${boundary}`,
          "Content-Type: text/html; charset=UTF-8",
          "Content-Transfer-Encoding: base64",
          "",
          wrapB64(html),
          `--${boundary}--`,
          "",
        ].join("\r\n");
        rawMessage = `${headers}\r\n\r\n${parts}.\r\n`;
      } else {
        const headers = [
          ...baseHeaders,
          "Content-Type: text/plain; charset=UTF-8",
          "Content-Transfer-Encoding: base64",
        ].join("\r\n");
        rawMessage = `${headers}\r\n\r\n${wrapB64(text)}.\r\n`;
      }

      sock.write(rawMessage, "utf8");
      await cmd(null, 250);
      try { await cmd("QUIT", [221, 250]); } catch {}
      done(null, { ok: true });
    })().catch((err) => done(err));
  });
}

async function pushReport() {
  const cfg = readReports();
  const kind = cfg.days === 7 ? "weekly" : "monthly";
  const stats = buildStats({ range: cfg.days === 7 ? "7" : "30", day: "all", exit: "proxied" });
  const budget = buildBudgetDetail();
  const title = cfg.title || "流量报告";
  const text = reportMarkdown(kind, stats, budget, title);
  const html = reportHtml(kind, stats, budget, title);
  const targets = cfg.targets || [];
  const results = [];
  for (const t of targets) {
    try {
      const type = String(t.type || "");
      if (type === "webhook") {
        const r = await fetch(t.url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
          signal: AbortSignal.timeout(15000),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 120)}`);
      } else if (type === "telegram") {
        const token = String(t.token || ""), chat = String(t.chat || "");
        const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chat, text }),
          signal: AbortSignal.timeout(15000),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 120)}`);
      } else if (type === "bark") {
        const r = await fetch(`${String(t.url || "").replace(/\/$/, "")}/${encodeURIComponent(title)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body: text, title }),
          signal: AbortSignal.timeout(15000),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 120)}`);
      } else if (type === "email") {
        await sendSmtpMail({
          host: t.host,
          port: t.port,
          security: t.security || "ssl",
          user: t.user,
          pass: t.pass,
          from: t.from,
          to: t.to,
          subject: title,
          text,
          html,
        });
      }
      results.push({ type, ok: true });
    } catch (e) {
      results.push({ type, ok: false, error: e.message });
    }
  }
  return { ok: results.every((r) => r.ok), results, text, html };
}

function captureBodyFile(id, kind) {
  const safe = String(id).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "unknown";
  return path.join(CAPTURE_BODIES, `${safe}-${kind === "req" ? "req" : "resp"}.bin`);
}

function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error("正文过大"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function listCaptureFlows(filters = {}) {
  const { q = "", method = "", status = "", host = "", proc = "",
    minSize = "", maxSize = "", minDuration = "", maxDuration = "",
    errorsOnly = false, hideStatic = false, starred = false, includeWs = true,
    limit = "", offset = "" } = filters;
  const where = [];
  const args = [];
  if (q) {
    where.push("(host LIKE ? OR path LIKE ? OR url LIKE ? OR proc LIKE ?)");
    const like = `%${q}%`;
    args.push(like, like, like, like);
  }
  if (method) {
    const m = String(method).toUpperCase();
    if (m === "SSE") where.push("(ws_kind = 'SSE' OR method = 'SSE')");
    else { where.push("method = ?"); args.push(m); }
  }
  const s = String(status || "");
  if (/^[1-5]xx$/i.test(s)) {
    const base = Number(s[0]) * 100;
    where.push("status BETWEEN ? AND ?"); args.push(base, base + 99);
  } else if (Number(s)) { where.push("status = ?"); args.push(Number(s)); }
  if (host) { where.push("host LIKE ?"); args.push(`%${host}%`); }
  if (proc) { where.push("proc LIKE ?"); args.push(`%${proc}%`); }
  if (minSize !== "" && minSize != null) { where.push("resp_size >= ?"); args.push(Number(minSize) || 0); }
  if (maxSize !== "" && maxSize != null) { where.push("resp_size <= ?"); args.push(Number(maxSize) || 0); }
  if (minDuration !== "" && minDuration != null) { where.push("duration >= ?"); args.push(Number(minDuration) || 0); }
  if (maxDuration !== "" && maxDuration != null) { where.push("duration <= ?"); args.push(Number(maxDuration) || 0); }
  if (errorsOnly) where.push("status >= 400");
  if (hideStatic) {
    where.push("(content_type IS NULL OR (content_type NOT LIKE '%javascript%' AND content_type NOT LIKE '%text/css%' AND content_type NOT LIKE '%image/%' AND content_type NOT LIKE '%font/%' AND content_type NOT LIKE '%application/wasm%'))");
  }
  if (starred) where.push("starred = 1");
  if (!includeWs) where.push("(ws_kind IS NULL OR ws_kind = '')");
  const sqlWhere = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = db.prepare(`SELECT COUNT(*) AS n FROM capture_flow ${sqlWhere}`).get(...args).n;
  const lim = Math.min(Math.max(Number(limit) || 100, 1), 1000);
  const off = Math.max(Number(offset) || 0, 0);
  const rows = db.prepare(
    `SELECT id, ts, method, scheme, host, port, path, url, status,
            content_type AS contentType, req_size AS reqSize, resp_size AS respSize,
            duration, client, proc, proc_path AS procPath,
            req_body_full AS reqBodyFull, resp_body_full AS respBodyFull,
            starred, ws_kind AS wsKind, ws_direction AS wsDirection, ws_opcode AS wsOpcode
     FROM capture_flow ${sqlWhere} ORDER BY ts DESC LIMIT ? OFFSET ?`
  ).all(...args, lim, off);
  return { total, rows, limit: lim, offset: off };
}

function parseHeaderPairs(raw) {
  try {
    const obj = JSON.parse(raw || "{}");
    return Object.entries(obj).map(([name, value]) => ({ name, value: String(value) }));
  } catch {
    return [];
  }
}

function headersMime(raw) {
  const hit = parseHeaderPairs(raw).find((h) => h.name.toLowerCase() === "content-type");
  return hit ? hit.value : "application/octet-stream";
}

async function captureStatus() {
  const bin = capture.running ? capture.mitmdump : await resolveMitmdump();
  const count = db.prepare("SELECT COUNT(*) AS n FROM capture_flow").get().n;
  return {
    installed: Boolean(bin),
    version: capture.version || "",
    python: (await resolvePython()).exe,
    running: capture.running,
    paused: Boolean(capture.paused),
    startedAt: capture.startedAt,
    port: CAPTURE_PORT,
    proxy: { enabled: capture.proxy.enabled, server: capture.proxy.enabled ? `127.0.0.1:${CAPTURE_PORT}` : "" },
    cert: { exists: fs.existsSync(CAPTURE_CERT), installed: fs.existsSync(CERT_MARK_FILE), path: CAPTURE_CERT },
    install: capture.install,
    log: capture.log.slice(-40),
    count,
  };
}

function buildStats({ range, day, q, exit, ruleType }) {
  const today = dayStr(Date.now());
  const rangeNum = Number(range);
  const rangeMode = range === "all" ? "all"
    : [7, 30, 90, 365].includes(rangeNum) ? rangeNum : 7;
  const w = [];
  const a = [];
  // 顶部日期：空 = 今天（与其它页面一致），"all" = 跨天，其余为具体日期
  const singleDay = day === "all" ? "" : (day || today);
  let effectiveScope = "";

  if (singleDay) {
    w.push("day = ?");
    a.push(singleDay);
    effectiveScope = singleDay;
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
  if (singleDay) {
    const startMs = new Date(singleDay + "T00:00:00").getTime();
    if (!Number.isNaN(startMs)) {
      minStart = Math.floor(startMs / 60000);
      minEnd = minStart + 1440;
      hourLabel = singleDay;
    }
  } else {
    const todayStartMs = new Date(today + "T00:00:00").getTime();
    if (rangeMode === "all") {
      minStart = 0;
      hourLabel = "全部记录";
    } else {
      minStart = Math.floor((todayStartMs - (rangeMode - 1) * 86400000) / 60000);
      hourLabel = `近 ${rangeMode} 天`;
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

  // 长周期（>30 天）改用 traffic_daily 聚合，timeline 仅保留 48 小时不可靠
  const longRange = rangeMode === "all" || rangeMode > 30;
  const dailyAgg = days.map((r) => {
    const ts = new Date(r.day + "T12:00:00").getTime();
    const weekday = new Date(ts).getDay();
    return {
      day: r.day,
      total: (r.up || 0) + (r.down || 0),
      up: r.up || 0,
      down: r.down || 0,
      hits: r.hits || 0,
      isWeekend: weekday === 0 || weekday === 6,
      weekday,
    };
  });
  const weekdayAgg = { weekday: 0, weekend: 0, weekdayHits: 0, weekendHits: 0 };
  for (const d of dailyAgg) {
    if (d.isWeekend) {
      weekdayAgg.weekend += d.total;
      weekdayAgg.weekendHits += d.hits;
    } else {
      weekdayAgg.weekday += d.total;
      weekdayAgg.weekdayHits += d.hits;
    }
  }
  // 同比：把当前区间整体往前平移一年，用 traffic_daily 对比
  const yoy = { current: up + down, previous: 0, pct: 0 };
  if (!singleDay && rangeMode !== "all" && days.length) {
    const first = days[0].day;
    const last = days[days.length - 1].day;
    const shiftYear = (ds) => {
      const d = new Date(ds + "T12:00:00");
      if (Number.isNaN(d.getTime())) return ds;
      d.setFullYear(d.getFullYear() - 1);
      return dayStr(d.getTime());
    };
    const prevFirst = shiftYear(first);
    const prevLast = shiftYear(last);
    const prevRows = db
      .prepare(`SELECT COALESCE(SUM(up),0) AS up, COALESCE(SUM(down),0) AS down
                FROM traffic_daily WHERE day BETWEEN ? AND ? ${q ? "AND (proc LIKE ? OR host LIKE ? OR proxy LIKE ? OR rule LIKE ? OR rule_payload LIKE ?)" : ""}`)
      .all(prevFirst, prevLast, ...(q ? Array(5).fill("%" + q + "%") : []));
    for (const r of prevRows) yoy.previous += (r.up || 0) + (r.down || 0);
    if (yoy.previous > 0) yoy.pct = ((yoy.current - yoy.previous) / yoy.previous) * 100;
  }

  return {
    scope: effectiveScope,
    range: rangeMode,
    day: singleDay || "all",
    today,
    hourLabel,
    totals: { up, down, total: up + down, days: days.length },
    days,
    hours,
    heatmap,
    longRange,
    dailyAgg,
    weekdayAgg,
    yoy,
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
const CUSTOM_RULES_FILE = path.join(DATA_DIR, "custom-rules.json");

function readCustomRules() {
  try {
    const arr = JSON.parse(fs.readFileSync(CUSTOM_RULES_FILE, "utf8"));
    return Array.isArray(arr) ? arr.filter((x) => x && typeof x.rule === "string") : [];
  } catch { return []; }
}

function writeCustomRules(list) {
  try { fs.writeFileSync(CUSTOM_RULES_FILE, JSON.stringify(list, null, 2), "utf8"); } catch { /* ignore */ }
}

function recordCustomRule(action, rule, position = "top") {
  const key = ruleCompareKey(rule);
  const list = readCustomRules().filter((x) => ruleCompareKey(x.rule) !== key);
  if (action === "add") list.push({ rule, position: position === "before-match" ? "before-match" : "top" });
  writeCustomRules(list);
}

async function reapplyCustomRules() {
  if (IS_SERVER) return;
  const list = readCustomRules();
  if (!list.length || !fs.existsSync(RUNTIME_CFG)) return;
  let cfg = fs.readFileSync(RUNTIME_CFG, "utf8");
  let added = 0;
  for (const item of list) {
    try {
      const next = modifyRulesYaml(cfg, "add", item.rule, { position: item.position || "top" });
      if (next !== cfg) { cfg = next; added += 1; }
    } catch { /* 已存在或格式不匹配则跳过 */ }
  }
  if (!added) return;
  fs.writeFileSync(RUNTIME_CFG + ".tmp", cfg, "utf8");
  fs.renameSync(RUNTIME_CFG + ".tmp", RUNTIME_CFG);
  await apiWrite("PUT", "/configs?force=true", { payload: cfg });
  logEvent("system", `已自动恢复 ${added} 条持久化分流规则`);
}

function normalizeDomainRulePayload(raw) {
  let s = String(raw || "").trim();
  if (/^[a-z]+:\/\//i.test(s) || s.includes("/")) {
    s = s.replace(/^[a-z]+:\/\//i, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "");
  }
  return s.replace(/\.+$/, "").trim();
}

function validateRuleText(rule, action) {
  const s = String(rule || "").trim();
  if (!s || s.length > 300 || /[\r\n]/.test(s)) throw new Error("规则内容为空或过长");
  const parts = s.split(",").map((x) => x.trim());
  if (parts.length < 3) throw new Error("规则格式应为「类型,匹配内容,出口」");
  const type = parts[0].toUpperCase();
  if (!/^[A-Z0-9-]+$/.test(type)) throw new Error("规则类型不合法");
  parts[0] = type;
  if (action === "add" && /^(DOMAIN|DOMAIN-SUFFIX|DOMAIN-KEYWORD)$/.test(type)) {
    parts[1] = normalizeDomainRulePayload(parts[1]);
  }
  if (!parts[1] || !parts[2]) throw new Error("匹配内容和出口不能为空");
  if (action === "add" && type === "MATCH") throw new Error("MATCH 是终结规则，不能新增");
  return parts.join(",");
}

function ruleCompareKey(v) {
  const p = String(v || "").split(",").map((x) => x.trim());
  return [(p[0] || "").toUpperCase().replace(/-/g, ""), p[1] || "", p[2] || ""].join(",");
}

/** 在 YAML 文本中增删 rules 块里的一条规则（保持原文格式，不整体重排） */
function modifyRulesYaml(text, action, rule, opts = {}) {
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

  const targetKey = ruleCompareKey(rule);
  if (action === "delete") {
    // 内核 /rules 返回的类型是 ProcessName / IPCIDR 这类写法，与配置里的
    // PROCESS-NAME / IP-CIDR 不同，比对时统一大小写并去掉连字符
    const hit = items.find((it) => ruleCompareKey(it.v) === targetKey);
    if (!hit) throw new Error("规则不存在或已被修改");
    lines.splice(hit.i, 1);
    return lines.join("\n");
  }

  if (items.some((it) => ruleCompareKey(it.v) === targetKey)) {
    throw new Error("该规则已存在，无需重复添加");
  }

  const indent = items.length ? (lines[items[0].i].match(/^(\s*)-/) || ["", ""])[1] : "";
  const safe = /[#'"]/.test(rule) ? "'" + rule.replace(/'/g, "''") + "'" : rule;
  const line = indent + "- " + safe;
  const position = opts.position === "before-match" ? "before-match" : "top";
  if (position === "top") {
    const firstItem = items[0];
    if (firstItem) lines.splice(firstItem.i, 0, line);
    else lines.splice(start + 1, 0, line);
  } else {
    const matchItem = items.find((it) => /^MATCH\b/i.test(it.v));
    if (matchItem) lines.splice(matchItem.i, 0, line);
    else if (items.length) lines.splice(items[items.length - 1].i + 1, 0, line);
    else lines.splice(start + 1, 0, line);
  }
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

/* ══════════════════════════ iKuuu 每日签到 ══════════════════════════
 * 订阅链接只有流量信息，拿不到登录态；签到需要用户浏览器登录后导入 Cookie。
 * saved cookie 仅落盘在 checkin.json（本机），请求时带 Cookie POST /user/checkin。
 * 触发方式：打开「流量余额」视图时前端调用 /api/checkin?auto=1，当天已成功则跳过。
 */
const IKUUU_DOMAINS = ["https://ikuuu.top", "https://ikuuu.pw", "https://ikuuu.me", "https://ikuuu.one", "https://ikuuu.win", "https://ikuuu.fyi"];
const IKUUU_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

function readCheckin() {
  try {
    const o = JSON.parse(fs.readFileSync(CHECKIN_FILE, "utf8"));
    return o && typeof o === "object" ? o : {};
  } catch { return {}; }
}

function writeCheckin(obj) {
  fs.writeFileSync(CHECKIN_FILE, JSON.stringify(obj, null, 2), "utf8");
}

function localDateKey(ts = Date.now()) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function iKuuuCandidateDomains(preferred) {
  // 已知可用域名优先（上次签到成功的域名），其次是订阅地址里的域名，最后是候选域名。
  const bases = [];
  const push = (b) => { const v = String(b || "").trim().replace(/\/+$/, ""); if (v && !bases.includes(v)) bases.push(v); };
  push(preferred);
  try {
    const sub = readSubscription();
    if (sub.url) {
      const host = new URL(sub.url).hostname.replace(/^www\./, "");
      const m = host.match(/ikuuu\.[a-z.]+/i);
      if (m) push("https://" + m[0].toLowerCase());
    }
  } catch { /* ignore */ }
  for (const b of IKUUU_DOMAINS) push(b);
  return bases;
}

function isAlreadySignedText(s) {
  return /已.{0,4}(签|签到)|签到.{0,4}过|already|checked[\s-]?in|重复签到/i.test(s || "");
}

// 规范化粘贴进来的 Cookie：去掉换行/多余空格，保留 name=value 结构。
function normalizeCookie(raw) {
  return String(raw || "")
    .replace(/[\r\n\t]+/g, " ")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s && s.includes("="))
    .join("; ");
}

// iKuuu 登录态真正需要的字段（界面按这个顺序拆成输入框）
const IKUUU_COOKIE_FIELDS = [
  { name: "email", label: "邮箱", required: false, hint: "登录邮箱，可留空" },
  { name: "uid", label: "uid", required: true, hint: "用户 ID" },
  { name: "key", label: "key", required: true, hint: "登录密钥（敏感）", secret: true },
  { name: "ip", label: "ip", required: true, hint: "登录时记录的 IP" },
  { name: "expire_in", label: "expire_in", required: true, hint: "过期时间戳，缺它会一直跳登录页" },
  { name: "PHPSESSID", label: "PHPSESSID", required: false, hint: "会话 ID，可留空", secret: true },
  { name: "session_version", label: "session_version", required: false, hint: "通常为 0" },
];

// 把 Cookie 字符串拆成 { email, uid, key, ... , extra }，未知的键归到 extra。
function parseCookieFields(raw) {
  const out = {};
  const extra = [];
  const known = new Set(IKUUU_COOKIE_FIELDS.map((f) => f.name.toLowerCase()));
  for (const part of String(raw || "").split(";")) {
    const s = part.trim();
    const i = s.indexOf("=");
    if (i <= 0) continue;
    const name = s.slice(0, i).trim();
    const value = s.slice(i + 1).trim();
    if (known.has(name.toLowerCase())) {
      const canonical = IKUUU_COOKIE_FIELDS.find((f) => f.name.toLowerCase() === name.toLowerCase()).name;
      out[canonical] = value;
    } else {
      extra.push(name + "=" + value);
    }
  }
  if (extra.length) out.__extra = extra.join("; ");
  return out;
}

// 前端提交的是多个输入框，这里拼回标准 Cookie 串。
function buildCookieFromFields(fields) {
  const parts = [];
  for (const f of IKUUU_COOKIE_FIELDS) {
    const v = fields && fields[f.name] != null ? String(fields[f.name]).trim() : "";
    if (v) parts.push(f.name + "=" + v);
  }
  const extra = fields && fields.__extra ? normalizeCookie(fields.__extra) : "";
  if (extra) parts.push(extra);
  return parts.join("; ");
}

// 判断这段 Cookie 是否真的处于登录态。返回 { authed, status, hint }
async function probeIkuuuCookie(cookie) {
  const ck = normalizeCookie(cookie);
  if (!ck) return { authed: false, hint: "Cookie 为空" };
  // iKuuu 的登录态靠 expire_in + key + uid 三项；缺 expire_in 时 /user 会 302 到登录页。
  const missing = ["uid", "key", "ip", "expire_in"].filter((n) => !new RegExp(`(^|;\\s*)${n}=`, "i").test(ck));
  let preferred = null;
  try { preferred = readCheckin().lastDomain || null; } catch { /* ignore */ }
  const notes = [];
  let sawLoginRedirect = false;
  // 每个域名最多试 2 次：第一次失败多为网络抖动（DNS/ECONNRESET），不该直接判未登录。
  for (const base of iKuuuCandidateDomains(preferred)) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(base + "/user", {
          headers: { Cookie: ck, "User-Agent": IKUUU_UA, Accept: "text/html,*/*" },
          redirect: "manual",
          signal: AbortSignal.timeout(8000),
        });
        const loc = res.headers.get("location") || "";
        if (res.status >= 300 && res.status < 400) {
          sawLoginRedirect = true;
          notes.push(base + " 跳转 " + (loc || "未知地址"));
          break; // 这个域名明确要求登录，不必重试
        }
        if (res.status !== 200) {
          notes.push(base + " HTTP " + res.status);
          if (res.status >= 500) { await sleep(400); continue; }
          break;
        }
        const html = await res.text();
        // 拿到的是「最新域名」导航页，说明该域名不承载用户中心。
        if (/iKuuuVPN最新域名/.test(html)) {
          notes.push(base + " 是域名导航页");
          break;
        }
        return { authed: true, status: 200, domain: base, missing };
      } catch (e) {
        notes.push(base + " " + (e.message || "网络错误"));
        if (attempt === 0) await sleep(400);
      }
    }
  }
  const hints = [];
  if (notes.length) hints.push(notes.slice(0, 3).join("；"));
  if (missing.length) hints.push("缺少 " + missing.join(" / ") + "，请复制浏览器里完整的 Cookie（需要 expire_in）");
  else if (!sawLoginRedirect && notes.length) hints.unshift("网络暂时不通，未能完成校验");
  return { authed: false, status: 0, hint: hints.join("；"), missing, transient: !sawLoginRedirect && !missing.length };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isLoginRequiredText(s) {
  return /未登录|请先登录|登录已过期|登录失效|重新登录|unauthori[sz]ed|not\s+login|login\s+required|session\s+expired/i.test(s || "");
}

// 分类签到接口的真实响应。不再根据 /user 的 302 直接判「过期」。
// 返回 { state: 'success'|'already'|'expired'|'failed'|'unknown', msg, ret }
function classifyCheckinResponse(resp, text) {
  const status = resp.status;
  const loc = resp.headers.get("location") || "";
  const plain = String(text || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
  let data = null;
  try { data = JSON.parse(text); } catch { /* 支持纯文本响应 */ }

  // 已签到优先：即便伴随 302 或 ret=0，也算当天已完成
  if (data && (isAlreadySignedText(data.msg || "") || /already|checked|repeat/i.test(String(data.ret || "")))) {
    return { state: "already", msg: data.msg || "今日已签到", ret: data.ret ?? 0 };
  }
  if (isAlreadySignedText(plain)) return { state: "already", msg: plain, ret: data ? data.ret ?? 0 : 0 };
  if (data && (data.ret === 1 || data.ret === true || data.code === 200 || data.success === true)) {
    return { state: "success", msg: data.msg || data.message || "签到成功", ret: data.ret ?? null };
  }
  if (status >= 200 && status < 300 && data && (data.ret === 0 || data.ret === false)) {
    if (isLoginRequiredText(data.msg || "")) return { state: "expired", msg: data.msg || "登录已过期" };
    return { state: "failed", msg: data.msg || "签到失败", ret: data.ret };
  }
  if (status === 401 || status === 403 || isLoginRequiredText(plain)) {
    return { state: "expired", msg: plain || "登录已过期，请重新导入 Cookie" };
  }
  if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
    if (/\/auth\/login|\/login/i.test(loc)) {
      return { state: "redirect-login", msg: "该域名要求登录（" + loc + "），继续尝试其他域名" };
    }
    return { state: "failed", msg: "签到接口发生跳转：" + (loc || "未知地址") };
  }
  if (data) return { state: "failed", msg: data.msg || data.message || `签到失败（HTTP ${status}）`, ret: data.ret ?? null };
  if (plain) return { state: "failed", msg: `签到接口返回（HTTP ${status}）：${plain}` };
  return { state: "failed", msg: `签到接口返回空响应（HTTP ${status}）` };
}

async function doIkuuuCheckin(force = false) {
  const cfg = readCheckin();
  const today = localDateKey();
  if (!force && (cfg.lastSuccessDay === today || cfg.manualDay === today)) {
    return { ok: true, skipped: true, reason: "今日已签到", last: cfg.lastResult, at: cfg.lastAt || null };
  }
  const cookie = normalizeCookie(cfg.cookie);
  if (!cookie) return { ok: false, error: "尚未导入 iKuuu Cookie" };

  // 先用 /user 找到真正承载用户中心的域名并确认登录态；
  // 域名导航页（如 ikuuu.me）签到时只会返回 405，不该被算作「过期」。
  const probe = await probeIkuuuCookie(cookie);
  if (!probe.authed) {
    const out = {
      ok: false,
      error: "Cookie 未通过登录校验：" + (probe.hint || "未知原因") + "。若你已手动签到，可点「我已在网站签到」",
      needRelogin: true,
      at: Date.now(),
    };
    const next = { ...cfg, cookie, cookieProbe: { authed: false, hint: probe.hint || "", at: Date.now() }, lastResult: { ok: false, msg: out.error }, lastAt: out.at };
    writeCheckin(next);
    return out;
  }

  const bases = [probe.domain, ...iKuuuCandidateDomains().filter((b) => b !== probe.domain)];
  const lastErrors = [];
  let out = null;

  for (const base of bases) {
    try {
      const headers = {
        "Cookie": cookie,
        "User-Agent": IKUUU_UA,
        "Accept": "application/json, text/javascript, */*; q=0.01",
        "X-Requested-With": "XMLHttpRequest",
        "Referer": base + "/user",
        "Origin": base,
      };
      const resp = await fetch(base + "/user/checkin", {
        method: "POST", headers, redirect: "manual", signal: AbortSignal.timeout(8000),
      });
      const text = await resp.text();
      const result = classifyCheckinResponse(resp, text);
      if (result.state === "success" || result.state === "already") {
        out = {
          ok: true,
          already: result.state === "already",
          msg: result.msg,
          ret: result.ret,
          domain: base,
          at: Date.now(),
        };
        break;
      }
      if (result.state !== "redirect-login") {
        lastErrors.push(base.replace(/^https:\/\//, "") + ": " + result.msg);
      }
    } catch (e) {
      lastErrors.push(base.replace(/^https:\/\//, "") + ": " + (e.name === "TimeoutError" ? "请求超时（8s）" : e.message));
    }
  }

  if (!out) {
    out = {
      ok: false,
      error: (lastErrors.join("；") || "签到接口没有返回成功结果") + "。若你已在网站手动签到，可点「我已在网站签到」",
      at: Date.now(),
    };
  }

  // 落盘状态（只保存摘要，不把完整响应写死）
  const next = {
    ...cfg,
    cookie,
    lastResult: { ok: out.ok, msg: out.msg || out.error, ret: out.ret ?? null },
    lastAt: out.at,
    lastDomain: out.domain || probe.domain || null,
  };
  if (out.ok) next.lastSuccessDay = today;
  writeCheckin(next);
  return out;
}

/* ══════════════════════════ 流量预算 ══════════════════════════
 * 用户自设的日 / 月流量配额（字节），落盘在 budget.json。
 * 只做「用了多少 / 配额的百分之几」的呈现与超限高亮，不阻断任何流量。
 */

const BUDGET_FILE = path.join(DATA_DIR, "budget.json");
const BUDGET_MAX = 1024 ** 4; // 1 TB 上限，防止误填把进度条压成 0

function readBudget() {
  try {
    const j = JSON.parse(fs.readFileSync(BUDGET_FILE, "utf8"));
    const num = (v) => {
      const n = Math.floor(Number(v));
      return Number.isFinite(n) && n > 0 ? Math.min(n, BUDGET_MAX) : 0;
    };
    return {
      day: num(j.day), month: num(j.month), warn: num(j.warn) || 80,
      limits: Array.isArray(j.limits) ? j.limits.slice(0, 50) : [],
    };
  } catch {
    return { day: 0, month: 0, warn: 80, limits: [] };
  }
}

function writeBudget(obj) {
  const warn = Math.min(100, Math.max(1, Math.floor(Number(obj.warn) || 80)));
  const saved = {
    day: Math.min(BUDGET_MAX, Math.max(0, Math.floor(Number(obj.day) || 0))),
    month: Math.min(BUDGET_MAX, Math.max(0, Math.floor(Number(obj.month) || 0))),
    warn,
    limits: (Array.isArray(obj.limits) ? obj.limits : []).slice(0, 50).map((x) => ({
      type: x.type === "host" ? "host" : "proc",
      key: String(x.key || "").trim().slice(0, 200),
      limit: Math.min(BUDGET_MAX, Math.max(0, Math.floor(Number(x.limit) || 0))),
    })).filter((x) => x.key && x.limit > 0),
  };
  fs.writeFileSync(BUDGET_FILE, JSON.stringify(saved, null, 2), "utf8");
  return saved;
}

/** 代理口径：排除直连与拦截（机场配额只消耗代理流量） */
const PROXIED_SQL = "proxy IS NOT NULL AND proxy <> '' AND proxy NOT IN ('DIRECT','REJECT')";

/** 当日 / 当月已用（代理流量口径） */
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
    dayUsed: q(`day = ? AND ${PROXIED_SQL}`, [today]),
    monthUsed: q(`substr(day,1,7) = ? AND ${PROXIED_SQL}`, [month]),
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

const HANAMI_FILE = path.join(DATA_DIR, "hanami.json");
const HANAMI_INTERVALS = [15, 30, 60, 300, 900, 3600];

function readHanamiCfg() {
  try {
    const j = JSON.parse(fs.readFileSync(HANAMI_FILE, "utf8"));
    return {
      enabled: Boolean(j.enabled),
      url: String(j.url || "").trim(),
      token: String(j.token || "").trim(),
      serverUrl: String(j.serverUrl || "").trim(),
      serverToken: String(j.serverToken || "").trim(),
      id: String(j.id || "traffic-ledger").trim() || "traffic-ledger",
      name: String(j.name || "本机 Clash 代理流量").trim() || "本机 Clash 代理流量",
      interval: HANAMI_INTERVALS.includes(Number(j.interval)) ? Number(j.interval) : 60,
    };
  } catch {
    return { enabled: false, url: "", token: "", serverUrl: "", serverToken: "", id: "traffic-ledger", name: "本机 Clash 代理流量", interval: 60 };
  }
}

function writeHanamiCfg(obj) {
  const prev = readHanamiCfg();
  const id = String(obj.id || prev.id || "traffic-ledger").trim().toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 40) || "traffic-ledger";
  const interval = HANAMI_INTERVALS.includes(Number(obj.interval)) ? Number(obj.interval) : prev.interval;
  const saved = {
    enabled: Boolean(obj.enabled),
    url: String(obj.url ?? prev.url ?? "").trim().slice(0, 500),
    token: obj.token === undefined ? prev.token : String(obj.token || "").trim().slice(0, 300),
    serverUrl: String(obj.serverUrl ?? prev.serverUrl ?? "").trim().slice(0, 500),
    serverToken: obj.serverToken === undefined ? prev.serverToken : String(obj.serverToken || "").trim().slice(0, 300),
    id,
    name: String(obj.name ?? prev.name ?? "本机 Clash 代理流量").trim().slice(0, 40) || "本机 Clash 代理流量",
    interval,
  };
  fs.writeFileSync(HANAMI_FILE, JSON.stringify(saved, null, 2), "utf8");
  return saved;
}

function buildHanamiSnapshot(cfg = readHanamiCfg()) {
  const today = dayStr(Date.now());
  const todayStats = buildStats({ range: "7", day: today, exit: "proxied" });
  const budget = buildBudgetDetail(today);
  const proxiedActive = (state.conns || []).filter((c) => c.proxy && c.proxy !== "DIRECT" && c.proxy !== "REJECT");
  const proxiedDownRate = Math.round(Number(rate.down) || 0);
  const proxiedUpRate = Math.round(Number(rate.up) || 0);
  const todayTotal = Number(todayStats.totals?.total) || 0;
  const monthUsed = Number(budget.month?.used) || 0;
  const toMb = (b) => Number((Number(b || 0) / 1048576).toFixed(2));
  const dayPct = budget.day?.limit ? Number(((budget.day.pct || 0) * 100).toFixed(1)) : 0;
  const monthPct = budget.month?.limit ? Number(((budget.month.pct || 0) * 100).toFixed(1)) : 0;

  let status = "ok";
  if (!state.online) status = "degraded";
  if (budget.day?.level === "over" || budget.month?.level === "over") status = "degraded";

  const curNode = state.node || "—";
  const msg = !state.online
    ? `Clash 内核未连接 · 今日代理 ${fmtBytes(todayTotal)}`
    : `今日代理 ${fmtBytes(todayTotal)} · 实时 ↓${fmtBytes(proxiedDownRate)}/s ↑${fmtBytes(proxiedUpRate)}/s · 节点 ${curNode}`;

  return {
    id: cfg.id,
    name: cfg.name,
    interval: cfg.interval,
    version: 1,
    status,
    message: msg.slice(0, 240),
    metrics: {
      proxy_down_rate_bps: proxiedDownRate,
      proxy_up_rate_bps: proxiedUpRate,
      proxy_today_mb: toMb(todayTotal),
      proxy_month_mb: toMb(monthUsed),
      proxy_active_conns: proxiedActive.length,
      proxy_budget_day_pct: dayPct,
      proxy_budget_month_pct: monthPct,
    },
    data: {
      today,
      node: curNode,
      online: Boolean(state.online),
      topHosts: (todayStats.hosts || []).slice(0, 5).map((h) => ({
        host: h.host, up: h.up || 0, down: h.down || 0, total: (h.up || 0) + (h.down || 0),
      })),
      topProcs: (todayStats.procs || []).slice(0, 5).map((p) => ({
        proc: p.proc, up: p.up || 0, down: p.down || 0, hits: p.hits || 0,
      })),
      proxies: (todayStats.proxies || []).slice(0, 5).map((x) => ({
        name: x.name, up: x.up || 0, down: x.down || 0,
      })),
      budget: {
        dayUsed: budget.day?.used || 0,
        dayLimit: budget.day?.limit || 0,
        monthUsed,
        monthLimit: budget.month?.limit || 0,
      },
      reportedAt: new Date().toISOString(),
    },
  };
}

let hanamiBusy = false;
async function pushToHanami() {
  if (hanamiBusy) return { ok: false, skipped: true };
  const cfg = readHanamiCfg();
  if (!cfg.url || !cfg.token) throw new Error("请先配置 Hanami 地址和推送令牌");
  hanamiBusy = true;
  try {
    const body = buildHanamiSnapshot(cfg);
    const resp = await fetch(cfg.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const text = await resp.text();
    let parsed = {};
    try { parsed = JSON.parse(text); } catch { /* ignore */ }
    if (!resp.ok) throw new Error(parsed.error || `HTTP ${resp.status}`);
    return { ok: true, result: parsed };
  } finally {
    hanamiBusy = false;
  }
}

let serverInitialSynced = false;
let lastFullServerSync = 0;
let serverSyncBusy = false;
async function pushToServer(cfg = readHanamiCfg()) {
  if (IS_SERVER || !cfg.serverUrl || !cfg.serverToken || serverSyncBusy) return { ok: false, skipped: true };
  serverSyncBusy = true;
  try {
    const now = Date.now();
    const today = dayStr(now);
    const includeHistory = !serverInitialSynced;
    const includeFull = includeHistory || now - lastFullServerSync >= 60000;
    const payload = {
      ts: now,
      online: Boolean(state.online),
      version: state.version || "",
      lastError: state.lastError || null,
      node: state.node || "",
      groups: state.groups || [],
      downRate: Math.round(Number(rate.down) || 0),
      upRate: Math.round(Number(rate.up) || 0),
      session: { ...session },
      kernelUp: state.kernelUp || 0,
      kernelDown: state.kernelDown || 0,
      conns: (state.conns || []).slice(0, includeFull ? 300 : 120),
    };
    if (includeFull) {
      payload.trafficDaily = includeHistory
        ? db.prepare("SELECT day, proc, host, proxy, rule, rule_payload, network, up, down, hits, first_seen, last_seen FROM traffic_daily").all()
        : db.prepare("SELECT day, proc, host, proxy, rule, rule_payload, network, up, down, hits, first_seen, last_seen FROM traffic_daily WHERE day = ?").all(today);
      const startMin = Math.floor(new Date(today + "T00:00:00").getTime() / 60000);
      payload.timeline = includeHistory
        ? db.prepare("SELECT minute, up, down FROM timeline ORDER BY minute DESC LIMIT 20000").all()
        : db.prepare("SELECT minute, up, down FROM timeline WHERE minute >= ?").all(startMin);
      payload.kernelDays = includeHistory
        ? db.prepare("SELECT day, up, down FROM kernel_day").all()
        : db.prepare("SELECT day, up, down FROM kernel_day WHERE day = ?").all(today);
      payload.connLog = db.prepare("SELECT id, day, proc, proc_path, host, dest_ip, dest_port, network, type, proxy, chains, rule, rule_payload, start, first_seen, last_seen, up, down FROM conn_log WHERE day = ? ORDER BY last_seen DESC LIMIT 120").all(today);
      payload.events = db.prepare("SELECT ts, kind, message, detail FROM events ORDER BY ts DESC LIMIT 30").all();
    }

    const gzBody = zlib.gzipSync(JSON.stringify(payload));
    const resp = await fetch(cfg.serverUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Encoding": "gzip",
        Authorization: `Bearer ${cfg.serverToken}`,
      },
      body: gzBody,
      signal: AbortSignal.timeout(includeHistory ? 60000 : 30000),
    });
    const text = await resp.text().catch(() => "");
    if (!resp.ok) throw new Error(text ? `HTTP ${resp.status}: ${text.slice(0, 120)}` : `HTTP ${resp.status}`);
    if (includeHistory) serverInitialSynced = true;
    if (includeFull) lastFullServerSync = Date.now();
    return { ok: true };
  } finally {
    serverSyncBusy = false;
  }
}

const REPORTS_FILE = path.join(DATA_DIR, "reports.json");

function parseReportHour(v) {
  if (v === "" || v === null || v === undefined) return 9;
  const n = Number(v);
  if (!Number.isFinite(n)) return 9;
  return Math.min(Math.max(Math.trunc(n), 0), 23);
}

function parseReportWeekDay(v) {
  if (v === "" || v === null || v === undefined) return 1;
  const n = Number(v);
  if (!Number.isFinite(n)) return 1;
  return Math.min(Math.max(Math.trunc(n), 0), 6);
}

function readReports() {
  try {
    const j = JSON.parse(fs.readFileSync(REPORTS_FILE, "utf8"));
    return {
      enabled: Boolean(j.enabled),
      schedule: j.schedule === "weekly" ? "weekly" : "daily",
      weekDay: parseReportWeekDay(j.weekDay),
      days: Number(j.days) === 7 ? 7 : 30,
      hour: parseReportHour(j.hour),
      title: String(j.title || "流量报告"),
      lastSentDay: String(j.lastSentDay || ""),
      targets: Array.isArray(j.targets) ? j.targets : [],
    };
  } catch {
    return { enabled: false, schedule: "daily", weekDay: 1, days: 30, hour: 9, title: "流量报告", lastSentDay: "", targets: [] };
  }
}

function writeReports(obj) {
  const prev = obj.lastSentDay !== undefined ? obj.lastSentDay : readReports().lastSentDay;
  const saved = {
    enabled: Boolean(obj.enabled),
    schedule: obj.schedule === "weekly" ? "weekly" : "daily",
    weekDay: parseReportWeekDay(obj.weekDay),
    days: Number(obj.days) === 7 ? 7 : 30,
    hour: parseReportHour(obj.hour),
    title: String(obj.title || "流量报告").slice(0, 100),
    lastSentDay: String(prev || "").slice(0, 16),
    targets: (Array.isArray(obj.targets) ? obj.targets : []).slice(0, 10).map((t) => ({
      type: ["webhook", "telegram", "bark", "email"].includes(t.type) ? t.type : "webhook",
      url: String(t.url || "").slice(0, 500),
      token: String(t.token || "").slice(0, 200),
      chat: String(t.chat || "").slice(0, 100),
      host: String(t.host || "").slice(0, 200),
      port: Number(t.port) > 0 && Number(t.port) <= 65535 ? Number(t.port) : 465,
      security: ["ssl", "starttls", "none"].includes(t.security) ? t.security : "ssl",
      user: String(t.user || "").slice(0, 200),
      pass: String(t.pass || "").slice(0, 200),
      from: String(t.from || "").slice(0, 200),
      to: String(t.to || "").slice(0, 500),
    })),
  };
  fs.writeFileSync(REPORTS_FILE, JSON.stringify(saved, null, 2), "utf8");
  return saved;
}

/** 数据库维护：备份 / 恢复 / VACUUM / 导出全量 CSV */
function dbBackup() {
  fs.mkdirSync(path.join(DATA_DIR, "backups"), { recursive: true });
  const dest = path.join(DATA_DIR, "backups", `traffic-${Date.now()}.db`);
  db.exec("VACUUM INTO '" + dest.replace(/'/g, "''") + "'");
  return { file: dest, size: fs.statSync(dest).size };
}

function dbVacuum() {
  db.exec("VACUUM");
  return { ok: true, size: fs.statSync(RESOLVED_DB_FILE).size };
}

const CSV_ALLOWED_TABLES = ["traffic_daily", "timeline", "events", "conn_log", "capture_flow"];

function csvEscapeCell(v) {
  if (v == null) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function exportCsv(table) {
  if (!CSV_ALLOWED_TABLES.includes(table)) throw new Error("不支持导出的表");
  const rows = db.prepare(`SELECT * FROM ${table} LIMIT 200000`).all();
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  return [cols.join(","), ...rows.map((r) => cols.map((c) => csvEscapeCell(r[c])).join(","))].join("\r\n");
}

function streamCsv(table, res) {
  if (!CSV_ALLOWED_TABLES.includes(table)) throw new Error("不支持导出的表");
  const stmt = db.prepare(`SELECT * FROM ${table} LIMIT 200000`);
  res.writeHead(200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${table}.csv"`,
  });
  res.write("\ufeff");
  let cols = null;
  let chunk = [];
  for (const row of stmt.iterate()) {
    if (!cols) {
      cols = Object.keys(row);
      chunk.push(cols.join(","));
    }
    chunk.push(cols.map((c) => csvEscapeCell(row[c])).join(","));
    if (chunk.length >= 500) {
      res.write(chunk.join("\r\n") + "\r\n");
      chunk = [];
    }
  }
  if (chunk.length) res.write(chunk.join("\r\n"));
  res.end();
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
    if (!res.ok) {
      try { if (res.body) await res.body.cancel(); } catch { /* ignore */ }
      return { error: "HTTP " + res.status };
    }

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

/* 本机代理流量消耗：今天 / 本月 / 近 30 天，仅统计代理出口（不含直连/拦截） */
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
  const todayRow = row(`day = ? AND ${PROXIED_SQL}`, [today]);
  const monthRow = row(`substr(day,1,7) = ? AND ${PROXIED_SQL}`, [month]);
  const thirty = row(`day >= date(?, '-30 day') AND ${PROXIED_SQL}`, [today]);
  const sum = (r) => (Number(r.up) || 0) + (Number(r.down) || 0);
  return {
    today: { up: todayRow.up, down: todayRow.down, total: sum(todayRow), hits: todayRow.hits, label: today },
    month: { up: monthRow.up, down: monthRow.down, total: sum(monthRow), hits: monthRow.hits, label: month },
    last30: { up: thirty.up, down: thirty.down, total: sum(thirty), hits: thirty.hits, days: thirty.days },
  };
}

async function buildClashStatus() {
  const stale = IS_SERVER && (!state.lastPoll || Date.now() - state.lastPoll > 240 * 1000);
  const out = {
    online: stale ? false : state.online,
    stale,
    mode: IS_SERVER ? "server" : "",
    localOnly: IS_SERVER,
    version: state.version,
    lastError: stale
      ? (state.lastPoll ? "本地客户端离线（超过 4 分钟未同步）" : "等待本地客户端同步")
      : state.lastError,
    pipe: IS_SERVER ? null : pipeName,
    tun: null,
    groups: state.groups,
    currentNode: state.node,
    rules: 0,
    connections: stale ? 0 : state.conns.length,
    proxyCount: 0,
    config: null,
  };
  if (IS_SERVER) return out;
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
  if (IS_SERVER) {
    const groups = (state.groups || []).map((g) => ({
      name: g.name,
      type: g.type || "Selector",
      alive: state.online,
      now: g.now || null,
      all: g.all || null,
      provider: "",
      history: [],
    }));
    return { groups, nodes: [], nodeCount: 0, groupCount: groups.length, localOnly: true };
  }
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
  if (IS_SERVER) return { rules: [], total: 0, localOnly: true };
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
  // 保持内核原始匹配顺序（优先级从上到下）；需要按命中排序时由前端表头切换
  return { rules, total: rules.length };
}

/* ══════════════════════════ 节点测速 / 切换 / 断开 ══════════════════════════ */

const DELAY_URL = "http://www.gstatic.com/generate_204";
// 节点测速是「网络等待」型任务，并发越高总耗时越短；16 路对内核与命名管道都比较温和。
const DELAY_CONCURRENCY = 16;

function delayQuery(timeout) {
  const t = Math.min(15000, Math.max(1000, Number(timeout) || 3000));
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

/** 批量测速：去重后按 DELAY_CONCURRENCY 并发，避免同一个节点被多个组重复测 */
async function delayMany(names, timeout) {
  const uniq = [...new Set((Array.isArray(names) ? names : [])
    .map((n) => String(n || "").trim())
    .filter((n) => n && n !== "DIRECT" && n !== "REJECT"))];
  const results = new Array(uniq.length);
  let cursor = 0;
  const started = Date.now();
  const worker = async () => {
    while (cursor < uniq.length) {
      const i = cursor++;
      results[i] = await delayNode(uniq[i], timeout);
    }
  };
  await Promise.all(Array.from({ length: Math.min(DELAY_CONCURRENCY, uniq.length) }, worker));
  const alive = results.filter((r) => r && r.ok);
  return {
    total: uniq.length,
    alive: alive.length,
    failed: uniq.length - alive.length,
    fastest: alive.length ? alive.reduce((a, b) => (b.delay < a.delay ? b : a)) : null,
    results,
    elapsed: Date.now() - started,
  };
}

/** 整组测速：先取该组的成员，再按去重后的并发批量测 */
async function delayGroup(group, timeout) {
  const p = await apiGet("/proxies");
  const g = (p.proxies || {})[group];
  if (!g || !Array.isArray(g.all)) throw new Error(`代理组不存在：${group}`);
  return { group, ...(await delayMany(g.all, timeout)) };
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
    const isGzip = String(req.headers["content-encoding"] || "").toLowerCase().includes("gzip");
    const chunks = [];
    let size = 0;
    let aborted = false;
    req.on("data", (chunk) => {
      if (aborted) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > maxBytes) {
        aborted = true;
        const err = new Error("请求体过大");
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      if (aborted) return;
      const raw = Buffer.concat(chunks);
      const parseBuf = (b) => {
        try {
          resolve(JSON.parse(b.toString("utf8") || "{}"));
        } catch {
          const err = new Error("无效的 JSON 请求体");
          err.statusCode = 400;
          reject(err);
        }
      };
      if (!isGzip || raw.length === 0) return parseBuf(raw);
      zlib.gunzip(raw, { maxOutputLength: maxBytes }, (err, out) => {
        if (err) {
          const e = new Error(err.code === "ERR_BUFFER_TOO_LARGE" ? "请求体过大" : "无效的 gzip 请求体");
          e.statusCode = err.code === "ERR_BUFFER_TOO_LARGE" ? 413 : 400;
          return reject(e);
        }
        parseBuf(out);
      });
    });
    req.on("error", (err) => {
      if (!aborted) reject(err);
    });
  });
}

const apiCache = new Map();
function getCachedApi(key, ttlMs, compute) {
  const now = Date.now();
  const hit = apiCache.get(key);
  if (hit && now - hit.ts < ttlMs) return hit.val;
  const val = compute();
  if (apiCache.size >= 32) {
    const oldestKey = apiCache.keys().next().value;
    if (oldestKey !== undefined) apiCache.delete(oldestKey);
  }
  apiCache.set(key, { ts: now, val });
  return val;
}
function clearApiCache() {
  apiCache.clear();
}

function createSession(sid, ttlMs) {
  const now = Date.now();
  db.prepare("DELETE FROM sessions WHERE expires <= ?").run(now);
  db.prepare("INSERT OR REPLACE INTO sessions (token, expires, pw) VALUES (?, ?, ?)").run(shaHex(sid), now + ttlMs, pwDigest);
}

function checkSession(sid) {
  if (!PASSWORD) return true;
  if (!sid) return false;
  const row = db.prepare("SELECT expires, pw FROM sessions WHERE token = ?").get(shaHex(sid));
  if (!row) return false;
  if (row.expires <= Date.now() || row.pw !== pwDigest) {
    db.prepare("DELETE FROM sessions WHERE token = ?").run(shaHex(sid));
    return false;
  }
  return true;
}

function ingestSnapshot(body) {
  const ts = Number(body.ts) || Date.now();
  state.online = Boolean(body.online);
  if (body.version) state.version = String(body.version);
  state.lastPoll = ts;
  state.lastError = body.lastError || null;
  if (body.node !== undefined) state.node = String(body.node || "");
  if (Array.isArray(body.groups)) state.groups = body.groups;
  if (Array.isArray(body.conns)) state.conns = body.conns;
  state.kernelUp = Number(body.kernelUp) || 0;
  state.kernelDown = Number(body.kernelDown) || 0;
  state.pollCount += 1;
  rate.up = Number(body.upRate) || 0;
  rate.down = Number(body.downRate) || 0;
  if (body.session && typeof body.session === "object") {
    session.ledgerUp = Number(body.session.ledgerUp) || 0;
    session.ledgerDown = Number(body.session.ledgerDown) || 0;
    session.kernelUp = Number(body.session.kernelUp) || 0;
    session.kernelDown = Number(body.session.kernelDown) || 0;
  }

  db.exec("BEGIN");
  try {
    if (Array.isArray(body.trafficDaily)) {
      const stSyncDaily = db.prepare(`
        INSERT INTO traffic_daily (day, proc, host, proxy, rule, rule_payload, network, up, down, hits, first_seen, last_seen)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(day, proc, host, proxy) DO UPDATE SET
          up = MAX(up, excluded.up),
          down = MAX(down, excluded.down),
          hits = MAX(hits, excluded.hits),
          last_seen = MAX(COALESCE(last_seen, 0), COALESCE(excluded.last_seen, 0)),
          rule = COALESCE(excluded.rule, rule),
          rule_payload = COALESCE(excluded.rule_payload, rule_payload),
          network = COALESCE(excluded.network, network)
      `);
      for (const r of body.trafficDaily) {
        if (!r || !r.day || !r.host) continue;
        stSyncDaily.run(
          String(r.day), String(r.proc || ""), String(r.host), String(r.proxy || ""),
          r.rule || "", r.rule_payload || "", r.network || "",
          Number(r.up) || 0, Number(r.down) || 0, Number(r.hits) || 0,
          Number(r.first_seen) || ts, Number(r.last_seen) || ts,
        );
      }
    }
    if (Array.isArray(body.timeline)) {
      const stSyncTl = db.prepare(`
        INSERT INTO timeline (minute, up, down) VALUES (?, ?, ?)
        ON CONFLICT(minute) DO UPDATE SET up = MAX(up, excluded.up), down = MAX(down, excluded.down)
      `);
      for (const t of body.timeline) {
        if (!t || !Number.isFinite(Number(t.minute))) continue;
        stSyncTl.run(Number(t.minute), Number(t.up) || 0, Number(t.down) || 0);
      }
    }
    if (Array.isArray(body.kernelDays)) {
      const stSyncKd = db.prepare(`
        INSERT INTO kernel_day (day, up, down) VALUES (?, ?, ?)
        ON CONFLICT(day) DO UPDATE SET up = MAX(up, excluded.up), down = MAX(down, excluded.down)
      `);
      for (const k of body.kernelDays) {
        if (!k || !k.day) continue;
        stSyncKd.run(String(k.day), Number(k.up) || 0, Number(k.down) || 0);
      }
    }
    if (Array.isArray(body.connLog)) {
      for (const c of body.connLog) {
        if (!c || !c.id || !c.day) continue;
        stUpsertConnLog.run(
          String(c.id), String(c.day), c.proc || "", c.proc_path || "", c.host || "",
          c.dest_ip || "", String(c.dest_port || ""), c.network || "", c.type || "",
          c.proxy || "", c.chains || "", c.rule || "", c.rule_payload || "",
          Number(c.start) || 0, Number(c.first_seen) || ts, Number(c.last_seen) || ts,
          Number(c.up) || 0, Number(c.down) || 0,
        );
      }
    }
    if (Array.isArray(body.events)) {
      const maxTsRow = db.prepare("SELECT COALESCE(MAX(ts), 0) AS m FROM events").get();
      const maxTs = Number(maxTsRow?.m || 0);
      for (const ev of body.events) {
        if (!ev || !ev.ts || ev.ts <= maxTs) continue;
        stInsertEvent.run(Number(ev.ts), String(ev.kind || "system"), String(ev.message || ""), ev.detail || null);
      }
    }
    db.exec("COMMIT");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw e;
  }
  clearApiCache();
  return { ok: true, ts };
}

const loginFailures = new Map();
const LOGIN_MAX_FAILS = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
setInterval(() => {
  const now = Date.now();
  for (const [ip, rec] of loginFailures) {
    if (!rec || now - rec.firstAt >= LOGIN_WINDOW_MS) loginFailures.delete(ip);
  }
}, 5 * 60 * 1000).unref();

function isLocalOriginAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // curl / mitmproxy addon / 同源非浏览器请求
  try {
    const o = new URL(origin);
    const reqHost = String(req.headers.host || "").split(":")[0].toLowerCase();
    const originHost = o.hostname.toLowerCase();
    if (originHost === reqHost) return true;
    return originHost === "127.0.0.1" || originHost === "localhost" || originHost === "::1";
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  try {
    let url;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      return json(res, 400, { error: "无效的请求地址" });
    }

    if (!IS_SERVER && url.pathname.startsWith("/api/") && ["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      if (!isLocalOriginAllowed(req)) {
        return json(res, 403, { error: "拒绝跨站请求（Origin 校验未通过）" });
      }
    }

    if (IS_SERVER) {
      if (url.pathname === "/api/ingest" && req.method === "POST") {
        if (!INGEST_TOKEN) return json(res, 503, { error: "TRAFFIC_INGEST_TOKEN 未配置" });
        const auth = req.headers.authorization || "";
        if (!crypto.timingSafeEqual(shaBuf(auth), shaBuf("Bearer " + INGEST_TOKEN))) {
          return json(res, 401, { error: "Unauthorized" });
        }
        try {
          const body = await readJsonBody(req, 8 * 1024 * 1024);
          return json(res, 200, ingestSnapshot(body));
        } catch (e) {
          return json(res, e.statusCode || 500, { error: e.message });
        }
      }

      const sid = (req.headers.cookie || "").match(/(?:^|;\s*)traffic_sid=([0-9a-f]+)/)?.[1] || "";
      if (url.pathname === "/api/login" && req.method === "POST") {
        try {
          const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown").split(",")[0].trim();
          const now = Date.now();
          const rec = loginFailures.get(ip);
          if (rec && now - rec.firstAt < LOGIN_WINDOW_MS && rec.count >= LOGIN_MAX_FAILS) {
            return json(res, 429, { error: "登录失败次数过多，请 15 分钟后再试" });
          }
          const body = await readJsonBody(req);
          if (PASSWORD && (typeof body.password !== "string" || !crypto.timingSafeEqual(shaBuf(PASSWORD), shaBuf(body.password)))) {
            if (!rec || now - rec.firstAt >= LOGIN_WINDOW_MS) loginFailures.set(ip, { count: 1, firstAt: now });
            else rec.count += 1;
            return json(res, 401, { error: "管理密码不正确" });
          }
          loginFailures.delete(ip);
          const remember = body.remember !== false;
          const ttl = remember ? 30 * 86400000 : 12 * 3600000;
          const newSid = crypto.randomBytes(32).toString("hex");
          createSession(newSid, ttl);
          res.setHeader("Set-Cookie", `traffic_sid=${newSid}; HttpOnly; SameSite=Strict; Path=/` + (remember ? `; Max-Age=${Math.floor(ttl / 1000)}` : ""));
          return json(res, 200, { ok: true });
        } catch (e) {
          return json(res, e.statusCode || 500, { error: e.message });
        }
      }
      if (url.pathname === "/api/logout" && req.method === "POST") {
        if (sid) db.prepare("DELETE FROM sessions WHERE token = ?").run(shaHex(sid));
        res.setHeader("Set-Cookie", "traffic_sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
        return json(res, 200, { ok: true });
      }
      if (url.pathname === "/api/auth" && req.method === "GET") {
        return json(res, 200, { authenticated: checkSession(sid) || fromHanami(req), mode: "server", requirePassword: Boolean(PASSWORD) });
      }
      if (url.pathname.startsWith("/api/") && !checkSession(sid) && !fromHanami(req)) {
        return json(res, 401, { error: "请先登录", mode: "server" });
      }
    }

    if (IS_SERVER && url.pathname.startsWith("/api/capture/")) {
      return json(res, 400, { error: "内容抓包仅在本地客户端可用", localOnly: true });
    }

    if (url.pathname === "/api/data") {
      try {
        const day = url.searchParams.get("day");
        const q = url.searchParams.get("q") || "";
        const exit = url.searchParams.get("exit") || "";
        const ruleType = url.searchParams.get("rule") || "";
        const cacheKey = `data|${day || ""}|${q}|${exit}|${ruleType}`;
        return json(res, 200, getCachedApi(cacheKey, 500, () => buildSnapshot(day, { q, exit, ruleType })));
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

    if (url.pathname === "/api/conns") {
      try {
        return json(res, 200, buildConns({
          proc: url.searchParams.get("proc") || "",
          host: url.searchParams.get("host") || "",
          day: url.searchParams.get("day") || "",
          limit: url.searchParams.get("limit") || "",
        }));
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    /* ── 内容抓包（mitmproxy） ── */
    if (url.pathname === "/api/capture/status") {
      try {
        return json(res, 200, await captureStatus());
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/capture/install" && req.method === "POST") {
      try {
        return json(res, 200, await installMitmproxy());
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/capture/start" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        await startCapture({ withProxy: body.proxy !== false });
        return json(res, 200, await captureStatus());
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/capture/stop" && req.method === "POST") {
      try {
        await stopCapture();
        return json(res, 200, await captureStatus());
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/capture/proxy" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        if (body.enable) await enableSystemProxy();
        else await disableSystemProxy();
        return json(res, 200, await captureStatus());
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/capture/cert/install" && req.method === "POST") {
      if (!fs.existsSync(CAPTURE_CERT)) {
        return json(res, 400, { error: "证书尚未生成，请先启动一次抓包" });
      }
      try {
        const out = await execP("certutil", ["-user", "-addstore", "-f", "Root", CAPTURE_CERT], { timeout: 30000 });
        try { fs.writeFileSync(CERT_MARK_FILE, JSON.stringify({ installedAt: Date.now() })); } catch { /* ignore */ }
        return json(res, 200, { ok: true, output: out });
      } catch (e) {
        return json(res, 500, { error: String(e.stderr || e.message || "").trim() });
      }
    }

    if (url.pathname === "/api/capture/cert") {
      if (!fs.existsSync(CAPTURE_CERT)) return json(res, 404, { error: "证书尚未生成，请先启动一次抓包" });
      const buf = fs.readFileSync(CAPTURE_CERT);
      res.writeHead(200, {
        "Content-Type": "application/x-x509-ca-cert",
        "Content-Disposition": "attachment; filename=mitmproxy-ca-cert.cer",
        "Content-Length": buf.length,
      });
      return res.end(buf);
    }

    if (url.pathname === "/api/capture/flow" && req.method === "POST") {
      try {
        const tok = req.headers["x-capture-token"];
        if (typeof tok !== "string" || !crypto.timingSafeEqual(shaBuf(tok), shaBuf(CAPTURE_TOKEN))) {
          return json(res, 403, { error: "抓包令牌无效" });
        }
        const body = await readJsonBody(req, 512 * 1024);
        ingestFlow(body);
        return json(res, 200, { ok: true });
      } catch (e) {
        return json(res, e.statusCode || 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/capture/flow" && req.method === "GET") {
      const id = url.searchParams.get("id") || "";
      const row = db.prepare("SELECT * FROM capture_flow WHERE id = ?").get(id);
      if (!row) return json(res, 404, { error: "未找到该请求" });
      row.hasReqBody = fs.existsSync(captureBodyFile(id, "req"));
      row.hasRespBody = fs.existsSync(captureBodyFile(id, "resp"));
      return json(res, 200, row);
    }

    if (url.pathname === "/api/capture/flows" && req.method === "GET") {
      try {
        return json(res, 200, listCaptureFlows({
          q: url.searchParams.get("q") || "",
          method: url.searchParams.get("method") || "",
          status: url.searchParams.get("status") || "",
          host: url.searchParams.get("host") || "",
          proc: url.searchParams.get("proc") || "",
          minSize: url.searchParams.get("minSize") || "",
          maxSize: url.searchParams.get("maxSize") || "",
          minDuration: url.searchParams.get("minDuration") || "",
          maxDuration: url.searchParams.get("maxDuration") || "",
          errorsOnly: url.searchParams.get("errorsOnly") === "1",
          hideStatic: url.searchParams.get("hideStatic") === "1",
          starred: url.searchParams.get("starred") === "1",
          includeWs: url.searchParams.get("includeWs") !== "0",
          limit: url.searchParams.get("limit") || "",
          offset: url.searchParams.get("offset") || "",
        }));
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/capture/body" && req.method === "POST") {
      try {
        const tok = req.headers["x-capture-token"];
        if (typeof tok !== "string" || !crypto.timingSafeEqual(shaBuf(tok), shaBuf(CAPTURE_TOKEN))) {
          return json(res, 403, { error: "抓包令牌无效" });
        }
        if (capture.paused) {
          req.resume();
          return json(res, 200, { ok: true, skipped: true });
        }
        const id = url.searchParams.get("id") || "";
        const kind = url.searchParams.get("kind") === "req" ? "req" : "resp";
        if (!id) return json(res, 400, { error: "缺少 id" });
        const buf = await readRawBody(req, 4 * 1024 * 1024);
        fs.mkdirSync(CAPTURE_BODIES, { recursive: true });
        fs.writeFileSync(captureBodyFile(id, kind), buf);
        return json(res, 200, { ok: true, size: buf.length });
      } catch (e) {
        return json(res, e.statusCode || 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/capture/body/inline" && req.method === "GET") {
      const id = url.searchParams.get("id") || "";
      const kind = url.searchParams.get("kind") === "req" ? "req" : "resp";
      const file = captureBodyFile(id, kind);
      if (!fs.existsSync(file)) return json(res, 404, { error: "该请求正文未保存完整内容" });
      const row = db.prepare("SELECT * FROM capture_flow WHERE id = ?").get(id);
      if (!row) return json(res, 404, { error: "未找到该请求" });
      const buf = fs.readFileSync(file);
      const type = kind === "req"
        ? (String(row.req_headers || "").match(/"content-type":"([^"]+)"/i) || [])[1]
        : row.content_type;
      const mime = String(type || "").toLowerCase();
      if (mime.startsWith("image/")) {
        res.writeHead(200, { "Content-Type": mime, "Content-Length": buf.length });
        return res.end(buf);
      }
      let charset = "utf-8";
      const m = /charset\s*=\s*["']?([\w-]+)/i.exec(String(type || ""));
      if (m) charset = m[1].toLowerCase();
      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Length": buf.length,
        "X-Detected-Charset": charset,
      });
      return res.end(buf.toString(charset === "utf-8" ? "utf8" : charset, "replace"));
    }

    if (url.pathname === "/api/capture/body/hex" && req.method === "GET") {
      const id = url.searchParams.get("id") || "";
      const kind = url.searchParams.get("kind") === "req" ? "req" : "resp";
      const file = captureBodyFile(id, kind);
      if (!fs.existsSync(file)) return json(res, 404, { error: "未找到正文文件" });
      const buf = fs.readFileSync(file).slice(0, 4096);
      const lines = [];
      for (let i = 0; i < buf.length; i += 16) {
        const chunk = buf.slice(i, i + 16);
        const hex = [...chunk].map((b) => b.toString(16).padStart(2, "0")).join(" ").padEnd(47, " ");
        const ascii = [...chunk].map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : ".")).join("");
        lines.push(`${i.toString(16).padStart(8, "0")}  ${hex}  |${ascii}|`);
      }
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end(lines.join("\n"));
    }

    if (url.pathname === "/api/capture/body" && req.method === "GET") {
      const id = url.searchParams.get("id") || "";
      const kind = url.searchParams.get("kind") === "req" ? "req" : "resp";
      const row = db.prepare("SELECT * FROM capture_flow WHERE id = ?").get(id);
      if (!row) return json(res, 404, { error: "未找到该请求" });
      const file = captureBodyFile(id, kind);
      if (!fs.existsSync(file)) return json(res, 404, { error: "该请求正文未保存完整内容（仅预览）" });
      const buf = fs.readFileSync(file);
      const type = kind === "req"
        ? (String(row.req_headers || "").match(/"content-type":"([^"]+)"/i) || [])[1]
        : row.content_type;
      res.writeHead(200, {
        "Content-Type": type || "application/octet-stream",
        "Content-Length": buf.length,
        "Content-Disposition": `attachment; filename="${kind}-${row.host.replace(/[^\w.-]/g, "_")}-${row.id.slice(0, 8)}.txt"`,
      });
      return res.end(buf);
    }

    if (url.pathname === "/api/capture/delete" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : (body.id ? [String(body.id)] : []);
        if (!ids.length) return json(res, 400, { error: "缺少 id" });
        for (const id of ids) {
          db.prepare("DELETE FROM capture_flow WHERE id = ?").run(id);
          for (const kind of ["req", "resp"]) {
            try { fs.unlinkSync(captureBodyFile(id, kind)); } catch { /* ignore */ }
          }
        }
        return json(res, 200, { ok: true, deleted: ids.length });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/capture/replay" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const id = String(body.id || "");
        if (!id) return json(res, 400, { error: "缺少 id" });
        const result = await replayCaptureFlow(id, body);
        return json(res, 200, { ok: true, ...result });
      } catch (e) {
        return json(res, e.statusCode || 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/capture/star" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : (body.id ? [String(body.id)] : []);
        const value = body.starred === false ? 0 : 1;
        if (!ids.length) return json(res, 400, { error: "缺少 id" });
        const st = db.prepare("UPDATE capture_flow SET starred = ? WHERE id = ?");
        for (const id of ids) st.run(value, id);
        return json(res, 200, { ok: true, updated: ids.length, starred: value });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/capture/pause" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        capture.paused = Boolean(body.paused);
        writeCapturePaused(capture.paused);
        return json(res, 200, await captureStatus());
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/capture/rules/from-hosts" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const hosts = Array.isArray(body.hosts) ? body.hosts : [];
        const action = ["proxy", "direct", "reject"].includes(body.action) ? body.action : "proxy";
        const baseCfg = fs.readFileSync(RUNTIME_CFG, "utf8");
        const proxyTarget = pickProxiedGroup(baseCfg) || "PROXY";
        const rules = captureRulesFromHosts(hosts, action, proxyTarget);
        const applied = [];
        const failed = [];
        for (const rule of rules) {
          try {
            const old = fs.readFileSync(RUNTIME_CFG, "utf8");
            const next = modifyRulesYaml(old, "add", rule);
            if (next === old) { failed.push({ rule, error: "规则已存在或配置无变化" }); continue; }
            fs.writeFileSync(RUNTIME_CFG + ".bak-traffic", old, "utf8");
            fs.writeFileSync(RUNTIME_CFG + ".tmp", next, "utf8");
            fs.renameSync(RUNTIME_CFG + ".tmp", RUNTIME_CFG);
            await apiWrite("PUT", "/configs?force=true", { payload: next });
            recordCustomRule("add", rule, "top");
            applied.push(rule);
          } catch (e) {
            failed.push({ rule, error: e.message });
          }
        }
        logEvent("system", `抓包联动生成 ${action} 规则 ${applied.length} 条`);
        return json(res, 200, { ok: !failed.length, action, applied, failed, count: applied.length });
      } catch (e) {
        return json(res, e.statusCode || 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/capture/har" && req.method === "GET") {
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 500, 1), 2000);
      const rows = db.prepare("SELECT * FROM capture_flow ORDER BY ts DESC LIMIT ?").all(limit);
      const entries = rows.reverse().map((r) => ({
        startedDateTime: new Date(r.ts || Date.now()).toISOString(),
        time: Math.round((r.duration || 0) * 1000),
        request: {
          method: r.method, url: r.url,
          httpVersion: "HTTP/1.1",
          headers: parseHeaderPairs(r.req_headers),
          queryString: [],
          cookies: [],
          headersSize: -1, bodySize: r.req_size || 0,
          postData: r.req_body ? { mimeType: headersMime(r.req_headers), text: r.req_body } : undefined,
        },
        response: {
          status: r.status,
          statusText: "", httpVersion: "HTTP/1.1",
          headers: parseHeaderPairs(r.resp_headers),
          cookies: [], content: {
            size: r.resp_size || 0,
            mimeType: r.content_type || "application/octet-stream",
            text: r.resp_body || "",
          },
          redirectURL: "", headersSize: -1, bodySize: r.resp_size || 0,
        },
        cache: {}, timings: { send: 0, wait: Math.round((r.duration || 0) * 1000), receive: 0 },
        _proc: r.proc || "",
      }));
      const har = {
        log: { version: "1.2", creator: { name: "traffic-dashboard", version: "1.0" }, entries },
      };
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="capture-${new Date().toISOString().slice(0, 10)}.har"`,
      });
      return res.end(JSON.stringify(har));
    }

    if (url.pathname === "/api/capture/clear" && req.method === "POST") {
      db.exec("DELETE FROM capture_flow");
      try { fs.rmSync(CAPTURE_BODIES, { recursive: true, force: true }); } catch { /* ignore */ }
      return json(res, 200, { ok: true });
    }

    if (url.pathname === "/api/stats") {
      try {
        const range = url.searchParams.get("range") || "7";
        const day = url.searchParams.get("day") || "";
        const q = url.searchParams.get("q") || "";
        const exit = url.searchParams.get("exit") || "";
        const ruleType = url.searchParams.get("rule") || "";
        const cacheKey = `stats|${range}|${day}|${q}|${exit}|${ruleType}`;
        return json(res, 200, getCachedApi(cacheKey, 1000, () => buildStats({ range, day, q, exit, ruleType })));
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
      if (IS_SERVER) return json(res, 400, { error: "内核控制仅在本地客户端可用", localOnly: true });
      try {
        const obj = await readJsonBody(req);
        const action = String(obj.action || "");
        if (action !== "add" && action !== "delete") {
          return json(res, 400, { error: "action 只能是 add 或 delete" });
        }
        const position = obj.position === "before-match" ? "before-match" : "top";
        const rule = validateRuleText(obj.rule, action);
        const old = fs.readFileSync(RUNTIME_CFG, "utf8");
        const next = modifyRulesYaml(old, action, rule, { position });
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
        recordCustomRule(action, rule, position);
        logEvent("system", action === "add" ? `添加分流规则：${rule}` : `删除分流规则：${rule}`);
        const after = await apiGet("/rules");
        return json(res, 200, { ok: true, action, rule, rules: (after.rules || []).length });
      } catch (e) {
        return json(res, e.statusCode || 500, { error: e.message });
      }
    }

    /* ── 节点测速（GET /api/clash/delay?name= 或 ?group=） ── */
    if (url.pathname === "/api/clash/delay") {
      if (IS_SERVER) return json(res, 400, { error: "内核控制仅在本地客户端可用", localOnly: true });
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

    /* ── 批量测速（POST /api/clash/delay-batch { names, timeout }） ──
     * 「全部测速」会同时覆盖多个代理组，组间节点大量重复；
     * 统一在服务端去重后一次并发跑完，避免前端逐个组排队。 */
    if (url.pathname === "/api/clash/delay-batch" && req.method === "POST") {
      if (IS_SERVER) return json(res, 400, { error: "内核控制仅在本地客户端可用", localOnly: true });
      try {
        const body = await readJsonBody(req, 256 * 1024);
        const names = Array.isArray(body.names) ? body.names : [];
        if (!names.length) return json(res, 400, { error: "names 不能为空" });
        if (names.length > 1000) return json(res, 400, { error: "一次最多测速 1000 个节点" });
        return json(res, 200, { ok: true, ...(await delayMany(names, body.timeout)) });
      } catch (e) {
        return json(res, e.statusCode || 500, { error: e.message });
      }
    }

    /* ── 切换代理组节点 ── */
    if (url.pathname === "/api/clash/select" && req.method === "POST") {
      if (IS_SERVER) return json(res, 400, { error: "内核控制仅在本地客户端可用", localOnly: true });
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
      if (IS_SERVER) return json(res, 400, { error: "内核控制仅在本地客户端可用", localOnly: true });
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

    /* ── 流量预算（含按进程/域名日限额） ── */
    if (url.pathname === "/api/budget") {
      try {
        if (req.method === "POST") {
          const obj = await readJsonBody(req);
          const saved = writeBudget(obj || {});
          const dayLabel = saved.day ? fmtBytes(saved.day) : "未设";
          const monthLabel = saved.month ? fmtBytes(saved.month) : "未设";
          logEvent("system", `更新流量预算：日 ${dayLabel} / 月 ${monthLabel}`);
          return json(res, 200, { ok: true, budget: saved, status: buildBudgetDetail() });
        }
        return json(res, 200, { budget: readBudget(), status: buildBudgetDetail() });
      } catch (e) {
        return json(res, e.statusCode || 500, { error: e.message });
      }
    }

    /* ── 定时报告配置 / 立即推送 ── */
    if (url.pathname === "/api/reports") {
      try {
        if (req.method === "POST") {
          const cfg = writeReports(await readJsonBody(req));
          return json(res, 200, { ok: true, config: cfg });
        }
        return json(res, 200, { config: readReports() });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }
    if (url.pathname === "/api/reports/push" && req.method === "POST") {
      try {
        return json(res, 200, await pushReport());
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    /* ── Hanami 代理流量推送配置 / 立即上报 ── */
    if (url.pathname === "/api/hanami/config") {
      try {
        if (req.method === "POST") {
          const saved = writeHanamiCfg(await readJsonBody(req));
          return json(res, 200, { ok: true, config: { ...saved, token: saved.token ? "****" : "" } });
        }
        const cfg = readHanamiCfg();
        return json(res, 200, { config: { ...cfg, token: cfg.token ? "****" : "" } });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }
    if (url.pathname === "/api/hanami/push" && req.method === "POST") {
      try {
        return json(res, 200, await pushToHanami());
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    /* ── 数据库维护：备份 / 恢复 / VACUUM / 导出 CSV ── */
    if (url.pathname === "/api/db/backup" && req.method === "POST") {
      try {
        return json(res, 200, { ok: true, ...dbBackup() });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }
    if (url.pathname === "/api/db/vacuum" && req.method === "POST") {
      try {
        return json(res, 200, dbVacuum());
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }
    if (url.pathname === "/api/db/csv" && req.method === "GET") {
      try {
        const table = url.searchParams.get("table") || "traffic_daily";
        return streamCsv(table, res);
      } catch (e) {
        if (!res.headersSent) return json(res, 400, { error: e.message });
        return res.end();
      }
    }
    if (url.pathname === "/api/db/backups" && req.method === "GET") {
      try {
        const dir = path.join(DATA_DIR, "backups");
        const files = fs.existsSync(dir)
          ? fs.readdirSync(dir).filter((f) => /^traffic-\d+\.db$/.test(f))
            .map((f) => ({ file: f, size: fs.statSync(path.join(dir, f)).size, mtime: fs.statSync(path.join(dir, f)).mtimeMs }))
            .sort((a, b) => b.mtime - a.mtime)
          : [];
        return json(res, 200, { files });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }
    if (url.pathname === "/api/db/restore" && req.method === "POST") {
      try {
        const obj = await readJsonBody(req);
        const file = path.basename(String(obj.file || ""));
        if (!/^traffic-\d+\.db$/.test(file)) return json(res, 400, { error: "无效的备份文件名" });
        const src = path.join(DATA_DIR, "backups", file);
        if (!fs.existsSync(src)) return json(res, 404, { error: "备份文件不存在" });
        // 先备份当前库，再用 ATTACH 逐表覆盖（不关闭主连接，避免 prepare 缓存失效）
        dbBackup();
        clearApiCache();
        const safeSrc = src.replace(/'/g, "''");
        db.exec(`ATTACH DATABASE '${safeSrc}' AS restore_src`);
        try {
          const tables = ["traffic_daily", "timeline", "events", "conn_seen", "minute_agg", "kernel_day", "conn_log", "capture_flow"];
          const existing = new Set(
            db.prepare("SELECT name FROM restore_src.sqlite_master WHERE type = 'table'").all().map((r) => r.name)
          );
          db.exec("BEGIN");
          for (const t of tables) {
            if (!existing.has(t)) continue;
            const mainCols = db.prepare(`PRAGMA main.table_info(${t})`).all().map((r) => r.name);
            const srcCols = new Set(db.prepare(`PRAGMA restore_src.table_info(${t})`).all().map((r) => r.name));
            const common = mainCols.filter((c) => srcCols.has(c));
            if (!common.length) continue;
            const colList = common.map((c) => `"${c}"`).join(", ");
            db.exec(`DELETE FROM ${t}`);
            db.exec(`INSERT INTO ${t} (${colList}) SELECT ${colList} FROM restore_src.${t}`);
          }
          db.exec("COMMIT");
        } catch (e) {
          try { db.exec("ROLLBACK"); } catch { /* ignore */ }
          throw e;
        } finally {
          db.exec("DETACH DATABASE restore_src");
        }
        // 重新同步内存基线与统计窗口，避免下次轮询拿旧 seen 覆盖恢复后的数据
        seen.clear();
        loadSeen();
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
        clearApiCache();
        logEvent("system", `数据库已从 ${file} 恢复`);
        return json(res, 200, { ok: true, file });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    /* ── 配置文件浏览 ── */
    if (url.pathname === "/api/clash/files") {
      if (IS_SERVER) return json(res, 200, { dir: "", files: [], current: "", localOnly: true });
      try {
        return json(res, 200, { dir: CLASH_DIR, files: listClashFiles(), current: currentProfile() });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/clash/file") {
      if (IS_SERVER) return json(res, 400, { error: "配置文件查看仅在本地客户端可用", localOnly: true });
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

    /* ── iKuuu 自动签到 ── */
    if (url.pathname === "/api/checkin") {
      try {
        if (req.method === "GET") {
          const cfg = readCheckin();
          const auto = url.searchParams.get("auto") === "1";
          const result = auto ? await doIkuuuCheckin(false) : null;
          return json(res, 200, {
            configured: Boolean(cfg.cookie && cfg.cookie.trim()),
            cookieMasked: cfg.cookie ? String(cfg.cookie).slice(0, 8) + "…" : "",
            cookieFields: cfg.cookie ? parseCookieFields(cfg.cookie) : {},
            cookieFieldMeta: IKUUU_COOKIE_FIELDS,
            cookieProbe: cfg.cookieProbe || null,
            lastSuccessDay: cfg.lastSuccessDay || null,
            manualDay: cfg.manualDay || null,
            today: localDateKey(),
            last: cfg.lastResult || null,
            lastAt: cfg.lastAt || null,
            result,
          });
        }
        if (req.method === "POST") {
          const obj = await readJsonBody(req, 64 * 1024);
          const action = String(obj.action || "");
          if (action === "save") {
            const cookie = obj.fields ? buildCookieFromFields(obj.fields) : normalizeCookie(obj.cookie);
            if (!cookie) return json(res, 400, { error: "请至少填写 uid、key、ip、expire_in" });
            const missing = IKUUU_COOKIE_FIELDS.filter((f) => f.required)
              .map((f) => f.name)
              .filter((n) => !new RegExp(`(^|;\\s*)${n}=`, "i").test(cookie));
            if (missing.length) {
              return json(res, 400, { error: "还缺必填项：" + missing.join(" / "), missing });
            }
            const probe = await probeIkuuuCookie(cookie);
            const cfg = readCheckin();
            const next = { ...cfg, cookie, cookieProbe: { authed: probe.authed, hint: probe.hint || "", at: Date.now(), transient: Boolean(probe.transient) } };
            if (probe.authed && probe.domain) next.lastDomain = probe.domain;
            writeCheckin(next);
            return json(res, 200, {
              ok: true,
              configured: true,
              cookieMasked: cookie.slice(0, 8) + "…",
              cookieFields: parseCookieFields(cookie),
              authed: probe.authed,
              transient: Boolean(probe.transient),
              hint: probe.hint || "",
              warning: probe.authed ? "" : "Cookie 已保存，但当前未通过登录校验：" + (probe.hint || ""),
            });
          }
          if (action === "probe") {
            const cfg = readCheckin();
            if (!cfg.cookie) return json(res, 400, { error: "尚未导入 Cookie" });
            const probe = await probeIkuuuCookie(cfg.cookie);
            cfg.cookieProbe = { authed: probe.authed, hint: probe.hint || "", at: Date.now(), transient: Boolean(probe.transient) };
            if (probe.authed && probe.domain) cfg.lastDomain = probe.domain;
            writeCheckin(cfg);
            return json(res, 200, probe);
          }
          if (action === "clear") {
            const cfg = readCheckin();
            writeCheckin({ cookie: "", lastResult: cfg.lastResult, lastAt: cfg.lastAt, lastSuccessDay: cfg.lastSuccessDay, manualDay: cfg.manualDay });
            return json(res, 200, { ok: true, configured: false });
          }
          if (action === "run") {
            const result = await doIkuuuCheckin(true);
            return json(res, result.ok ? 200 : 500, result);
          }
          if (action === "mark-done") {
            // 用户已经在网站手动签到时，标记今天已完成，自动签到不再打扰。
            const cfg = readCheckin();
            cfg.manualDay = localDateKey();
            cfg.lastResult = { ok: true, msg: "用户手动标记今日已签到" };
            cfg.lastAt = Date.now();
            writeCheckin(cfg);
            return json(res, 200, { ok: true, manualDay: cfg.manualDay });
          }
          return json(res, 400, { error: "未知操作" });
        }
      } catch (e) {
        return json(res, e.statusCode || 500, { error: e.message });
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
        clearApiCache();
        if (day) {
          db.prepare("DELETE FROM traffic_daily WHERE day = ?").run(day);
          db.prepare("DELETE FROM kernel_day WHERE day = ?").run(day);
          db.prepare("DELETE FROM conn_log WHERE day = ?").run(day);
          const m = String(day).match(/^(\d{4})-(\d{2})-(\d{2})$/);
          if (m) {
            const startTs = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
            const endTs = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1).getTime();
            const startMin = Math.floor(startTs / 60000);
            const endMin = Math.floor(endTs / 60000);
            db.prepare("DELETE FROM timeline WHERE minute >= ? AND minute < ?").run(startMin, endMin);
            db.prepare("DELETE FROM minute_agg WHERE minute >= ? AND minute < ?").run(startMin, endMin);
          }
        } else {
          db.exec("DELETE FROM traffic_daily; DELETE FROM timeline; DELETE FROM events; DELETE FROM conn_seen; DELETE FROM minute_agg; DELETE FROM kernel_day; DELETE FROM conn_log;");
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
    const isHashedAsset = /^\/assets\/.+-[A-Za-z0-9_-]{6,}\.(?:js|css|woff2?|svg|png)$/i.test(rel);
    fs.stat(file, (statErr, st) => {
      if (statErr || !st.isFile()) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        return res.end("404");
      }
      const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
      const cacheControl = isHashedAsset ? "public, max-age=31536000, immutable" : "no-cache";
      if (!isHashedAsset && req.headers["if-none-match"] === etag) {
        res.writeHead(304, { ETag: etag, "Cache-Control": cacheControl });
        return res.end();
      }
      fs.readFile(file, (err, buf) => {
        if (err) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          return res.end("404");
        }
        res.writeHead(200, {
          "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
          "Cache-Control": cacheControl,
          ETag: etag,
        });
        res.end(buf);
      });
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
  if (!IS_SERVER) {
    installExitHooks();
    pipeName = discoverPipe();
    // 上次抓包异常退出可能把系统代理留在 mitmproxy 上，启动时先恢复
    try {
      if (fs.existsSync(PROXY_BACKUP_FILE)) {
        await disableSystemProxy();
        console.log("已恢复抓包前的系统代理设置");
      }
    } catch { /* ignore */ }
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
  } else {
    logEvent("system", "流量转发台服务端启动（接收客户端推送）");
  }

  // 保留策略独立兜底：即使内核长期离线、poll 不再清理，也每小时执行一次过期数据清理
  try { pruneRetention(); } catch { /* ignore */ }
  setInterval(() => { try { pruneRetention(); } catch { /* ignore */ } }, 60 * 60 * 1000).unref();

  // 定时报告：服务端始终运行；客户端在已配置 serverUrl 时交由服务端统一托管，避免重复发送
  let lastReportDay = "";
  setInterval(() => {
    try {
      if (!IS_SERVER && readHanamiCfg().serverUrl) return;
      const cfg = readReports();
      if (!cfg.enabled || !cfg.targets.length) return;
      const now = new Date();
      const key = dayStr(now.getTime());
      if (cfg.schedule === "weekly" && now.getDay() !== cfg.weekDay) return;
      if (now.getHours() !== cfg.hour || lastReportDay === key || cfg.lastSentDay === key) return;
      lastReportDay = key;
      writeReports({ ...cfg, lastSentDay: key });
      pushReport().catch((e) => console.error("定时报告推送失败：", e.message));
    } catch { /* ignore */ }
  }, 5 * 60 * 1000).unref();

  if (IS_SERVER) {
    // 服务端自动执行 iKuuu 每日签到（每 30 分钟检查一次当天是否已签）
    setTimeout(() => {
      const cfg = readCheckin();
      if (cfg.cookie) doIkuuuCheckin(false).catch(() => {});
    }, 10000).unref();
    setInterval(() => {
      try {
        const cfg = readCheckin();
        if (cfg.cookie) doIkuuuCheckin(false).catch(() => {});
      } catch { /* ignore */ }
    }, 30 * 60 * 1000).unref();
  } else {
    // Hanami 定时上报 + 服务端实时同步（带退避与错误节流）
    let lastHanamiPush = 0;
    let lastServerPush = 0;
    let hanamiBackoffUntil = 0;
    let serverBackoffUntil = 0;
    let hanamiFailCount = 0;
    let serverFailCount = 0;
    const runHanami = () => {
      pushToHanami()
        .then((r) => { if (!r?.skipped) { hanamiFailCount = 0; hanamiBackoffUntil = 0; } })
        .catch((e) => {
          hanamiFailCount += 1;
          const waitMs = Math.min(60000, 15000 * Math.pow(2, Math.min(hanamiFailCount - 1, 2)));
          hanamiBackoffUntil = Date.now() + waitMs;
          if (hanamiFailCount <= 2 || hanamiFailCount % 5 === 0) {
            console.error(`Hanami 上报失败（第 ${hanamiFailCount} 次，${Math.round(waitMs / 1000)}s 后重试）：`, e.message);
          }
        });
    };
    const runServer = (cfg) => {
      pushToServer(cfg)
        .then((r) => { if (!r?.skipped) { serverFailCount = 0; serverBackoffUntil = 0; } })
        .catch((e) => {
          serverFailCount += 1;
          const waitMs = Math.min(30000, 10000 * Math.pow(2, Math.min(serverFailCount - 1, 2)));
          serverBackoffUntil = Date.now() + waitMs;
          if (serverFailCount <= 2 || serverFailCount % 5 === 0) {
            console.error(`服务端同步失败（第 ${serverFailCount} 次，${Math.round(waitMs / 1000)}s 后重试）：`, e.message);
          }
        });
    };
    setTimeout(() => {
      reapplyCustomRules().catch(() => {});
      const cfg = readHanamiCfg();
      if (cfg.enabled && cfg.url && cfg.token) {
        lastHanamiPush = Date.now();
        runHanami();
      }
      if (cfg.serverUrl && cfg.serverToken) {
        lastServerPush = Date.now();
        runServer(cfg);
      }
    }, 3000).unref();
    setInterval(() => {
      try {
        const cfg = readHanamiCfg();
        const now = Date.now();
        if (cfg.enabled && cfg.url && cfg.token && now >= hanamiBackoffUntil && now - lastHanamiPush >= cfg.interval * 1000) {
          lastHanamiPush = now;
          runHanami();
        }
        if (cfg.serverUrl && cfg.serverToken && now >= serverBackoffUntil && now - lastServerPush >= 15000) {
          lastServerPush = now;
          runServer(cfg);
        }
      } catch { /* ignore */ }
    }, 5000).unref();
  }

  server.listen(PORT, HOST, () => {
    console.log(`流量转发台${IS_SERVER ? " (Server)" : ""} → http://${HOST}:${PORT}`);
    if (!IS_SERVER) {
      console.log(`内核管道: ${pipeName || "未找到"}`);
      console.log(`内核版本: ${state.version || "未知"}`);
    }
  });
})();
