import React, { useMemo, useRef, useState } from "react";
import { Button, DataTable, Empty } from "../components/ui.jsx";
import { closeAllConnsApi, closeConnApi } from "../api.js";
import { fmtBytes, fmtDur, isDirect, splitNodeLabel } from "../format.js";
import { toast } from "../vendor/richuff-ui/vanilla/index.js";

const FLOW_LIMIT = 10;

function groupChain(rows) {
  const map = new Map();
  for (const c of rows) {
    const key = c.proc + "\u0000" + c.host + "\u0000" + (c.proxy || "");
    let g = map.get(key);
    if (!g) {
      g = {
        proc: c.proc, host: c.host, proxy: c.proxy, rule: c.rule,
        rulePayload: c.rulePayload, network: c.network || "tcp",
        up: 0, down: 0, count: 0, dur: 0, lastStart: 0, ids: [],
      };
      map.set(key, g);
    }
    g.ids.push(c.id);
    g.up += c.up || 0;
    g.down += c.down || 0;
    g.count++;
    if ((c.dur || 0) > g.dur) g.dur = c.dur || 0;
    const startedAt = c.start ? new Date(c.start).getTime() : 0;
    if (Number.isFinite(startedAt) && startedAt > g.lastStart) g.lastStart = startedAt;
  }
  return [...map.values()].sort((a, b) => (b.lastStart - a.lastStart) || ((b.up + b.down) - (a.up + a.down)));
}

