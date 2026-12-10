"use strict";

/**
 * 内容抓包视图：通过本机 mitmproxy 解密 HTTPS，查看具体请求/响应内容。
 * 依赖服务端 /api/capture/* 接口；只有走系统代理的流量会被捕获。
 */

import { createDrawer, createSelect, toast } from "/vendor/richuff-ui/vanilla/index.js";
import { $, esc, fmtBytes, fmtTime } from "../utils/format.js";
import { renderTable } from "../utils/table.js";
import { showEmpty, showError, showLoading } from "../utils/feedback.js";
import {
  captureActionApi,
  fetchCaptureFlowApi,
  fetchCaptureFlowsApi,
  fetchClashApi,
  deleteCaptureFlowApi,
} from "../api.js";

const PAGE_SIZE = 100;

let lastStatus = null;
let flows = [];
let total = 0;
let offset = 0;
let search = "";
let logOpen = false;
let initialized = false;
let methodSel = null;
let statusSel = null;
let searchTimer = 0;

const METHOD_OPTIONS = [
  { value: "", label: "全部方法" },
  { value: "GET", label: "GET" },
  { value: "POST", label: "POST" },
  { value: "PUT", label: "PUT" },
  { value: "DELETE", label: "DELETE" },
  { value: "PATCH", label: "PATCH" },
  { value: "HEAD", label: "HEAD" },
  { value: "OPTIONS", label: "OPTIONS" },
];

const STATUS_OPTIONS = [
  { value: "", label: "全部状态" },
  { value: "2xx", label: "2xx 成功" },
  { value: "3xx", label: "3xx 重定向" },
  { value: "4xx", label: "4xx 客户端错误" },
  { value: "5xx", label: "5xx 服务端错误" },
];

export async function loadCapture(opts = {}) {
  const append = opts.append === true;
  const poll = opts.poll === true;
  try {
    const statusReq = fetchClashApi("capture", { priority: true });
    const flowsReq = (poll && offset > 0)
      ? Promise.resolve(null)
      : fetchCaptureFlowsApi({ q: search, method: methodSel ? methodSel.getValue() : "", status: statusSel ? statusSel.getValue() : "", limit: PAGE_SIZE, offset: append ? offset + PAGE_SIZE : 0 });
    const [s, f] = await Promise.all([statusReq, flowsReq]);
    if (s && s.data) lastStatus = s.data;
    if (f && f.data) {
      total = f.data.total || 0;
      if (append) {
        flows = flows.concat(f.data.rows || []);
        offset += PAGE_SIZE;
      } else {
        flows = f.data.rows || [];
        offset = 0;
      }
    }
    renderCapture();
  } catch {
    /* 抓包状态暂时拉不到时不打断页面 */
  }
}

function statusDot(run) {
  return `<span class="capture-dot ${run ? "is-on" : "is-off"}"></span>`;
}

