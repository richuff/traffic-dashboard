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
const POLL_MS = Number(process.env.POLL_MS || 2000);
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
  VALUES (?,?,?,?,?,?,?,?,?,1,?,?)
  ON CONFLICT(day,proc,host,proxy) DO UPDATE SET
    up = up + excluded.up,
    down = down + excluded.down,
    hits = hits + 1,
    last_seen = excluded.last_seen,
    rule = excluded.rule,
    rule_payload = excluded.rule_payload,
    network = excluded.network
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
const SECRETS = [process.env.CLASH_SECRET || "set-your-secret", "", "clash"];

function discoverPipe() {
  try {
    const names = fs.readdirSync("\\\\.\\pipe\\").filter((n) => n.includes("verge-mihomo"));
    if (!names.length) return null;
    return names.find((n) => n.includes("production")) || names[0];
  } catch {
    return null;
  }
}

function apiGet(pathname) {
  return new Promise((resolve, reject) => {
    if (!pipeName) pipeName = discoverPipe();
    if (!pipeName) return reject(new Error("未找到 Mihomo 内核管道（Verge 未运行？）"));

    const req = http.get(
      {
        socketPath: "\\\\.\\pipe\\" + pipeName,
        path: pathname,
        headers: { Authorization: "Bearer " + SECRETS[0] },
        timeout: 8000,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (d) => (body += d));
        res.on("end", () => {
          if (res.statusCode === 401) {
            // 换一个 secret 重试
            const next = SECRETS.shift();
            SECRETS.push(next);
            return apiGet(pathname).then(resolve, reject);
          }
          try {
            resolve(JSON.parse(body));
          } catch {
            reject(new Error("解析响应失败: " + body.slice(0, 160)));
          }
        });
      }
    );
    req.on("error", (e) => {
      pipeName = null;
      reject(e);
    });
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("内核 API 超时"));
    });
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