function matchChain(c, state) {
  if (state.exit === "proxied" && isDirect(c.proxy)) return false;
  if (state.exit === "direct" && !isDirect(c.proxy)) return false;
  if (state.rule && c.rule !== state.rule) return false;
  if (state.q) {
    const q = state.q.toLowerCase();
    const hay = [c.proc, c.host, c.proxy, c.rule, c.rulePayload].join(" ").toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

function recentAlertSet(events) {
  const set = new Set();
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const e of (events || [])) {
    if (e.kind !== "alert" || (e.ts || 0) < cutoff) continue;
    const m = String(e.message || "").match(/流量异常：(.+?)\s*→\s*([^\s]+)/);
    if (m) set.add(m[1] + "\u0000" + m[2]);
  }
  return set;
}

function buildProxyGroupMap(groups) {
  const map = new Map();
  const scored = (groups || []).map((g) => {
    let score = 0;
    if (g.name.includes("选择节点")) score = 100;
    else if (/节点|Proxy|出口|自动|Auto/i.test(g.name)) score = 50;
    else if (g.name === "GLOBAL") score = 10;
    return { ...g, score };
  }).sort((a, b) => b.score - a.score);
  for (const g of scored) {
    if (g.now && !map.has(g.now)) map.set(g.now, g.name);
  }
  return map;
}

function FlowNode({ kind, name, sub, cls = "", title, onClick }) {
  return (
    <button type="button" className={"node" + (cls ? " " + cls : "")} title={title} onClick={onClick}>
      <div className="node-kind">{kind}</div>
      <div className="node-name">{name}</div>
      <div className="node-sub">{sub || "—"}</div>
    </button>
  );
}

function FlowEdge({ top, lineCls, thickness, tagText, tagCls = "", title, onTagClick }) {
  const tagProps = onTagClick
    ? { type: "button", onClick: onTagClick, title: `按规则 ${tagText} 筛选（再点取消）` }
    : {};
  return (
    <div className="edge" title={title}>
      <div className="edge-label">{top}</div>
      <div className={"edge-line " + lineCls} style={{ "--edge-w": thickness + "px" }} />
      {onTagClick
        ? <button {...tagProps} className={"edge-tag" + (tagCls ? " " + tagCls : "")}>{tagText}</button>
        : <div className={"edge-tag" + (tagCls ? " " + tagCls : "")}>{tagText}</div>}
    </div>
  );
}

export default function ChainPage({ active, data, store, onInspect }) {
  const isServer = data?.mode === "server";
  const [showAllFlows, setShowAllFlows] = useState(false);
  const closingRef = useRef(new Set());
  const [, force] = useState(0);

  const state = { q: store.q, exit: store.exit, rule: store.rule, filter: store.filter };
  const rows = useMemo(() => {
    let list = ((data && data.active) || []).filter((c) => matchChain(c, state));
    if (state.filter === "proxied") list = list.filter((c) => !isDirect(c.proxy));
    if (state.filter === "direct") list = list.filter((c) => isDirect(c.proxy));
    return list;
  }, [data, state.q, state.exit, state.rule, state.filter]);

  const grouped = useMemo(() => groupChain(rows), [rows]);
  const alerts = useMemo(() => recentAlertSet(data && data.events), [data]);
  const totalTraffic = grouped.reduce((s, g) => s + g.up + g.down, 0) || 1;
  const maxTotal = Math.max(...grouped.map((g) => g.up + g.down), 1);
  const groupMap = useMemo(() => buildProxyGroupMap(data && data.status && data.status.groups), [data]);
  const visibleFlows = showAllFlows ? grouped : grouped.slice(0, FLOW_LIMIT);
  const filtered = Boolean(store.q || store.exit || store.rule) || store.filter !== "all";

  const applyFlow = (val) => {
    if (val === "DIRECT") store.setFilters({ exit: store.exit === "direct" ? "" : "direct" });
    else store.setFilters({ q: store.q === val ? "" : val });
  };

  const closeIds = async (ids, key) => {
    if (!ids.length || closingRef.current.has(key)) return;
    closingRef.current.add(key);
    force((n) => n + 1);
    let ok = 0, fail = 0;
    try {
      for (const id of ids) {
        try { await closeConnApi(id); ok++; } catch { fail++; }
      }
      if (ok && !fail) toast.success(`已断开 ${ok} 条连接`);
      else if (ok) toast.warning(`已断开 ${ok} 条，${fail} 条失败`);
      else toast.error("断开失败：内核未响应");
    } finally {
      closingRef.current.delete(key);
      force((n) => n + 1);
    }
  };

  const closeAll = async (key) => {
    if (closingRef.current.has(key)) return;
    closingRef.current.add(key);
    force((n) => n + 1);
    try {
      await closeAllConnsApi();
      toast.success("已断开全部连接");
    } catch (e) {
      toast.error("断开全部失败：" + e.message);
    } finally {
      closingRef.current.delete(key);
      force((n) => n + 1);
    }
  };

  return (
    <div className={"rui-card panel" + (active ? "" : " is-hidden")} id="panel-chain">
      <div className="rui-card__header panel-head">
        <div>
          <div className="panel-title-row">
            <h2 className="rui-card__title">实时转发链路</h2>
            <span className="chain-summary mono" id="chain-summary">
              {rows.length ? `${grouped.length} 条链路 · ${rows.length} 连接` : "0 条链路"}
            </span>
          </div>
          <p className="panel-desc">进程 → 域名 → 出口节点的有向路径，线宽按流量缩放。点击任意节点可直接按该对象筛选。</p>
        </div>
        <div className="panel-head-tools">
          <div className="flow-legend" aria-label="链路图例">
            <span><i className="legend-dot is-proxy" />代理</span>
            <span><i className="legend-dot is-direct" />直连</span>
            <span><i className="legend-dot is-rule" />规则命中</span>
            <span><i className="legend-dot is-alert" />异常</span>
          </div>
          <div className="seg" id="chain-filter">
            {[
              { f: "all", label: "全部" },
              { f: "proxied", label: "已代理" },
              { f: "direct", label: "直连" },
            ].map((o) => (
              <button
                key={o.f}
                type="button"
                className={"seg-btn" + (store.filter === o.f ? " is-active" : "")}
                data-f={o.f}
                onClick={() => store.setFilters({ filter: o.f }, { refreshNow: false })}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="rui-card__body panel-body chain-body">
        <div className="flow-stage" id="chain-list">
          {!rows.length ? (
            <Empty
              description={filtered
                ? "当前筛选条件下没有正在进行的连接，历史流量可在「原始台账」里查。"
                : "有程序发起网络请求时，这里会实时绘制 进程 → 域名 → 出口 的有向链路流向图。"}
              icon={filtered ? "search" : "network"}
            />
          ) : visibleFlows.map((g, i) => {
            const direct = isDirect(g.proxy);
            const isAlert = alerts.has(g.proc + "\u0000" + g.host);
            const bytes = g.up + g.down;
            const share = Math.max(0, Math.min(100, (bytes / totalTraffic) * 100));
            const thickness = (2 + Math.sqrt(bytes / maxTotal) * 3).toFixed(1);
            const isMatchRule = !g.rule || /^match$/i.test(g.rule);
            const exitSplit = direct ? { main: "DIRECT", sub: "直连" } : splitNodeLabel(g.proxy);
            const viaGroup = direct ? "直连通道" : (groupMap.get(g.proxy) || "代理通道");
            const hostSub = [(g.network || "tcp").toUpperCase(), g.rulePayload || null].filter(Boolean).join(" · ");
            const lineCls = isAlert ? "is-alert" : (direct ? "direct" : "proxied");
            return (
              <div key={i} className={"flow-row" + (isAlert ? " is-alert-row" : "")}>
                <FlowNode
                  kind="进程"
                  name={g.proc}
                  sub={`${g.count} 连接 · ${fmtDur(g.dur)}`}
                  cls={isAlert ? "is-alert" : (direct ? "is-direct" : "")}
                  title={`进程：${g.proc}（${g.count} 条活跃连接，持续 ${fmtDur(g.dur)}）— 点击筛选`}
                  onClick={() => applyFlow(g.proc)}
                />
                <FlowEdge
                  top={<><b>{fmtBytes(g.down)}</b> ↓</>}
                  lineCls={lineCls}
                  thickness={thickness}
                  tagText={g.rule || "Match"}
                  tagCls={isAlert ? "is-alert" : (isMatchRule ? "is-muted" : "is-rule")}
                  title={`下行 ${fmtBytes(g.down)} · 上行 ${fmtBytes(g.up)} · 命中规则 ${g.rule || "Match"}${g.rulePayload ? " / " + g.rulePayload : ""}`}
                  onTagClick={() => store.toggleRule(g.rule || "Match")}
                />
                <FlowNode
                  kind="域名"
                  name={g.host}
                  sub={hostSub}
                  cls={isAlert ? "is-alert" : ""}
                  title={`域名：${g.host}（${hostSub}）— 点击筛选`}
                  onClick={() => applyFlow(g.host)}
                />
                <FlowEdge
                  top={<><b>{fmtBytes(bytes)}</b>{share >= 1 ? ` · ${share.toFixed(0)}%` : ""}</>}
                  lineCls={lineCls}
                  thickness={thickness}
                  tagText={viaGroup}
                  tagCls={direct ? "is-muted" : "is-group"}
                  title={`总流量 ${fmtBytes(bytes)}（占当前活跃 ${share.toFixed(1)}%）· 经由 ${viaGroup}`}
                />
                <FlowNode
                  kind={direct ? "出口" : "出口节点"}
                  name={exitSplit.main}
                  sub={exitSplit.sub || (direct ? "直连" : "已代理")}
                  cls={isAlert ? "is-alert" : (direct ? "is-direct" : "is-exit")}
                  title={`出口：${direct ? "DIRECT（直连）" : g.proxy} — 点击筛选`}
                  onClick={() => applyFlow(direct ? "DIRECT" : g.proxy)}
                />
              </div>
            );
          })}
          {grouped.length > FLOW_LIMIT ? (
            <div className="flow-more">
              <button type="button" className="flow-more-btn" onClick={() => setShowAllFlows((v) => !v)}>
                {showAllFlows
                  ? `收起至前 ${FLOW_LIMIT} 条主要链路`
                  : `展开其余 ${grouped.length - FLOW_LIMIT} 条活跃链路（共 ${grouped.length} 条）`}
              </button>
            </div>
          ) : null}
        </div>

        {rows.length ? (
          <div className="chain-detail-section" id="chain-detail-section">
            <div className="chain-detail-head">
              <span className="spec-sub-label">活跃链路明细</span>
              <span className="dim mono" id="chain-detail-count">共 {grouped.length} 条 · 总计 {fmtBytes(totalTraffic)}</span>
              {!isServer ? (
                <button
                  type="button"
                  className="kill-btn kill-btn--all"
                  title="断开当前全部活跃连接（内核会立即关闭所有连接）"
                  disabled={closingRef.current.has("__all__")}
                  onClick={() => closeAll("__all__")}
                >
                  {closingRef.current.has("__all__") ? "断开中…" : "断开全部"}
                </button>
              ) : null}
            </div>
            <div className="table-wrap" id="chain-detail-table">
              <DataTable
                compact
                columns={[
                  {
                    title: "进程 → 域名",
                    titleOf: (r) => `${r.proc} → ${r.host}`,
                    render: (r) => {
                      const direct = isDirect(r.proxy);
                      const isAlert = alerts.has(r.proc + "\u0000" + r.host);
                      const dotCls = isAlert ? "is-alert" : (direct ? "is-direct" : "is-proxy");
                      return (
                        <span className="cell-flow-pair">
                          <i className={"sig-dot " + dotCls} />
                          <b className="cell-proc">{r.proc}</b>
                          <span className="dim">→</span>
                          <span className="cell-host">{r.host}</span>
                        </span>
                      );
                    },
                  },
                  {
                    title: "规则",
                    width: "214px",
                    titleOf: (r) => (r.rulePayload ? `${r.rule}/${r.rulePayload}` : (r.rule || "Match")),
                    render: (r) => {
                      const isMatch = !r.rule || /^match$/i.test(r.rule);
                      const text = r.rulePayload ? `${r.rule}/${r.rulePayload}` : (r.rule || "Match");
                      return (
                        <button
                          type="button"
                          className={"sig-tag is-wrap " + (isMatch ? "is-muted" : "is-rule")}
                          title={`按 ${r.rule || "Match"} 筛选`}
                          onClick={(e) => { e.stopPropagation(); store.toggleRule(r.rule || "Match"); }}
                        >
                          {text}
                        </button>
                      );
                    },
                  },
                  {
                    title: "出口",
                    width: "152px",
                    titleOf: (r) => (isDirect(r.proxy) ? "直连" : r.proxy),
                    render: (r) => {
                      const direct = isDirect(r.proxy);
                      const sp = direct ? { main: "DIRECT" } : splitNodeLabel(r.proxy);
                      return <span className={"cell-mono " + (direct ? "dim" : "is-accent")}>{sp.main}</span>;
                    },
                  },
                  { title: "下行", align: "right", width: "78px", sortValue: (r) => r.down || 0, render: (r) => <span className="num-down">{fmtBytes(r.down)}</span> },
                  { title: "上行", align: "right", width: "78px", sortValue: (r) => r.up || 0, render: (r) => <span className="num-up">{fmtBytes(r.up)}</span> },
                  { title: "连接", align: "right", width: "54px", sortValue: (r) => r.count || 0, render: (r) => r.count },
                  { title: "持续", align: "right", width: "62px", sortValue: (r) => r.dur || 0, render: (r) => <span className="cell-mono dim">{fmtDur(r.dur)}</span> },
                  ...(!isServer ? [{
                    title: "操作",
                    align: "right",
                    width: "72px",
                    sortable: false,
                    titleOf: () => "断开这条链路下的所有连接",
                    render: (r) => {
                      const key = r.ids.join(",");
                      const busy = closingRef.current.has(key);
                      return (
                        <button
                          type="button"
                          className="kill-btn"
                          title={`断开 ${r.proc} → ${r.host} 的 ${r.ids.length} 条连接`}
                          disabled={busy}
                          onClick={(e) => { e.stopPropagation(); closeIds(r.ids, key); }}
                        >
                          {busy ? "断开中…" : "断开"}
                        </button>
                      );
                    },
                  }] : []),
                ]}
                rows={grouped.map((g, i) => ({ ...g, __key: i }))}
                rowClick={(r) => ({
                  title: `点击按 ${r.host} 筛选`,
                  onClick: () => store.setFilters({ q: r.host }),
                })}
              />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