function renderStatusBar(d) {
  const host = $("capture-status");
  if (!host || !d) return;
  const run = Boolean(d.running);
  const inst = Boolean(d.installed);
  const install = d.install || {};
  const cert = d.cert || {};

  const actions = [];
  if (install.running) {
    actions.push(`<span class="dim">正在安装 mitmproxy…</span>`);
  } else if (!inst) {
    actions.push(`<button type="button" class="rui-btn rui-btn--primary rui-btn--sm" data-capture-action="install">安装 mitmproxy</button>`);
  }
  if (inst && !run) {
    actions.push(`<label class="capture-check"><input type="checkbox" id="capture-use-proxy" checked> 接管系统代理</label>`);
    actions.push(`<button type="button" class="rui-btn rui-btn--primary rui-btn--sm" data-capture-action="start">开始抓包</button>`);
  }
  if (run) {
    actions.push(`<button type="button" class="rui-btn rui-btn--ghost rui-btn--sm" data-capture-action="stop">停止抓包</button>`);
  }
  if (cert.exists && !cert.installed) {
    actions.push(`<button type="button" class="rui-btn rui-btn--secondary rui-btn--sm" data-capture-action="cert">安装根证书</button>`);
  }
  if (cert.exists) {
    actions.push(`<a class="rui-btn rui-btn--ghost rui-btn--sm" href="/api/capture/cert" download>下载证书</a>`);
  }
  actions.push(`<button type="button" class="rui-btn rui-btn--ghost rui-btn--sm" data-capture-action="log">日志</button>`);
  actions.push(`<button type="button" class="rui-btn rui-btn--ghost rui-btn--sm" data-capture-action="clear">清空结果</button>`);

  const meta = [
    `系统代理：${d.proxy && d.proxy.enabled ? "已接管 → 127.0.0.1:" + d.port : "未接管"}`,
    `根证书：${cert.installed ? "已安装" : cert.exists ? "未安装（HTTPS 会报证书错误）" : "未生成（启动一次抓包后生成）"}`,
    `已捕获 ${Number(d.count || 0).toLocaleString("en-US")} 条`,
    "仅本机保存",
  ].join(" · ");

  const showLog = install.running || install.error || d.running || logOpen;
  const logText = (install.log || "") + (d.log && d.log.length ? "\n" + d.log.join("\n") : "");

  host.innerHTML = `
    <div class="capture-state">
      ${statusDot(run)}
      <b>${run ? "抓包运行中" : "抓包未运行"}</b>
      <span class="dim">${inst ? `mitmproxy ${esc(d.version || "")} · 127.0.0.1:${d.port}` : "mitmproxy 未安装"}</span>
    </div>
    <div class="capture-actions">${actions.join("")}</div>
    <div class="capture-meta">${meta}</div>
    <pre class="capture-log" id="capture-log" ${showLog ? "" : "hidden"}>${esc(logText)}</pre>
    <p class="capture-warn">抓包会解密 HTTPS 流量（需信任 mitmproxy 根证书）。仅建议本机排障时临时开启，用完请停止；证书固定（pinning）的应用无法解密。</p>
  `;
}

function shortPath(p) {
  const s = String(p || "");
  return s.length > 60 ? s.slice(0, 57) + "…" : s;
}

function renderFlows() {
  const host = $("capture-flows");
  const countEl = $("capture-count");
  const moreBtn = document.querySelector('#panel-capture [data-capture-action="more"]');
  if (!host) return;
  if (countEl) countEl.textContent = `${flows.length} / ${total.toLocaleString("en-US")} 条`;
  if (moreBtn) moreBtn.hidden = flows.length >= total;

  if (!flows.length) {
    showEmpty(host, lastStatus && lastStatus.running
      ? "还没有捕获到流量。去浏览器或应用里访问目标站点试试（只有走系统代理的请求会被捕获）。"
      : "抓包未运行。点上方「开始抓包」后再访问目标站点。", "search");
    return;
  }

  renderTable(host, {
    compact: true,
    columns: [
      { title: "时间", width: "72px", render: (r) => ({ html: `<span class="cell-mono dim">${fmtTime(r.ts)}</span>` }) },
      { title: "方法", width: "58px", render: (r) => ({ html: `<span class="capture-method">${esc(r.method)}</span>` }) },
      { title: "域名", width: "170px", titleOf: (r) => r.host, render: (r) => ({ html: `<span class="cell-name">${esc(r.host || "—")}</span>` }) },
      { title: "路径", titleOf: (r) => r.path, render: (r) => ({ html: `<span class="cell-mono dim">${esc(shortPath(r.path))}</span>` }) },
      { title: "进程", width: "118px", titleOf: (r) => r.procPath || r.proc, render: (r) => ({ html: `<span class="cell-name dim">${esc(r.proc || "—")}</span>` }) },
      { title: "状态", width: "56px", align: "right", render: (r) => ({ html: `<span class="cell-mono">${r.status || "—"}</span>` }) },
      { title: "类型", width: "104px", titleOf: (r) => r.contentType, render: (r) => ({ html: `<span class="cell-mono dim">${esc((r.contentType || "").split(";")[0])}</span>` }) },
      { title: "请求", width: "68px", align: "right", render: (r) => fmtBytes(r.reqSize) },
      { title: "响应", width: "68px", align: "right", render: (r) => fmtBytes(r.respSize) },
      { title: "耗时", width: "62px", align: "right", render: (r) => (r.duration ? Math.round(r.duration * 1000) + " ms" : "—") },
    ],
    rows: flows.map((r) => ({ ...r, __click: { key: "flowId", value: r.id, title: r.url } })),
  });
}

