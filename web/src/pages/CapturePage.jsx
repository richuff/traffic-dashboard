import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, DataTable, Drawer, Empty, ErrorBox, Modal, PanelSkeleton, Select } from "../components/ui.jsx";
import {
  captureActionApi, captureRulesFromHostsApi, deleteCaptureFlowApi, fetchCaptureFlowApi,
  fetchCaptureFlowsApi, fetchClashApi, pauseCaptureApi, replayCaptureFlowApi,
  requestJson, starCaptureFlowApi,
} from "../api.js";
import { fmtBytes, fmtTime } from "../format.js";
import { toast } from "../vendor/richuff-ui/vanilla/index.js";

const PAGE_SIZE = 100;

const METHOD_OPTIONS = [
  { value: "", label: "全部方法" },
  { value: "GET", label: "GET" }, { value: "POST", label: "POST" },
  { value: "PUT", label: "PUT" }, { value: "DELETE", label: "DELETE" },
  { value: "PATCH", label: "PATCH" }, { value: "HEAD", label: "HEAD" },
  { value: "OPTIONS", label: "OPTIONS" }, { value: "WS", label: "WS" },
  { value: "SSE", label: "SSE" },
];

const STATUS_OPTIONS = [
  { value: "", label: "全部状态" },
  { value: "2xx", label: "2xx 成功" }, { value: "3xx", label: "3xx 重定向" },
  { value: "4xx", label: "4xx 客户端错误" }, { value: "5xx", label: "5xx 服务端错误" },
];

function shortPath(p) {
  const s = String(p || "");
  return s.length > 60 ? s.slice(0, 57) + "…" : s;
}

function prettyJson(text) {
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}