async function poll() {
  try {
    const data = await apiGet("/connections");
    const now = Date.now();
    state.online = true;
    state.lastError = null;
    state.lastPoll = now;
    state.pollCount++;
    state.kernelUp = data.uploadTotal || 0;
    state.kernelDown = data.downloadTotal || 0;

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
    if (lastKernelDown !== null) {
      const kdUp = Math.max(0, kUp - lastKernelUp);
      const kdDown = Math.max(0, kDown - lastKernelDown);
      if (kdUp || kdDown) {
        session.kernelUp += kdUp;
        session.kernelDown += kdDown;
        try { stUpsertKernelDay.run(day, kdUp, kdDown); } catch { /* ignore */ }
      }
    }
    lastKernelUp = kUp;
    lastKernelDown = kDown;

    // 每分钟重置一次按 (进程,域名) 的聚合桶
    if (minute !== aggMinute) {
      aggMinute = minute;
      minuteAgg.clear();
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
      try { stSaveSeen.run(c.id, c.up, c.down, now); } catch { /* ignore */ }
      if (dUp === 0 && dDown === 0) continue;

      mUp += dUp;
      mDown += dDown;
      session.ledgerUp += dUp;
      session.ledgerDown += dDown;
      try {
        stUpsertTraffic.run(day, c.proc, c.host, c.proxy, c.rule, c.rulePayload, c.network, dUp, dDown, now, now);
      } catch { /* ignore */ }

      // 累积到本分钟的 (进程,域名) 桶，并落盘供下分钟做基线
      const key = c.proc + "\u0000" + c.host;
      const bucket = minuteAgg.get(key) || { up: 0, down: 0 };
      bucket.up += dUp;
      bucket.down += dDown;
      minuteAgg.set(key, bucket);
      try {
        stUpsertMinuteAgg.run(minute, key, c.proc, c.host, dUp, dDown);
      } catch { /* ignore */ }
    }

    if (mUp || mDown) {
      try { stUpsertTimeline.run(minute, mUp, mDown); } catch { /* ignore */ }
    }

    // 每分钟末对累积量最大的几个桶做一次异常判定
    for (const [key, v] of minuteAgg) {
      if (v.down + v.up < ALERT_MIN_BYTES) continue;
      const [proc, host] = key.split("\u0000");
      checkAnomaly(key, proc, host, v.down, v.up, minute);
    }

    // 清理已关闭超过 2 分钟的连接
    for (const [id, v] of seen) {
      if (!activeIds.has(id) && now - v.ts > 120000) {
        seen.delete(id);
        try { stDropSeen.run(id); } catch { /* ignore */ }
      }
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

function buildSnapshot(day, opts = {}) {
  const d = day || dayStr(Date.now());

  // 聚合表的筛选条件。KPI 总量始终是整天的，不受筛选影响，
  // 否则"今日总量"会随搜索框乱跳，失去参照意义。
  const w = ["day = ?"];
  const a = [d];

  if (opts.q) {
    const like = "%" + opts.q + "%";
    w.push("(proc LIKE ? OR host LIKE ? OR proxy LIKE ? OR rule LIKE ? OR rule_payload LIKE ?)");
    a.push(like, like, like, like, like);
  }
  if (opts.exit === "proxied") {
    w.push("proxy IS NOT NULL AND proxy <> '' AND proxy NOT IN ('DIRECT','REJECT')");
  } else if (opts.exit === "direct") {
    w.push("(proxy IS NULL OR proxy = '' OR proxy IN ('DIRECT','REJECT'))");
  }
  if (opts.ruleType) {
    w.push("rule = ?");
    a.push(opts.ruleType);
  }
  const W = w.join(" AND ");

  const totals = db
    .prepare(`SELECT COALESCE(SUM(up),0) AS up, COALESCE(SUM(down),0) AS down, COALESCE(SUM(hits),0) AS hits,
                     COUNT(DISTINCT proc) AS procs, COUNT(DISTINCT host) AS hosts
              FROM traffic_daily WHERE day = ?`)
    .get(d);

  // 当前筛选命中的合计，用于"筛选后共多少"
  const filtered = db
    .prepare(`SELECT COALESCE(SUM(up),0) AS up, COALESCE(SUM(down),0) AS down, COALESCE(SUM(hits),0) AS hits,
                     COUNT(*) AS rows
              FROM traffic_daily WHERE ${W}`)
    .get(...a);

  const procs = db
    .prepare(`SELECT proc, SUM(up) AS up, SUM(down) AS down, SUM(hits) AS hits, COUNT(DISTINCT host) AS hosts
              FROM traffic_daily WHERE ${W} GROUP BY proc ORDER BY (SUM(up)+SUM(down)) DESC LIMIT 200`)
    .all(...a);

  const hosts = db
    .prepare(`SELECT host, SUM(up) AS up, SUM(down) AS down, SUM(hits) AS hits, COUNT(DISTINCT proc) AS procs
              FROM traffic_daily WHERE ${W} GROUP BY host ORDER BY (SUM(up)+SUM(down)) DESC LIMIT 200`)
    .all(...a);

  const routes = db
    .prepare(`SELECT rule, rule_payload, proxy, SUM(up) AS up, SUM(down) AS down, SUM(hits) AS hits
              FROM traffic_daily WHERE ${W} GROUP BY rule, rule_payload, proxy
              ORDER BY (SUM(up)+SUM(down)) DESC LIMIT 100`)
    .all(...a);

  // 供筛选下拉使用，始终基于整天，不随筛选收窄
  const ruleTypes = db
    .prepare(`SELECT rule, COUNT(*) AS n, SUM(up+down) AS bytes FROM traffic_daily WHERE day = ?
              GROUP BY rule ORDER BY bytes DESC`)
    .all(d);

  const procNames = db
    .prepare(`SELECT proc, SUM(up+down) AS bytes FROM traffic_daily WHERE day = ?
              GROUP BY proc ORDER BY bytes DESC LIMIT 200`)
    .all(d);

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
  const kd = db.prepare("SELECT up, down FROM kernel_day WHERE day = ?").get(d) || { up: 0, down: 0 };
  const kernelDayUp = Number(kd.up) || 0;
  const kernelDayDown = Number(kd.down) || 0;

  // 覆盖率只用本次运行的会话增量比，两边观测窗口严格一致。
  // 差额按总量算：上下行分别取正差会互相抵消，出现「覆盖率 100% 却还有未归因」的矛盾。
  const sessLedger = session.ledgerUp + session.ledgerDown;
  const sessKernel = session.kernelUp + session.kernelDown;
  const gapTotal = Math.max(0, sessKernel - sessLedger);

  return {
    now: Date.now(),
    status: {
      online: state.online,
      version: state.version,
      lastPoll: state.lastPoll,
      error: state.lastError,
      node: state.node,
      groups: state.groups,
      pollCount: state.pollCount,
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
  const where = [];
  const args = [];
  if (day) { where.push("day = ?"); args.push(day); }
  if (q) {
    where.push("(proc LIKE ? OR host LIKE ? OR proxy LIKE ? OR rule LIKE ? OR rule_payload LIKE ?)");
    const like = "%" + q + "%";
    args.push(like, like, like, like, like);
  }
  if (exit === "proxied") {
    where.push("proxy IS NOT NULL AND proxy <> '' AND proxy NOT IN ('DIRECT','REJECT')");
  } else if (exit === "direct") {
    where.push("(proxy IS NULL OR proxy = '' OR proxy IN ('DIRECT','REJECT'))");
  }
  if (ruleType) { where.push("rule = ?"); args.push(ruleType); }
  const sql = `SELECT day, proc, host, proxy, rule, rule_payload, network, up, down, hits, first_seen, last_seen
               FROM traffic_daily ${where.length ? "WHERE " + where.join(" AND ") : ""}
               ORDER BY (up + down) DESC LIMIT ?`;
  args.push(Math.min(Number(limit) || 300, 3000));
  return db.prepare(sql).all(...args);
}

/* ══════════════════════════ Clash Verge 状态 / 配置 / 流量余额 ══════════════════════════ */

/* 读取配置文件时遮盖敏感字段（密码 / uuid / secret / token） */
function redactYaml(text) {
  return String(text)
    .split(/\r?\n/)
    .map((line) =>
      line.replace(
        /(password|uuid|secret|token|authorization|api-key|private-key)\s*:\s*(\S+)/gi,
        (m, k, v) => `${k}: ${v.length > 4 ? v.slice(0, 3) + "****" + v.slice(-2) : "****"}`
      )
    )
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

function resolveClashFile(key) {
  const item = getFileEntries().find((f) => f.key === key);
  if (!item) return null;
  return { ...item, abs: path.join(CLASH_DIR, item.path) };
}

function listClashFiles() {
  return getFileEntries().map((f) => {
    const abs = path.join(CLASH_DIR, f.path);
    let size = 0;
    let mtime = 0;
    let exists = false;
    try {
      const st = fs.statSync(abs);
      size = st.size;
      mtime = st.mtimeMs;
      exists = true;
    } catch { /* ignore */ }
    return { key: f.key, label: f.label, size, mtime, exists };
  });
}

/* 当前生效的 profile（从 profiles.yaml 的 current 字段读） */
function currentProfile() {
  try {
    const txt = fs.readFileSync(path.join(CLASH_DIR, "profiles.yaml"), "utf8");
    const m = txt.match(/^\s*current:\s*['"]?([^'"\s]+)/m);
    return m ? m[1] : null;
  } catch {
    return null;
  }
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

/* 从订阅 URL 拉取 userinfo（机场流量信息），带超时，失败返回错误说明 */
async function fetchSubscriptionInfo(url) {
  if (!url) return { error: "未配置订阅地址" };
  try {
    const u = new URL(url);
    const res = await fetch(u.toString(), {
      headers: { "User-Agent": "clash-verge/v1.19" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { error: "HTTP " + res.status };
    const text = await res.text();
    try {
      const j = JSON.parse(text);
      return { format: "json", data: j };
    } catch {
      // base64 订阅内容不直接包含流量信息，只回传头部线索
      let decoded = text;
      try { decoded = Buffer.from(text.trim(), "base64").toString("utf8"); } catch { /* ignore */ }
      const info = decoded.match(/(traffic|remaining|expire|userinfo)[^\n]{0,160}/i);
      return {
        format: "base64",
        bytes: text.length,
        profileName: (decoded.match(/proxy-groups:[\s\S]{0,40}/i) || [])[0] || null,
        hint: info ? info[0] : "订阅内容为节点列表，未直接包含流量字段",
        raw: decoded.slice(0, 800),
      };
    }
  } catch (e) {
    return { error: e.message };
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
    today: { up: todayRow.up, down: todayRow.down, total: sum(todayRow), hits: todayRow.hits },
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
  try {
    const c = await apiGet("/configs");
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
  } catch (e) {
    out.configError = e.message;
  }
  try {
    const p = await apiGet("/proxies");
    out.proxyCount = Object.keys(p.proxies || {}).length;
  } catch { /* ignore */ }
  try {
    const r = await apiGet("/rules");
    out.rules = (r.rules || []).length;
  } catch { /* ignore */ }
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");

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

  if (url.pathname === "/api/clash/rules") {
    try {
      return json(res, 200, await buildRuleDetail());
    } catch (e) {
      return json(res, 500, { error: e.message });
    }
  }

  /* ── 配置文件浏览 ── */
  if (url.pathname === "/api/clash/files") {
    return json(res, 200, { dir: CLASH_DIR, files: listClashFiles(), current: currentProfile() });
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
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      try {
        const obj = JSON.parse(body || "{}");
        if (!obj.url || !/^https?:\/\//i.test(obj.url)) {
          return json(res, 400, { error: "需要合法的 http(s) 订阅地址" });
        }
        writeSubscription({ url: obj.url, name: obj.name || "" });
        return json(res, 200, { ok: true });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    });
    return;
  }

  if (url.pathname === "/api/reset" && req.method === "POST") {
    const day = url.searchParams.get("day");
    try {
      if (day) {
        db.prepare("DELETE FROM traffic_daily WHERE day = ?").run(day);
      } else {
        db.exec("DELETE FROM traffic_daily; DELETE FROM timeline; DELETE FROM events; DELETE FROM conn_seen; DELETE FROM minute_agg;");
        seen.clear();
        minuteAgg.clear();
        alertCooldown.clear();
      }
      logEvent("system", day ? `清空 ${day} 的记录` : "清空全部记录");
      return json(res, 200, { ok: true });
    } catch (e) {
      return json(res, 500, { error: e.message });
    }
  }

  // 静态资源
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/") rel = "/index.html";
  const file = path.join(PUBLIC, path.normalize(rel).replace(/^([/\\])+/, ""));
  if (!file.startsWith(PUBLIC)) {
    res.writeHead(403); return res.end("forbidden");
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