export function renderCapture() {
  renderStatusBar(lastStatus);
  renderFlows();
}

/* ── 请求详情抽屉 ── */

function prettyJson(text) {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function bodyBlock(title, text, encoding, truncated, isJson) {
  const sec = document.createElement("section");
  sec.className = "capture-detail-sec";
  const h = document.createElement("h4");
  h.className = "stats-block-title";
  h.textContent = title + (encoding === "base64" ? "（二进制 · base64）" : "") + (truncated ? " · 仅预览前 8 KB" : "");
  const pre = document.createElement("pre");
  pre.className = "capture-pre";
  pre.textContent = !text ? "（空）" : (encoding === "base64" ? text : (isJson ? prettyJson(text) : text));
  sec.append(h, pre);
  return sec;
}

function headersBlock(title, headersJson) {
  const sec = document.createElement("section");
  sec.className = "capture-detail-sec";
  const h = document.createElement("h4");
  h.className = "stats-block-title";
  h.textContent = title;
  const pre = document.createElement("pre");
  pre.className = "capture-pre";
  let lines = [];
  try {
    const hd = typeof headersJson === "string" ? JSON.parse(headersJson) : (headersJson || {});
    lines = Object.entries(hd).map(([k, v]) => `${k}: ${v}`);
  } catch { /* ignore */ }
  pre.textContent = lines.join("\n") || "—";
  sec.append(h, pre);
  return sec;
}

function toCurl(f) {
  const parts = [`curl -X ${f.method || "GET"} '${f.url || ""}'`];
  try {
    const hd = typeof f.req_headers === "string" ? JSON.parse(f.req_headers) : (f.req_headers || {});
    for (const [k, v] of Object.entries(hd)) {
      if (["content-length", "host"].includes(k.toLowerCase())) continue;
      parts.push(`  -H '${k}: ${String(v).replace(/'/g, "'\\''")}'`);
    }
  } catch { /* ignore */ }
  if (f.req_body && f.body_encoding !== "base64") {
    parts.push(`  --data-raw '${String(f.req_body).replace(/'/g, "'\\''")}'`);
  }
  return parts.join(" \\\n");
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("已复制");
  } catch {
    toast.error("复制失败，请手动选择文本");
  }
}

function actionRow(f, drawer) {
  const bar = document.createElement("div");
  bar.className = "capture-detail-actions";

  const mk = (label, onClick, ghost = true) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `rui-btn rui-btn--sm ${ghost ? "rui-btn--ghost" : "rui-btn--secondary"}`;
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  };

  bar.appendChild(mk("复制 cURL", () => copyText(toCurl(f))));
  if (f.hasReqBody) {
    const a = document.createElement("a");
    a.className = "rui-btn rui-btn--ghost rui-btn--sm";
    a.href = `/api/capture/body?id=${encodeURIComponent(f.id)}&kind=req`;
    a.textContent = "下载请求正文";
    bar.appendChild(a);
  }
  if (f.hasRespBody) {
    const a = document.createElement("a");
    a.className = "rui-btn rui-btn--ghost rui-btn--sm";
    a.href = `/api/capture/body?id=${encodeURIComponent(f.id)}&kind=resp`;
    a.textContent = "下载响应正文";
    bar.appendChild(a);
  }
  bar.appendChild(mk("删除此条", async () => {
    try {
      await deleteCaptureFlowApi(f.id);
      toast.info("已删除该抓包记录");
      drawer.close();
      loadCapture();
    } catch (e) {
      toast.error("删除失败：" + e.message);
    }
  }));
  return bar;
}

