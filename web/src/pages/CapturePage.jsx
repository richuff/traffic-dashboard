import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, DataTable, Drawer, Empty, ErrorBox, PanelSkeleton, Select } from "../components/ui.jsx";
import { captureActionApi, deleteCaptureFlowApi, fetchCaptureFlowApi, fetchCaptureFlowsApi, fetchClashApi } from "../api.js";
import { fmtBytes, fmtTime } from "../format.js";
import { toast } from "../vendor/richuff-ui/vanilla/index.js";

const PAGE_SIZE = 100;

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

function shortPath(p) {
  const s = String(p || "");
  return s.length > 60 ? s.slice(0, 57) + "…" : s;
}

function prettyJson(text) {
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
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

function BodyBlock({ title, text, encoding, truncated, isJson }) {
  return (
    <section className="capture-detail-sec">
      <h4 className="stats-block-title">
        {title}
        {encoding === "base64" ? "（二进制 · base64）" : ""}
        {truncated ? " · 仅预览前 8 KB" : ""}
      </h4>
      <pre className="capture-pre">
        {!text ? "（空）" : (encoding === "base64" ? text : (isJson ? prettyJson(text) : text))}
      </pre>
    </section>
  );
}

export default function CapturePage({ active }) {
  const [statusData, setStatusData] = useState(null);
  const [flows, setFlows] = useState([]);
  const [total, setTotal] = useState(0);
  const [filters, setFilters] = useState({ q: "", method: "", status: "" });
  const [searchInput, setSearchInput] = useState("");
  const [useProxy, setUseProxy] = useState(true);
  const [logOpen, setLogOpen] = useState(false);
  const [busy, setBusy] = useState("");
  const [detail, setDetail] = useState({ open: false, loading: false, error: "", data: null });

  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const offsetRef = useRef(0);
  const seqRef = useRef(0);
  const searchTimer = useRef(0);

  const loadCapture = useCallback(async ({ append = false, poll = false } = {}) => {
    const seq = ++seqRef.current;
    try {
      const statusReq = fetchClashApi("capture", { priority: true });
      const flowsReq = (poll && offsetRef.current > 0)
        ? Promise.resolve(null)
        : fetchCaptureFlowsApi({
          q: filtersRef.current.q,
          method: filtersRef.current.method,
          status: filtersRef.current.status,
          limit: PAGE_SIZE,
          offset: append ? offsetRef.current + PAGE_SIZE : 0,
        });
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
  }, []);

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

  const runAction = async (action) => {
    if (action === "log") { setLogOpen((v) => !v); return; }
    if (action === "more") {
      setBusy("more");
      await loadCapture({ append: true });
      setBusy("");
      return;
    }
    setBusy(action);
    try {
      if (action === "start") {
        await captureActionApi("start", { proxy: useProxy });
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
        setFlows([]); setTotal(0); offsetRef.current = 0;
        toast.info("已清空抓包结果");
      }
    } catch (err) {
      toast.error("操作失败：" + err.message);
    } finally {
      setBusy("");
      loadCapture();
    }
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

  const d = statusData || {};
  const run = Boolean(d.running);
  const inst = Boolean(d.installed);
  const install = d.install || {};
  const cert = d.cert || {};
  const showLog = install.running || install.error || d.running || logOpen;
  const logText = (install.log || "") + (d.log && d.log.length ? "\n" + d.log.join("\n") : "");

  const flowColumns = useMemo(() => [
    { title: "时间", width: "72px", render: (r) => <span className="cell-mono dim">{fmtTime(r.ts)}</span> },
    { title: "方法", width: "58px", render: (r) => <span className="capture-method">{r.method}</span> },
    { title: "域名", width: "170px", titleOf: (r) => r.host, render: (r) => <span className="cell-name">{r.host || "—"}</span> },
    { title: "路径", titleOf: (r) => r.path, render: (r) => <span className="cell-mono dim">{shortPath(r.path)}</span> },
    { title: "进程", width: "118px", titleOf: (r) => r.procPath || r.proc, render: (r) => <span className="cell-name dim">{r.proc || "—"}</span> },
    { title: "状态", width: "56px", align: "right", render: (r) => <span className="cell-mono">{r.status || "—"}</span> },
    { title: "类型", width: "104px", titleOf: (r) => r.contentType, render: (r) => <span className="cell-mono dim">{(r.contentType || "").split(";")[0]}</span> },
    { title: "请求", width: "68px", align: "right", render: (r) => fmtBytes(r.reqSize) },
    { title: "响应", width: "68px", align: "right", render: (r) => fmtBytes(r.respSize) },
    { title: "耗时", width: "62px", align: "right", render: (r) => (r.duration ? Math.round(r.duration * 1000) + " ms" : "—") },
  ], []);

  const f = detail.data || {};
  const ctype = String(f.content_type || "").toLowerCase();
  const isJson = ctype.includes("json");

  return (
    <div className={"rui-card panel" + (active ? "" : " is-hidden")} id="panel-capture">
      <div className="rui-card__header panel-head">
        <div>
          <h2 className="rui-card__title">内容抓包</h2>
          <p className="panel-desc">通过本机 mitmproxy 解密 HTTPS，查看请求 / 响应正文与头部。仅捕获走系统代理的流量，排障结束请点「停止抓包」。</p>
        </div>
      </div>
      <div className="rui-card__body panel-body">
        <div className="capture-status" id="capture-status">
          <div className="capture-state">
            <span className={"capture-dot " + (run ? "is-on" : "is-off")} />
            <b>{run ? "抓包运行中" : "抓包未运行"}</b>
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
            {run ? <Button label="停止抓包" variant="ghost" size="sm" disabled={busy === "stop"} onClick={() => runAction("stop")} /> : null}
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
          <input
            type="text"
            className="clash-search"
            id="capture-search"
            placeholder="搜索域名 / 路径 / 进程…"
            autoComplete="off"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
          <span className="capture-filter" id="capture-method">
            <Select
              options={METHOD_OPTIONS}
              value={filters.method}
              className="capture-select"
              onChange={(v) => setFilters((x) => ({ ...x, method: v }))}
            />
          </span>
          <span className="capture-filter" id="capture-status-sel">
            <Select
              options={STATUS_OPTIONS}
              value={filters.status}
              className="capture-select"
              onChange={(v) => setFilters((x) => ({ ...x, status: v }))}
            />
          </span>
          <span className="clash-count" id="capture-count">{`${flows.length} / ${total.toLocaleString("en-US")} 条`}</span>
          <a className="rui-btn rui-btn--ghost rui-btn--sm" href="/api/capture/har?limit=500" download>导出 HAR</a>
        </div>

        <div className="table-wrap" id="capture-flows">
          {!flows.length ? (
            <Empty
              description={run
                ? "还没有捕获到流量。去浏览器或应用里访问目标站点试试（只有走系统代理的请求会被捕获）。"
                : "抓包未运行。点上方「开始抓包」后再访问目标站点。"}
              icon="search"
            />
          ) : (
            <DataTable
              compact
              columns={flowColumns}
              rows={flows.map((r, i) => ({ ...r, __key: r.id ?? i }))}
              rowClick={(r) => ({ title: r.url, onClick: () => openDetail(r.id) })}
            />
          )}
        </div>
        <div className="capture-more">
          <button
            type="button"
            className="rui-btn rui-btn--ghost rui-btn--sm"
            hidden={flows.length >= total}
            disabled={busy === "more"}
            onClick={() => runAction("more")}
          >
            加载更多
          </button>
        </div>
      </div>

      <Drawer
        open={detail.open}
        title="请求详情"
        onClose={() => setDetail({ open: false, loading: false, error: "", data: null })}
      >
        <div className="capture-detail">
          {detail.loading ? <PanelSkeleton lines={8} /> : detail.error ? (
            <ErrorBox message={detail.error} />
          ) : detail.data ? (
            <>
              <div className="inspect-kpis">
                {[
                  ["方法", f.method || "—"],
                  ["状态", String(f.status || "—")],
                  ["耗时", f.duration ? Math.round(f.duration * 1000) + " ms" : "—"],
                  ["大小", fmtBytes((f.req_size || 0) + (f.resp_size || 0))],
                  ["进程", f.proc || "—"],
                  ["客户端", f.client || "—"],
                ].map(([k, v], i) => (
                  <div className="inspect-kpi" key={i}><span>{k}</span><b>{v}</b></div>
                ))}
              </div>

              <div className="capture-url mono" title={f.procPath || undefined}>
                {f.url || `${f.scheme || "https"}://${f.host}${f.path || ""}`}
              </div>

              <div className="capture-detail-actions">
                <Button label="复制 cURL" variant="ghost" size="sm" onClick={() => copyText(toCurl(f))} />
                {f.hasReqBody ? (
                  <a className="rui-btn rui-btn--ghost rui-btn--sm" href={`/api/capture/body?id=${encodeURIComponent(f.id)}&kind=req`}>下载请求正文</a>
                ) : null}
                {f.hasRespBody ? (
                  <a className="rui-btn rui-btn--ghost rui-btn--sm" href={`/api/capture/body?id=${encodeURIComponent(f.id)}&kind=resp`}>下载响应正文</a>
                ) : null}
                <Button
                  label="删除此条"
                  variant="ghost"
                  size="sm"
                  onClick={async () => {
                    try {
                      await deleteCaptureFlowApi(f.id);
                      toast.info("已删除该抓包记录");
                      setDetail({ open: false, loading: false, error: "", data: null });
                      loadCapture();
                    } catch (e) {
                      toast.error("删除失败：" + e.message);
                    }
                  }}
                />
              </div>

              <HeadersBlock title="请求头" headers={f.req_headers} />
              <HeadersBlock title="响应头" headers={f.resp_headers} />
              <BodyBlock title="请求正文" text={f.req_body} encoding={f.body_encoding === "base64" ? "base64" : "text"} truncated={false} isJson={isJson} />
              <BodyBlock title="响应正文" text={f.resp_body} encoding={f.body_encoding === "base64" ? "base64" : "text"} truncated={Boolean(f.body_truncated)} isJson={isJson} />
            </>
          ) : null}
        </div>
      </Drawer>
    </div>
  );
}