function toCurl(f, { method, url, headers, body } = {}) {
  const parts = [`curl -X ${method || f.method || "GET"} '${url || f.url || ""}'`];
  let hd = headers;
  if (hd == null) {
    try {
      hd = typeof f.req_headers === "string" ? JSON.parse(f.req_headers) : (f.req_headers || {});
    } catch { hd = {}; }
  }
  try {
    for (const [k, v] of Object.entries(typeof hd === "string" ? JSON.parse(hd) : (hd || {}))) {
      if (["content-length", "host"].includes(k.toLowerCase())) continue;
      parts.push(`  -H '${k}: ${String(v).replace(/'/g, "'\\''")}'`);
    }
  } catch { /* ignore */ }
  const data = body !== undefined ? body : (f.req_body && f.body_encoding !== "base64" ? f.req_body : null);
  if (data != null && data !== "") {
    parts.push(`  --data-raw '${String(data).replace(/'/g, "'\\''")}'`);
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

function HeadersBlock({ title, headers }) {
  let lines = [];
  try {
    const hd = typeof headers === "string" ? JSON.parse(headers) : (headers || {});
    lines = Object.entries(hd).map(([k, v]) => `${k}: ${v}`);
  } catch { /* ignore */ }
  return (
    <section className="capture-detail-sec">
      <h4 className="stats-block-title">{title}</h4>
      <pre className="capture-pre">{lines.join("\n") || "—"}</pre>
    </section>
  );
}

function BodyBlock({ title, text, encoding, truncated, isJson, id, kind, full }) {
  const [view, setView] = useState("preview");
  return (
    <section className="capture-detail-sec">
      <h4 className="stats-block-title">
        {title}
        {encoding === "base64" ? "（二进制 · base64）" : ""}
        {truncated ? " · 仅预览前 8 KB" : ""}
      </h4>
      {full && id ? (
        <div className="capture-body-tools">
          <button type="button" className={"rui-btn rui-btn--ghost rui-btn--sm" + (view === "preview" ? " is-active" : "")} onClick={() => setView("preview")}>文本</button>
          <button type="button" className={"rui-btn rui-btn--ghost rui-btn--sm" + (view === "hex" ? " is-active" : "")} onClick={() => setView("hex")}>Hex</button>
          <a className="rui-btn rui-btn--ghost rui-btn--sm" href={`/api/capture/body?id=${encodeURIComponent(id)}&kind=${kind}`} download>下载原文</a>
        </div>
      ) : null}
      {view === "hex" && full && id ? (
        <iframe title={title + " Hex"} className="capture-pre capture-hex" src={`/api/capture/body/hex?id=${encodeURIComponent(id)}&kind=${kind}`} />
      ) : full && id && !encoding?.startsWith("base64") ? (
        <iframe title={title} className="capture-pre capture-inline-body" src={`/api/capture/body/inline?id=${encodeURIComponent(id)}&kind=${kind}`} />
      ) : (
        <pre className="capture-pre">
          {!text ? "（空）" : (encoding === "base64" ? text : (isJson ? prettyJson(text) : text))}
        </pre>
      )}
    </section>
  );
}

const EMPTY_FILTERS = {
  q: "", method: "", status: "", host: "", proc: "",
  minSize: "", maxSize: "", minDuration: "", maxDuration: "",
  errorsOnly: false, hideStatic: false, starred: false, includeWs: true,
};

export default function CapturePage({ active }) {
  const [statusData, setStatusData] = useState(null);
  const [flows, setFlows] = useState([]);
  const [total, setTotal] = useState(0);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [searchInput, setSearchInput] = useState("");
  const [hostInput, setHostInput] = useState("");
  const [procInput, setProcInput] = useState("");
  const [useProxy, setUseProxy] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [busy, setBusy] = useState("");
  const [selected, setSelected] = useState(new Set());
  const [detail, setDetail] = useState({ open: false, loading: false, error: "", data: null });
  const [replay, setReplay] = useState({ open: false, busy: false, error: "", result: null, method: "", url: "", headers: "", body: "" });
  const [rulesDlg, setRulesDlg] = useState({ open: false, busy: false, hosts: "", action: "proxy" });

  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const offsetRef = useRef(0);
  const seqRef = useRef(0);
  const searchTimer = useRef(0);

  const buildParams = useCallback((f, append = false) => {
    const params = {
      q: f.q, method: f.method, status: f.status, host: f.host, proc: f.proc,
      minSize: f.minSize, maxSize: f.maxSize, minDuration: f.minDuration, maxDuration: f.maxDuration,
      errorsOnly: f.errorsOnly ? "1" : "", hideStatic: f.hideStatic ? "1" : "",
      starred: f.starred ? "1" : "", includeWs: f.includeWs ? "1" : "0",
      limit: PAGE_SIZE, offset: append ? offsetRef.current + PAGE_SIZE : 0,
    };
    return params;
  }, []);

  const loadCapture = useCallback(async ({ append = false, poll = false } = {}) => {
    const seq = ++seqRef.current;
    try {
      const statusReq = fetchClashApi("capture", { priority: true });
      const flowsReq = (poll && offsetRef.current > 0)
        ? Promise.resolve(null)
        : fetchCaptureFlowsApi(buildParams(filtersRef.current, append));
      const [s, f] = await Promise.all([statusReq, flowsReq]);
      if (seq !== seqRef.current) return;
      if (s && s.data) setStatusData(s.data);
      if (f && f.data) {
        setTotal(f.data.total || 0);
        if (append) {
          setFlows((prev) => prev.concat(f.data.rows || []));
          offsetRef.current += PAGE_SIZE;
        } else {
          setFlows(f.data.rows || []);
          offsetRef.current = 0;
        }
      }
    } catch { /* 抓包状态暂时拉不到时不打断页面 */ }
  }, [buildParams]);

  useEffect(() => {
    if (!active) return;
    loadCapture();
    const timer = setInterval(() => { loadCapture({ poll: true }); }, 4000);
    return () => clearInterval(timer);
  }, [active, filters, loadCapture]);

  useEffect(() => {
    clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      setFilters((f) => (f.q === searchInput.trim() ? f : { ...f, q: searchInput.trim() }));
    }, 250);
    return () => clearTimeout(searchTimer.current);
  }, [searchInput]);

  useEffect(() => {
    setFilters((f) => (f.host === hostInput.trim() && f.proc === procInput.trim()
      ? f : { ...f, host: hostInput.trim(), proc: procInput.trim() }));
  }, [hostInput, procInput]);

  const toggleSelect = (id) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const runAction = async (action) => {
    if (action === "log") { setLogOpen((v) => !v); return; }
    if (action === "more") {
      setBusy("more"); await loadCapture({ append: true }); setBusy(""); return;
    }
    setBusy(action);
    try {
      if (action === "start") {
        await captureActionApi("start", { proxy: useProxy }); toast.success("抓包已启动");
      } else if (action === "stop") {
        await captureActionApi("stop"); toast.info("抓包已停止，系统代理已恢复");
      } else if (action === "pause") {
        await pauseCaptureApi(!statusData?.paused);
        toast.info(statusData?.paused ? "录制已恢复" : "录制已暂停（抓包进程与系统代理保持运行）");
      } else if (action === "install") {
        await captureActionApi("install"); toast.info("开始安装 mitmproxy，日志会显示在下方");
      } else if (action === "cert") {
        await captureActionApi("cert/install"); toast.success("根证书已安装到当前用户");
      } else if (action === "clear") {
        await captureActionApi("clear"); setFlows([]); setTotal(0); offsetRef.current = 0; setSelected(new Set());
        toast.info("已清空抓包结果");
      }
    } catch (err) {
      toast.error("操作失败：" + err.message);
    } finally {
      setBusy(""); loadCapture();
    }
  };

  const batchAction = async (kind) => {
    if (!selected.size) return;
    setBusy("batch");
    try {
      const ids = [...selected];
      if (kind === "delete") {
        await requestJson("capture-delete", "/api/capture/delete", { priority: true, method: "POST", body: { ids } });
        toast.info(`已删除 ${ids.length} 条记录`);
      } else if (kind === "star" || kind === "unstar") {
        await starCaptureFlowApi(ids, kind === "star");
        toast.info(kind === "star" ? `已收藏 ${ids.length} 条` : `已取消收藏 ${ids.length} 条`);
      } else if (kind === "rules") {
        const hosts = [...new Set(flows.filter((r) => selected.has(r.id)).map((r) => r.host).filter(Boolean))];
        setRulesDlg({ open: true, busy: false, hosts: hosts.join("\n"), action: "proxy" });
        setBusy(""); return;
      }
      setSelected(new Set()); loadCapture();
    } catch (e) {
      toast.error("批量操作失败：" + e.message);
    } finally { setBusy(""); }
  };

  const openDetail = async (id) => {
    setDetail({ open: true, loading: true, error: "", data: null });
    try {
      const res = await fetchCaptureFlowApi(id);
      if (res.skipped || res.aborted) return;
      setDetail({ open: true, loading: false, error: "", data: res.data });
    } catch (e) {
      setDetail({ open: true, loading: false, error: "加载请求详情失败：" + e.message, data: null });
    }
  };

  const openReplay = (f) => {
    let headers = "";
    try { headers = JSON.stringify(typeof f.req_headers === "string" ? JSON.parse(f.req_headers) : (f.req_headers || {}), null, 2); } catch { headers = "{}"; }
    setReplay({
      open: true, busy: false, error: "", result: null,
      method: f.method || "GET", url: f.url || `${f.scheme || "https"}://${f.host}${f.path || ""}`,
      headers, body: f.req_body || "",
    });
  };

  const doReplay = async () => {
    setReplay((r) => ({ ...r, busy: true, error: "", result: null }));
    try {
      const f = detail.data || {};
      let headers = {};
      try { headers = JSON.parse(replay.headers || "{}"); } catch { throw new Error("请求头不是合法 JSON"); }
      const res = await replayCaptureFlowApi(f.id, { method: replay.method, url: replay.url, headers, body: replay.body });
      const r = res.data || {};
      setReplay((x) => ({ ...x, busy: false, result: r }));
      toast.success(`重放完成：HTTP ${r.status}`);
    } catch (e) {
      setReplay((x) => ({ ...x, busy: false, error: e.message }));
    }
  };

  const doRules = async () => {
    setRulesDlg((r) => ({ ...r, busy: true }));
    try {
      const hosts = rulesDlg.hosts.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
      const res = await captureRulesFromHostsApi(hosts, rulesDlg.action);
      const r = res.data || {};
      toast.success(`已生成 ${r.count || 0} 条 ${rulesDlg.action} 规则，失败 ${(r.failed || []).length} 条`);
      setRulesDlg((x) => ({ ...x, busy: false, open: false }));
    } catch (e) {
      toast.error("生成规则失败：" + e.message);
      setRulesDlg((x) => ({ ...x, busy: false }));
    }
  };

  const d = statusData || {};
  const run = Boolean(d.running);
  const paused = Boolean(d.paused);
  const inst = Boolean(d.installed);
  const install = d.install || {};
  const cert = d.cert || {};
  const showLog = install.running || install.error || d.running || logOpen;
  const logText = (install.log || "") + (d.log && d.log.length ? "\n" + d.log.join("\n") : "");

  const flowColumns = useMemo(() => [
    { title: "时间", width: "72px", sortValue: (r) => r.ts || 0, render: (r) => <span className="cell-mono dim">{fmtTime(r.ts)}</span> },
    { title: "方法", width: "62px", sortValue: (r) => r.method || "", render: (r) => <span className="capture-method">{r.method}{r.wsKind === "SSE" ? " ↑" : r.wsKind === "WS" ? " ⇅" : ""}</span> },
    { title: "域名", width: "150px", titleOf: (r) => r.host, render: (r) => <span className="cell-name">{r.host || "—"}</span> },
    { title: "路径", titleOf: (r) => r.path, render: (r) => <span className="cell-mono dim">{shortPath(r.path)}</span> },
    { title: "进程", width: "110px", titleOf: (r) => r.procPath || r.proc, render: (r) => <span className="cell-name dim">{r.proc || "—"}</span> },
    { title: "状态", width: "52px", align: "right", sortValue: (r) => Number(r.status) || 0, render: (r) => <span className="cell-mono">{r.status || "—"}</span> },
    { title: "类型", width: "96px", titleOf: (r) => r.contentType, render: (r) => <span className="cell-mono dim">{(r.contentType || "").split(";")[0]}</span> },
    { title: "请求", width: "64px", align: "right", sortValue: (r) => r.reqSize || 0, render: (r) => fmtBytes(r.reqSize) },
    { title: "响应", width: "64px", align: "right", sortValue: (r) => r.respSize || 0, render: (r) => fmtBytes(r.respSize) },
    { title: "耗时", width: "58px", align: "right", sortValue: (r) => r.duration || 0, render: (r) => (r.duration ? Math.round(r.duration * 1000) + " ms" : "—") },
    { title: "★", width: "28px", align: "center", sortValue: (r) => (r.starred ? 1 : 0), render: (r) => (r.starred ? "★" : "") },
  ], []);

  const f = detail.data || {};
  const ctype = String(f.content_type || "").toLowerCase();
  const isJson = ctype.includes("json");
  const hasFullReq = Boolean(f.hasReqBody);
  const hasFullResp = Boolean(f.hasRespBody);

  return (
    <div className={"rui-card panel" + (active ? "" : " is-hidden")} id="panel-capture">
      <div className="rui-card__header panel-head">
        <div>
          <h2 className="rui-card__title">内容抓包</h2>
          <p className="panel-desc">通过本机 mitmproxy 解密 HTTPS，查看请求 / 响应正文与头部，支持 WebSocket / SSE。仅捕获走系统代理的流量，排障结束请点「停止抓包」。</p>
        </div>
      </div>
      <div className="rui-card__body panel-body">
        <div className="capture-status" id="capture-status">
          <div className="capture-state">
            <span className={"capture-dot " + (run ? (paused ? "is-paused" : "is-on") : "is-off")} />
            <b>{run ? (paused ? "录制已暂停" : "抓包运行中") : "抓包未运行"}</b>
            <span className="dim">{inst ? `mitmproxy ${d.version || ""} · 127.0.0.1:${d.port}` : "mitmproxy 未安装"}</span>
          </div>

          <div className="capture-actions">
            {install.running ? <span className="dim">正在安装 mitmproxy…</span> : null}
            {!inst && !install.running ? (
              <Button label="安装 mitmproxy" size="sm" disabled={busy === "install"} onClick={() => runAction("install")} />
            ) : null}
            {inst && !run ? (
              <>
                <label className="capture-check">
                  <input type="checkbox" checked={useProxy} onChange={(e) => setUseProxy(e.target.checked)} />
                  接管系统代理
                </label>
                <Button label="开始抓包" size="sm" disabled={busy === "start"} onClick={() => runAction("start")} />
              </>
            ) : null}
            {run ? <>
              <Button label={paused ? "恢复录制" : "暂停录制"} variant={paused ? "primary" : "ghost"} size="sm" disabled={busy === "pause"} onClick={() => runAction("pause")} />
              <Button label="停止抓包" variant="ghost" size="sm" disabled={busy === "stop"} onClick={() => runAction("stop")} />
            </> : null}
            {cert.exists && !cert.installed ? (
              <Button label="安装根证书" variant="secondary" size="sm" disabled={busy === "cert"} onClick={() => runAction("cert")} />
            ) : null}
            {cert.exists ? <a className="rui-btn rui-btn--ghost rui-btn--sm" href="/api/capture/cert" download>下载证书</a> : null}
            <Button label="日志" variant="ghost" size="sm" onClick={() => runAction("log")} />
            <Button label="清空结果" variant="ghost" size="sm" disabled={busy === "clear"} onClick={() => runAction("clear")} />
          </div>

          <div className="capture-meta">
            {[
              `系统代理：${d.proxy && d.proxy.enabled ? "已接管 → 127.0.0.1:" + d.port : "未接管"}`,
              `根证书：${cert.installed ? "已安装" : cert.exists ? "未安装（HTTPS 会报证书错误）" : "未生成（启动一次抓包后生成）"}`,
              `已捕获 ${Number(d.count || 0).toLocaleString("en-US")} 条`,
              "仅本机保存",
            ].join(" · ")}
          </div>

          <pre className="capture-log" id="capture-log" hidden={!showLog}>{logText}</pre>
          <p className="capture-warn">抓包会解密 HTTPS 流量（需信任 mitmproxy 根证书）。仅建议本机排障时临时开启，用完请停止；证书固定（pinning）的应用无法解密。</p>
        </div>

        <div className="clash-toolbar">
          <input type="text" className="clash-search" id="capture-search" placeholder="搜索域名 / 路径 / 进程…"
            autoComplete="off" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} />
          <input type="text" className="clash-search capture-filter-input" placeholder="域名过滤" value={hostInput} onChange={(e) => setHostInput(e.target.value)} />
          <input type="text" className="clash-search capture-filter-input" placeholder="进程过滤" value={procInput} onChange={(e) => setProcInput(e.target.value)} />
          <span className="capture-filter" id="capture-method">
            <Select options={METHOD_OPTIONS} value={filters.method} className="capture-select"
              onChange={(v) => setFilters((x) => ({ ...x, method: v }))} />
          </span>
          <span className="capture-filter" id="capture-status-sel">
            <Select options={STATUS_OPTIONS} value={filters.status} className="capture-select"
              onChange={(v) => setFilters((x) => ({ ...x, status: v }))} />
          </span>
          <Button label={showAdvanced ? "收起筛选" : "高级筛选"} variant="ghost" size="sm" onClick={() => setShowAdvanced((v) => !v)} />
          <span className="clash-count" id="capture-count">{`${flows.length} / ${total.toLocaleString("en-US")} 条`}</span>
          <a className="rui-btn rui-btn--ghost rui-btn--sm" href="/api/capture/har?limit=500" download>导出 HAR</a>
        </div>

        {showAdvanced ? (
          <div className="capture-advanced">
            <label>最小响应 <input type="number" className="capture-num" placeholder="KB" value={filters.minSize} onChange={(e) => setFilters((x) => ({ ...x, minSize: e.target.value }))} /></label>
            <label>最大响应 <input type="number" className="capture-num" placeholder="KB" value={filters.maxSize} onChange={(e) => setFilters((x) => ({ ...x, maxSize: e.target.value }))} /></label>
            <label>最短耗时 <input type="number" className="capture-num" placeholder="ms" value={filters.minDuration} onChange={(e) => setFilters((x) => ({ ...x, minDuration: e.target.value }))} /></label>
            <label>最长耗时 <input type="number" className="capture-num" placeholder="ms" value={filters.maxDuration} onChange={(e) => setFilters((x) => ({ ...x, maxDuration: e.target.value }))} /></label>
            <label><input type="checkbox" checked={filters.errorsOnly} onChange={(e) => setFilters((x) => ({ ...x, errorsOnly: e.target.checked }))} /> 只看 4xx/5xx</label>
            <label><input type="checkbox" checked={filters.hideStatic} onChange={(e) => setFilters((x) => ({ ...x, hideStatic: e.target.checked }))} /> 隐藏静态资源</label>
            <label><input type="checkbox" checked={filters.starred} onChange={(e) => setFilters((x) => ({ ...x, starred: e.target.checked }))} /> 只看收藏 ★</label>
            <label><input type="checkbox" checked={filters.includeWs} onChange={(e) => setFilters((x) => ({ ...x, includeWs: e.target.checked }))} /> 显示 WS/SSE</label>
            <Button label="重置筛选" variant="ghost" size="sm" onClick={() => {
              setFilters(EMPTY_FILTERS); setSearchInput(""); setHostInput(""); setProcInput("");
            }} />
          </div>
        ) : null}

        {selected.size ? (
          <div className="capture-batchbar">
            <span>已选 {selected.size} 条</span>
            <Button label="删除" variant="ghost" size="sm" disabled={busy === "batch"} onClick={() => batchAction("delete")} />
            <Button label="收藏 ★" variant="ghost" size="sm" disabled={busy === "batch"} onClick={() => batchAction("star")} />
            <Button label="取消收藏" variant="ghost" size="sm" disabled={busy === "batch"} onClick={() => batchAction("unstar")} />
            <Button label="生成 Clash 规则" variant="ghost" size="sm" disabled={busy === "batch"} onClick={() => batchAction("rules")} />
            <Button label="取消选择" variant="ghost" size="sm" onClick={() => setSelected(new Set())} />
          </div>
        ) : null}

        <div className="table-wrap" id="capture-flows">
          {!flows.length ? (
            <Empty description={run ? "还没有捕获到流量。去浏览器或应用里访问目标站点试试（只有走系统代理的请求会被捕获）。" : "抓包未运行。点上方「开始抓包」后再访问目标站点。"} icon="search" />
          ) : (
            <DataTable
              compact columns={flowColumns}
              rows={flows.map((r, i) => ({ ...r, __key: r.id ?? i }))}
              selectable selected={selected} onSelect={setSelected}
              rowClick={(r) => ({ title: r.url, onClick: () => openDetail(r.id) })}
            />
          )}
        </div>
        <div className="capture-more">
          <button type="button" className="rui-btn rui-btn--ghost rui-btn--sm" hidden={flows.length >= total}
            disabled={busy === "more"} onClick={() => runAction("more")}>加载更多</button>
        </div>
      </div>

      <Drawer open={detail.open} title="请求详情" onClose={() => setDetail({ open: false, loading: false, error: "", data: null })}>
        <div className="capture-detail">
          {detail.loading ? <PanelSkeleton lines={8} /> : detail.error ? (
            <ErrorBox message={detail.error} />
          ) : detail.data ? (
            <>
              <div className="inspect-kpis">
                {[
                  ["方法", f.method || "—"], ["状态", String(f.status || "—")],
                  ["耗时", f.duration ? Math.round(f.duration * 1000) + " ms" : "—"],
                  ["大小", fmtBytes((f.req_size || 0) + (f.resp_size || 0))],
                  ["进程", f.proc || "—"], ["客户端", f.client || "—"],
                  ...(f.wsKind ? [["通道", f.wsKind + (f.wsDirection ? " · " + f.wsDirection : "")]] : []),
                ].map(([k, v], i) => (
                  <div className="inspect-kpi" key={i}><span>{k}</span><b>{v}</b></div>
                ))}
              </div>

              <div className="capture-url mono" title={f.procPath || undefined}>
                {f.url || `${f.scheme || "https"}://${f.host}${f.path || ""}`}
              </div>

              <div className="capture-detail-actions">
                <Button label="复制 cURL" variant="ghost" size="sm" onClick={() => copyText(toCurl(f))} />
                <Button label="请求重放" variant="secondary" size="sm" onClick={() => openReplay(f)} />
                <Button label={f.starred ? "取消收藏" : "收藏 ★"} variant="ghost" size="sm" onClick={async () => {
                  try {
                    await starCaptureFlowApi([f.id], !f.starred);
                    setDetail((x) => ({ ...x, data: { ...f, starred: !f.starred } }));
                    loadCapture();
                  } catch (e) { toast.error("操作失败：" + e.message); }
                }} />
                <Button label="生成此域名规则" variant="ghost" size="sm" onClick={() => {
                  setRulesDlg({ open: true, busy: false, hosts: f.host || "", action: "proxy" });
                }} />
                <Button label="删除此条" variant="ghost" size="sm" onClick={async () => {
                  try {
                    await deleteCaptureFlowApi(f.id);
                    toast.info("已删除该抓包记录");
                    setDetail({ open: false, loading: false, error: "", data: null });
                    loadCapture();
                  } catch (e) { toast.error("删除失败：" + e.message); }
                }} />
              </div>

              <HeadersBlock title="请求头" headers={f.req_headers} />
              <HeadersBlock title="响应头" headers={f.resp_headers} />
              <BodyBlock title="请求正文" text={f.req_body} encoding={f.body_encoding === "base64" ? "base64" : "text"} truncated={false} isJson={isJson} id={f.id} kind="req" full={hasFullReq} />
              <BodyBlock title="响应正文" text={f.resp_body} encoding={f.body_encoding === "base64" ? "base64" : "text"} truncated={Boolean(f.body_truncated)} isJson={isJson} id={f.id} kind="resp" full={hasFullResp} />
            </>
          ) : null}
        </div>
      </Drawer>

      <Modal open={replay.open} title="请求重放" onClose={() => setReplay((r) => ({ ...r, open: false }))} width="720px">
        {replay.error ? <ErrorBox message={replay.error} /> : null}
        <label className="capture-field">方法
          <input className="capture-input" value={replay.method} onChange={(e) => setReplay((r) => ({ ...r, method: e.target.value }))} />
        </label>
        <label className="capture-field">URL
          <input className="capture-input" value={replay.url} onChange={(e) => setReplay((r) => ({ ...r, url: e.target.value }))} />
        </label>
        <label className="capture-field">请求头（JSON）
          <textarea className="capture-textarea" rows={6} value={replay.headers} onChange={(e) => setReplay((r) => ({ ...r, headers: e.target.value }))} />
        </label>
        <label className="capture-field">请求体
          <textarea className="capture-textarea" rows={6} value={replay.body} onChange={(e) => setReplay((r) => ({ ...r, body: e.target.value }))} />
        </label>
        <div className="capture-detail-actions">
          <Button label="复制为 cURL" variant="ghost" size="sm" onClick={() => copyText(toCurl(detail.data || {}, replay))} />
          <Button label="发送重放" variant="primary" size="sm" disabled={replay.busy} onClick={doReplay} />
        </div>
        {replay.result ? (
          <div className="replay-result">
            <b>HTTP {replay.result.status} {replay.result.statusText || ""}</b> · {fmtBytes(replay.result.size || 0)}
            <pre className="capture-pre">{replay.result.bodyPreview || "（无响应体）"}</pre>
          </div>
        ) : null}
      </Modal>

      <Modal open={rulesDlg.open} title="从域名生成 Clash 规则" onClose={() => setRulesDlg((r) => ({ ...r, open: false }))} width="520px">
        <p className="dim">每行一个域名，将生成 <code>DOMAIN,域名,{rulesDlg.action === "proxy" ? "默认代理组" : rulesDlg.action === "direct" ? "DIRECT" : "REJECT"}</code> 规则并写入当前 profile 热重载。</p>
        <textarea className="capture-textarea" rows={10} value={rulesDlg.hosts} onChange={(e) => setRulesDlg((r) => ({ ...r, hosts: e.target.value }))} />
        <div className="capture-detail-actions">
          <Select options={[
            { value: "proxy", label: "走代理（默认代理组）" },
            { value: "direct", label: "直连 DIRECT" },
            { value: "reject", label: "拒绝 REJECT" },
          ]} value={rulesDlg.action} onChange={(v) => setRulesDlg((r) => ({ ...r, action: v }))} />
          <Button label="生成并写入" variant="primary" size="sm" disabled={rulesDlg.busy} onClick={doRules} />
        </div>
      </Modal>
    </div>
  );
}