function renderFlowDetail(body, f, drawer) {
  body.innerHTML = "";
  const grid = document.createElement("div");
  grid.className = "inspect-kpis";
  grid.innerHTML = [
    ["方法", esc(f.method || "—")],
    ["状态", String(f.status || "—")],
    ["耗时", f.duration ? Math.round(f.duration * 1000) + " ms" : "—"],
    ["大小", fmtBytes((f.req_size || 0) + (f.resp_size || 0))],
    ["进程", esc(f.proc || "—")],
    ["客户端", esc(f.client || "—")],
  ].map(([k, v]) => `<div class="inspect-kpi"><span>${esc(k)}</span><b>${v}</b></div>`).join("");

  const url = document.createElement("div");
  url.className = "capture-url mono";
  url.textContent = f.url || `${f.scheme || "https"}://${f.host}${f.path || ""}`;
  if (f.procPath) url.title = f.procPath;

  body.append(grid, url, actionRow(f, drawer));
  body.appendChild(headersBlock("请求头", f.req_headers));
  body.appendChild(headersBlock("响应头", f.resp_headers));

  const ctype = String(f.content_type || "").toLowerCase();
  const isJson = ctype.includes("json");
  body.appendChild(bodyBlock("请求正文", f.req_body, f.body_encoding === "base64" ? "base64" : "text", false, isJson));
  body.appendChild(bodyBlock("响应正文", f.resp_body, f.body_encoding === "base64" ? "base64" : "text", Boolean(f.body_truncated), isJson));
}

async function openFlowDetail(id) {
  const body = document.createElement("div");
  body.className = "capture-detail";
  const drawer = createDrawer({
    title: "请求详情",
    placement: "right",
    content: body,
    onClose: () => { /* 无轮询 */ },
  });
  drawer.open();
  showLoading(body, 8);
  try {
    const res = await fetchCaptureFlowApi(id);
    if (res.skipped || res.aborted) return;
    renderFlowDetail(body, res.data, drawer);
  } catch (e) {
    showError(body, "加载请求详情失败：" + e.message, () => openFlowDetail(id));
  }
}

function resetAndLoad() {
  loadCapture();
}

export function initCapture() {
  if (initialized) return;
  const root = $("panel-capture");
  if (!root) return;
  initialized = true;

  methodSel = createSelect({
    options: METHOD_OPTIONS,
    value: "",
    className: "capture-select",
    onChange: () => resetAndLoad(),
  });
  statusSel = createSelect({
    options: STATUS_OPTIONS,
    value: "",
    className: "capture-select",
    onChange: () => resetAndLoad(),
  });
  const methodHost = $("capture-method");
  const statusHost = $("capture-status-sel");
  if (methodHost) methodHost.appendChild(methodSel.el || methodSel);
  if (statusHost) statusHost.appendChild(statusSel.el || statusSel);

  root.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-capture-action]");
    if (btn) {
      const action = btn.dataset.captureAction;
      if (action === "log") {
        logOpen = !logOpen;
        const el = $("capture-log");
        if (el) el.hidden = !logOpen;
        return;
      }
      if (action === "more") {
        btn.disabled = true;
        await loadCapture({ append: true });
        btn.disabled = false;
        return;
      }
      try {
        btn.disabled = true;
        if (action === "start") {
          const useProxy = $("capture-use-proxy");
          await captureActionApi("start", { proxy: !useProxy || useProxy.checked });
          toast.success("抓包已启动");
        } else if (action === "stop") {
          await captureActionApi("stop");
          toast.info("抓包已停止，系统代理已恢复");
        } else if (action === "install") {
          await captureActionApi("install");
          toast.info("开始安装 mitmproxy，日志会显示在下方");
        } else if (action === "cert") {
          await captureActionApi("cert/install");
          toast.success("根证书已安装到当前用户");
        } else if (action === "clear") {
          await captureActionApi("clear");
          flows = [];
          total = 0;
          offset = 0;
          toast.info("已清空抓包结果");
        }
      } catch (err) {
        toast.error("操作失败：" + err.message);
      } finally {
        btn.disabled = false;
        loadCapture();
      }
      return;
    }

    const tr = e.target.closest("tr[data-flow-id]");
    if (tr) openFlowDetail(tr.dataset.flowId);
  });

  root.addEventListener("input", (e) => {
    if (e.target.id !== "capture-search") return;
    search = e.target.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadCapture(), 250);
  });
}