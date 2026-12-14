import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, DataTable, Drawer, Empty, ErrorBox, Icon, PanelSkeleton, Progress, Select } from "../components/ui.jsx";
import {
  delayLevel,
  detectRegion,
  fmtBytes,
  fmtBytesParts,
  fmtDate,
  fmtTime,
  isAbortError,
  isDirect,
  lastDelay,
  splitNodeLabel,
} from "../format.js";
import {
  clearCheckinCookieApi,
  delayBatchApi,
  delayNodeApi,
  fetchBudgetApi,
  fetchCheckinApi,
  fetchClashApi,
  fetchClashFileApi,
  markCheckinDoneApi,
  probeCheckinApi,
  runCheckinApi,
  saveBudgetApi,
  saveCheckinCookieApi,
  saveRuleApi,
  saveSubscriptionApi,
  selectProxyApi,
} from "../api.js";
import { toast } from "../vendor/richuff-ui/vanilla/index.js";

const GB = 1024 ** 3;
const FILE_LINE_H = 20;
const FILE_OVERSCAN = 15;

const VIEWS = [
  { value: "status", label: "状态" },
  { value: "proxies", label: "代理" },
  { value: "rules", label: "规则" },
  { value: "files", label: "配置文件" },
  { value: "quota", label: "流量余额" },
];

const RULE_TYPE_OPTIONS = [
  { value: "DOMAIN", label: "DOMAIN · 精确域名" },
  { value: "DOMAIN-SUFFIX", label: "DOMAIN-SUFFIX · 域名后缀" },
  { value: "DOMAIN-KEYWORD", label: "DOMAIN-KEYWORD · 域名关键词" },
  { value: "IP-CIDR", label: "IP-CIDR · IPv4 网段" },
  { value: "IP-CIDR6", label: "IP-CIDR6 · IPv6 网段" },
  { value: "GEOIP", label: "GEOIP · IP 归属地" },
  { value: "GEOSITE", label: "GEOSITE · 域名集合" },
  { value: "PROCESS-NAME", label: "PROCESS-NAME · 进程名" },
];

/* ── 基础展示组件 ─────────────────────────────────────────── */

function Readout({ label, value, sub, cls = "", live = false, offline = false, valueTitle }) {
  return (
    <div className={"readout" + (cls ? " " + cls : "")}>
      <div className="readout-label">
        {live ? <span className={"pulse" + (offline ? " is-offline" : "")} /> : null}
        {label}
      </div>
      <div className="readout-value" title={valueTitle}>{value}</div>
      <div className="readout-sub mono" title={sub || ""}>{sub || "—"}</div>
    </div>
  );
}

function KVGrid({ items }) {
  return (
    <div className="kv-grid">
      {items.map((it, i) => (
        <div className={"kv" + (it.wide ? " kv--stack" : "")} key={i}>
          <span>{it.k}</span>
          <b data-tone={it.tone || undefined}>{it.v == null || it.v === "" ? "—" : it.v}</b>
        </div>
      ))}
    </div>
  );
}

function tone(on) {
  return on ? "on" : "off";
}

/* ── 代理组列表 ───────────────────────────────────────────── */

function resolveProxyChain(startName, groupMap) {
  const chain = [];
  const visited = new Set([startName]);
  let cur = groupMap.get(startName);
  while (cur && cur.now) {
    chain.push(cur.now);
    if (visited.has(cur.now)) break;
    visited.add(cur.now);
    cur = groupMap.get(cur.now);
  }
  return chain;
}

function ProxyGroupList({ groups, allGroups, expanded, onToggle, busy, onGroupSpeed, onSwitch, onDetail, readOnly = false }) {
  if (!groups || !groups.length) {
    return <Empty description="暂无代理组数据" icon="inbox" />;
  }
  const groupMap = new Map();
  for (const g of (allGroups || groups)) groupMap.set(g.name, g);

  return (
    <div className="clash-group-list">
      {groups.map((g) => {
        const candidates = Array.isArray(g.all) ? g.all : [];
        const isExpanded = expanded.has(g.name);
        const chain = resolveProxyChain(g.name, groupMap);
        const gKey = "group:" + g.name;
        const busyText = busy[gKey];
        return (
          <div className={"clash-group-item" + (isExpanded ? " is-expanded" : "")} key={g.name}>
            <button
              type="button"
              className="clash-group-btn"
              data-group={g.name}
              aria-expanded={isExpanded}
              title={candidates.length ? "点击展开/收起全部候选节点" : g.name}
              onClick={() => onToggle(g.name)}
            >
              <span className="clash-group-caret">▸</span>
              <span className="clash-group-name" title={g.name + (g.type ? " (" + g.type + ")" : "")}>
                {g.name} <small>{g.type || ""}</small>
              </span>
              <span className="clash-group-chain" title={chain.length ? "当前链路：" + [g.name, ...chain].join(" › ") : ""}>
                {chain.length
                  ? chain.map((step, i) => (
                    <React.Fragment key={i}>
                      {i > 0 ? <span className="clash-chain-sep">›</span> : null}
                      <span className={"clash-chain-step" + (i === chain.length - 1 ? " is-leaf" : "")}>{step}</span>
                    </React.Fragment>
                  ))
                  : "—"}
              </span>
              <span className="clash-group-meta">{candidates.length || g.count || 0} 个候选</span>
            </button>
            {!readOnly ? (
              <button
                type="button"
                className="kill-btn kill-btn--speed clash-group-speed"
                title={`对「${g.name}」的全部候选节点测速（8 并发）`}
                disabled={Boolean(busyText)}
                onClick={() => onGroupSpeed(g.name)}
              >
                {busyText || "测速"}
              </button>
            ) : null}
            {isExpanded && candidates.length ? (
              <div className="clash-group-candidates">
                {candidates.map((c) => {
                  const isCurrent = c === g.now;
                  const sKey = `switch:${g.name}:${c}`;
                  return (
                    <div className={"clash-cand" + (isCurrent ? " is-current" : "")} key={c}>
                      <button
                        type="button"
                        className="clash-cand__pick"
                        title={readOnly ? `${c}${isCurrent ? "（当前使用）" : ""}` : (isCurrent ? `${c}（当前使用）` : `点击把「${g.name}」切换到「${c}」`)}
                        disabled={readOnly || Boolean(busy[sKey])}
                        onClick={() => { if (!readOnly) onSwitch(g.name, c, isCurrent); }}
                      >
                        {busy[sKey] || c}
                      </button>
                      {!readOnly ? (
                        <button type="button" className="clash-cand__info" title={`查看 ${c} 详情`} onClick={() => onDetail(c)}>
                          详情
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/* ── 节点展示 ─────────────────────────────────────────────── */

function sortProxyNodes(nodes, mode) {
  if (mode === "default") return nodes;
  const list = nodes.slice();
  if (mode === "name") return list.sort((a, b) => String(a.name).localeCompare(String(b.name), "zh-CN"));
  return list.sort((a, b) => {
    const da = lastDelay(a);
    const db = lastDelay(b);
    if (da == null && db == null) return String(a.name).localeCompare(String(b.name), "zh-CN");
    if (da == null) return 1;
    if (db == null) return -1;
    return mode === "delay-desc" ? db - da : da - db;
  });
}

function GroupedNodes({ nodes, activeSet, onDetail }) {
  const buckets = new Map();
  for (const n of nodes) {
    const r = detectRegion(n.name);
    let b = buckets.get(r.key);
    if (!b) { b = { region: r, items: [] }; buckets.set(r.key, b); }
    b.items.push(n);
  }
  const ordered = [...buckets.values()].sort((a, b) => (a.region.order || 50) - (b.region.order || 50));

  return (
    <div className="region-groups">
      {ordered.map(({ region, items }) => {
        const aliveCount = items.filter((x) => x.alive).length;
        const delays = items.map(lastDelay).filter((x) => x != null);
        const minDelay = delays.length ? Math.min(...delays) : null;
        return (
          <div className="region-card" key={region.key}>
            <div className="region-head">
              <span className="region-title">{region.flag} {region.label}</span>
              <span className="region-meta">
                <span>{aliveCount}/{items.length} 正常</span>
                {minDelay != null ? <span className={"delay-pill " + delayLevel(minDelay)}>最低 {minDelay} ms</span> : null}
              </span>
            </div>
            <div className="node-card-grid">
              {items.map((n) => {
                const ms = lastDelay(n);
                const isCurrent = activeSet.has(n.name);
                return (
                  <button
                    type="button"
                    className={"node-card" + (isCurrent ? " is-current" : "") + (n.alive ? "" : " is-dead")}
                    key={n.name}
                    title={`${n.name} · ${n.type}${ms != null ? " · " + ms + " ms" : ""}`}
                    onClick={() => onDetail(n.name)}
                  >
                    <div className="node-card__top">
                      <span className="node-card__name">{n.name}</span>
                      <span className={"node-card__dot " + (n.alive ? "is-alive" : "is-dead")} aria-hidden="true" />
                    </div>
                    <div className="node-card__meta">
                      <span className="cell-tag">{n.type || "—"}</span>
                      <span className={"delay-val " + delayLevel(ms)}>{ms != null ? ms + " ms" : "—"}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const flatNodeColumns = (onDetail) => [
  {
    title: "节点名",
    titleOf: (r) => r.name,
    render: (r) => (
      <span className="cell-with-dot">
        <i className={"sig-dot " + (r.alive ? "is-alive" : "is-alert")} />
        <span className="cell-name">{r.name}</span>
      </span>
    ),
  },
  { title: "地区", width: "92px", sortValue: (r) => detectRegion(r.name).label, render: (r) => { const rg = detectRegion(r.name); return `${rg.flag} ${rg.label}`; } },
  { title: "类型", width: "110px", sortValue: (r) => r.type || "", render: (r) => <span className="cell-tag">{r.type}</span> },
  { title: "状态", width: "76px", sortValue: (r) => (r.alive ? 1 : 0), render: (r) => <span className={"cell-tag " + (r.alive ? "is-ok" : "is-err")}>{r.alive ? "正常" : "失效"}</span> },
  {
    title: "延迟",
    align: "right",
    width: "88px",
    sortValue: (r) => {
      const ms = lastDelay(r);
      return ms == null ? null : ms; // 无延迟数据的节点无论升降序都排最后
    },
    render: (r) => {
      const ms = lastDelay(r);
      return ms != null ? <span className={"cell-mono delay-val " + delayLevel(ms)}>{ms} ms</span> : <span className="dim">—</span>;
    },
  },
  {
    title: "供应商",
    width: "120px",
    titleOf: (r) => r.provider || "",
    render: (r) => <span className="dim">{r.provider || "—"}</span>,
  },
];

/* ── 配置文件查看器（虚拟滚动）──────────────────────────────── */

function computeFilteredIndices(lines, filterText) {
  const q = (filterText || "").trim().toLowerCase();
  if (!q) return null;
  const idx = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].toLowerCase().includes(q)) idx.push(i);
  }
  return idx;
}

function lowerBoundOffset(offsets, value, hi) {
  let lo = 0;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function FileViewer({ meta, fileKey, fileData, loading, error, reloadKey, onPick, onRefresh }) {
  const viewportRef = useRef(null);
  const canvasRef = useRef(null);
  const [wrap, setWrap] = useState(true);
  const [filterInput, setFilterInput] = useState("");
  const [filter, setFilter] = useState("");
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(520);
  const [viewW, setViewW] = useState(760);

  useEffect(() => {
    const t = setTimeout(() => setFilter(filterInput), 120);
    return () => clearTimeout(t);
  }, [filterInput]);

  useEffect(() => {
    setFilterInput(""); setFilter(""); setScrollTop(0);
    if (viewportRef.current) viewportRef.current.scrollTop = 0;
  }, [fileKey]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const measure = () => { setViewH(el.clientHeight || 520); setViewW(el.clientWidth || 760); };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const lines = useMemo(() => (fileData && Array.isArray(fileData.lines) ? fileData.lines : []), [fileData]);
  const visibleIdx = useMemo(() => computeFilteredIndices(lines, filter), [lines, filter]);
  const count = visibleIdx ? visibleIdx.length : lines.length;

  const layout = useMemo(() => {
    if (!lines.length) return null;
    const heights = new Float32Array(count);
    const offsets = new Float64Array(count + 1);
    let total = 0;
    if (!wrap) {
      for (let i = 0; i < count; i++) { heights[i] = FILE_LINE_H; offsets[i] = total; total += FILE_LINE_H; }
    } else {
      if (!canvasRef.current) canvasRef.current = document.createElement("canvas").getContext("2d");
      const ctx = canvasRef.current;
      const cs = viewportRef.current ? getComputedStyle(viewportRef.current) : null;
      if (cs) ctx.font = `${cs.fontSize} ${cs.fontFamily}`;
      const avail = Math.max(120, viewW - 54 - 14 - 1);
      for (let i = 0; i < count; i++) {
        const text = lines[visibleIdx ? visibleIdx[i] : i] || " ";
        const rows = Math.max(1, Math.ceil((ctx.measureText(text).width + 1) / avail));
        heights[i] = rows * FILE_LINE_H;
        offsets[i] = total;
        total += heights[i];
      }
    }
    offsets[count] = total;
    return { heights, offsets, total };
  }, [lines, visibleIdx, count, wrap, viewW]);

  const start = layout ? Math.max(0, lowerBoundOffset(layout.offsets, scrollTop, count + 1) - 1 - FILE_OVERSCAN) : 0;
  const end = layout ? Math.min(count, lowerBoundOffset(layout.offsets, scrollTop + viewH, count + 1) + FILE_OVERSCAN) : 0;

  return (
    <div className="clash-files-layout">
      <div className="clash-file-list">
        <div className="clash-dir">{meta ? meta.dir : ""}</div>
        {(meta && meta.files ? meta.files : []).map((f) => (
          <button
            type="button"
            key={f.key}
            className={"clash-file-item" + (f.exists ? "" : " is-missing") + (f.key === fileKey ? " is-active" : "")}
            disabled={!f.exists}
            onClick={() => onPick(f.key)}
          >
            <span className="clash-file-name">{f.label}</span>
            <span className="clash-file-size">{f.exists ? fmtBytes(f.size) : "不存在"}</span>
          </button>
        ))}
        <div className="clash-dir-note">当前生效配置：<b>{meta ? (meta.current || "—") : "—"}</b></div>
      </div>

      <div className="clash-file-view">
        <div className="clash-file-head">
          {fileData ? (
            <>
              <div className="clash-file-head-meta">
                <b>{fileData.label}</b>
                <span className="dim">{fileData.path} · {fileData.lineCount} 行 · 已脱敏</span>
              </div>
              <div className="clash-file-head-tools">
                <button
                  type="button"
                  className="clash-file-wrapbtn"
                  aria-pressed={wrap}
                  title="长行自动换行显示"
                  onClick={() => setWrap((v) => !v)}
                >
                  自动换行
                </button>
                <input
                  type="text"
                  className="clash-file-filter"
                  placeholder="文件内过滤行…"
                  autoComplete="off"
                  value={filterInput}
                  onChange={(e) => setFilterInput(e.target.value)}
                />
                <span className="clash-count">{visibleIdx ? `命中 ${visibleIdx.length} 行` : ""}</span>
              </div>
            </>
          ) : (
            <span className="dim">{loading ? "加载中…" : "选择左侧配置文件查看内容"}</span>
          )}
        </div>
        <div
          className={"clash-file-viewport" + (wrap ? " is-wrap" : "")}
          ref={viewportRef}
          tabIndex={0}
          role="region"
          aria-label="配置文件内容"
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        >
          {error ? (
            <div className="clash-file-placeholder is-err">{error}</div>
          ) : !fileData ? (
            <div className="clash-file-placeholder">{loading ? "加载中…" : "选择左侧配置文件查看内容"}</div>
          ) : count === 0 ? (
            <div className="clash-file-placeholder">当前文件没有匹配 “{filter}” 的行</div>
          ) : (
            <div className="clash-file-spacer" style={{ height: layout ? layout.total + "px" : "auto" }}>
              <div className="clash-file-lines" style={{ transform: `translateY(${layout ? layout.offsets[start] : 0}px)` }}>
                {Array.from({ length: Math.max(0, end - start) }, (_, k) => {
                  const i = start + k;
                  const lineNo = visibleIdx ? visibleIdx[i] : i;
                  return (
                    <div className="clash-file-line" key={i} style={{ height: (layout ? layout.heights[i] : FILE_LINE_H) + "px" }}>
                      <span className="clash-file-ln">{lineNo + 1}</span>
                      <span className="clash-file-code">{lines[lineNo]}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── 预算 / 订阅展示 ──────────────────────────────────────── */

function BudgetBars({ status }) {
  if (!status) return <p className="cover-note">正在读取预算…</p>;
  const bar = (title, s) => {
    if (!s || !s.limit) {
      return (
        <div className="budget-item is-none" key={title}>
          <div className="budget-item__head"><span>{title}</span><b className="dim">未设置配额</b></div>
          <p className="cover-note">已用 {fmtBytes(s ? s.used : 0)}。点击右上角「设置预算」填写配额。</p>
        </div>
      );
    }
    const pct = Math.min(100, Math.max(0, (s.pct || 0) * 100));
    const level = s.level === "over" ? "over" : s.level === "warn" ? "warn" : "ok";
    return (
      <div className={"budget-item is-" + level} key={title}>
        <div className="budget-item__head">
          <span>{title}</span>
          <span className="budget-item__num">{fmtBytes(s.used)} / {fmtBytes(s.limit)} · {pct.toFixed(1)}%</span>
        </div>
        <div className="budget-track"><div className={"budget-fill is-" + level} style={{ width: pct.toFixed(2) + "%" }} /></div>
        <div className="budget-item__foot">
          {s.over > 0 ? <b className="is-err">已超出 {fmtBytes(s.over)}</b> : <b>剩余 {fmtBytes(s.remain || 0)}</b>}
          <span className="dim">{level === "over" ? "已超限" : level === "warn" ? "接近阈值" : "正常"}</span>
        </div>
      </div>
    );
  };
  return <>{bar("今日流量", status.day)}{bar(`本月流量${status.monthLabel ? " (" + status.monthLabel + ")" : ""}`, status.month)}</>;
}

function QuotaRemote({ remote }) {
  if (!remote) return <p className="cover-note">未配置订阅地址，点击右上角「配置订阅」填写链接。</p>;
  if (remote.error) return <p className="cover-note is-err">拉取失败：{remote.error}</p>;
  if (remote.format === "userinfo") {
    const pct = remote.total ? Math.min(100, (remote.used / remote.total) * 100) : 0;
    return (
      <div className="quota-remote">
        {remote.total ? (
          <Progress
            percent={pct}
            className={"quota-remote-bar" + (pct >= 90 ? " rui-progress--danger" : pct >= 75 ? " rui-progress--warning" : "")}
          />
        ) : null}
        <div className="kv"><span>套餐总量</span><b>{remote.total != null ? fmtBytes(remote.total) : "—"}</b></div>
        <div className="kv"><span>已用（↑ {fmtBytes(remote.upload)} / ↓ {fmtBytes(remote.download)}）</span><b>{fmtBytes(remote.used)} ({pct.toFixed(1)}%)</b></div>
        <div className="kv"><span>剩余</span><b className="is-peak">{remote.remain != null ? fmtBytes(remote.remain) : "—"}</b></div>
        <div className="kv"><span>到期时间</span><b>{remote.expire ? fmtDate(remote.expire) : "长期有效 / 未提供"}</b></div>
      </div>
    );
  }
  if (remote.format === "json") {
    const d = remote.data || {};
    const total = d.plan_traffic || d.total_traffic || d.traffic || d.total;
    const used = d.traffic_used || d.used || d.download;
    const remain = d.remaining_traffic || d.remain || (total != null && used != null ? total - used : null);
    return (
      <div className="quota-remote">
        <div className="kv"><span>套餐总量</span><b>{total != null ? fmtBytes(total) : "—"}</b></div>
        <div className="kv"><span>已用</span><b>{used != null ? fmtBytes(used) : "—"}</b></div>
        <div className="kv"><span>剩余</span><b className="is-peak">{remain != null ? fmtBytes(remain) : "—"}</b></div>
        <div className="kv"><span>原始字段</span><b className="dim">{Object.keys(d).slice(0, 12).join(", ")}</b></div>
      </div>
    );
  }
  return (
    <>
      <p className="cover-note">订阅内容为节点列表（{fmtBytes(remote.bytes)}{remote.truncated ? "+，已截断读取" : ""}），未直接包含流量字段。</p>
      {remote.hint ? <p className="cover-note dim">{remote.hint}</p> : null}
    </>
  );
}

/* ── 抽屉：节点详情 ───────────────────────────────────────── */

function NodeDrawer({ nodeName, proxies, statusGroups, busy, onSpeedNode, onSpeedGroup, onSwitch, onClose }) {
  if (!nodeName) return null;
  const nodes = (proxies && proxies.nodes) || [];
  const groups = (proxies && proxies.groups) || statusGroups || [];
  const node = nodes.find((n) => n.name === nodeName);
  const groupSelf = groups.find((g) => g.name === nodeName);
  const nodeBusy = busy["node:" + nodeName];

  let content;
  if (!node && groupSelf) {
    const groupMap = new Map(groups.map((g) => [g.name, g]));
    const chain = resolveProxyChain(groupSelf.name, groupMap);
    content = (
      <>
        <div className="node-drawer-sec">
          <h4 className="stats-block-title">代理组信息</h4>
          <div className="kv"><span>类型</span><b>{groupSelf.type || "—"}</b></div>
          <div className="kv"><span>当前选择</span><b>{groupSelf.now || "—"}</b></div>
          <div className="kv kv--stack"><span>解析链路</span><b>{chain.length ? [groupSelf.name, ...chain].join(" › ") : "—"}</b></div>
          <div className="kv"><span>候选数量</span><b>{(groupSelf.all || []).length}</b></div>
        </div>
        <div className="node-drawer-sec node-drawer-actions">
          <h4 className="stats-block-title">操作</h4>
          <div className="node-action-row">
            <Button
              label={busy["group:" + groupSelf.name] || "整组测速"}
              variant="ghost"
              size="sm"
              icon="zap"
              disabled={Boolean(busy["group:" + groupSelf.name])}
              onClick={() => onSpeedGroup(groupSelf.name)}
            />
          </div>
        </div>
      </>
    );
  } else if (node) {
    const region = detectRegion(node.name);
    const ms = lastDelay(node);
    const level = delayLevel(ms);
    const usedBy = groups.filter((g) => Array.isArray(g.all) && g.all.includes(node.name));
    const history = (node.history || []).slice().reverse();
    content = (
      <>
        <div className="node-drawer-sec node-drawer-actions">
          <h4 className="stats-block-title">操作</h4>
          <div className="node-action-row">
            <Button
              label={nodeBusy || "测速此节点"}
              variant="ghost"
              size="sm"
              icon="zap"
              disabled={Boolean(nodeBusy)}
              onClick={() => onSpeedNode(node.name)}
            />
          </div>
        </div>
        <div className="node-drawer-sec">
          <h4 className="stats-block-title">节点概览</h4>
          <div className="kv"><span>归属地区</span><b>{region.flag} {region.label}</b></div>
          <div className="kv"><span>协议类型</span><b>{node.type || "—"}</b></div>
          <div className="kv"><span>存活状态</span><b className={node.alive ? "is-ok" : "is-err"}>{node.alive ? "正常" : "失效"}</b></div>
          <div className="kv"><span>最近延迟</span><b className={"delay-val " + level}>{ms != null ? ms + " ms" : "未测速"}</b></div>
          <div className="kv"><span>供应商</span><b>{node.provider || "内置 / 订阅"}</b></div>
        </div>
        <div className="node-drawer-sec">
          <h4 className="stats-block-title">最近测速记录 ({history.length})</h4>
          {history.length ? (
            <div className="node-hist-list">
              {history.map((h, i) => {
                const d = Number(h.delay) || 0;
                return (
                  <div className="kv" key={i}>
                    <span>{h.time ? fmtTime(h.time) + " · " + fmtDate(h.time) : "—"}</span>
                    <b className={"delay-val " + delayLevel(d > 0 ? d : null)}>{d > 0 ? d + " ms" : "超时 / 失败"}</b>
                  </div>
                );
              })}
            </div>
          ) : <p className="cover-note">内核暂无该节点的历史测速记录。</p>}
        </div>
        <div className="node-drawer-sec">
          <h4 className="stats-block-title">所属代理组 ({usedBy.length})</h4>
          {usedBy.length ? (
            <div className="node-ref-chips">
              {usedBy.map((g) => {
                const isNow = g.now === node.name;
                const sKey = `switch:${g.name}:${node.name}`;
                return (
                  <button
                    type="button"
                    className={"node-ref-chip" + (isNow ? " is-current" : "")}
                    key={g.name}
                    title={isNow ? `${g.name} 当前正在使用该节点` : `点击把「${g.name}」切换到「${node.name}」`}
                    disabled={Boolean(busy[sKey])}
                    onClick={() => onSwitch(g.name, node.name, isNow)}
                  >
                    <span className="node-ref-chip__name">{g.name}</span>
                    <span className="node-ref-chip__act">{busy[sKey] || (isNow ? "使用中" : "切换")}</span>
                  </button>
                );
              })}
            </div>
          ) : <p className="cover-note">未被任何代理组引用。</p>}
        </div>
      </>
    );
  } else {
    content = <p className="cover-note">未找到节点「{nodeName}」的详细信息（请先切换到「代理」视图加载节点列表）。</p>;
  }

  return (
    <Drawer open title={nodeName} onClose={onClose} className="node-drawer-body">
      {content}
    </Drawer>
  );
}

/* ── 抽屉：预算 ───────────────────────────────────────────── */

function BudgetDrawer({ initial, onClose, onSaved }) {
  const [day, setDay] = useState(initial.day ? String(Math.round((initial.day / GB) * 100) / 100) : "");
  const [month, setMonth] = useState(initial.month ? String(Math.round((initial.month / GB) * 100) / 100) : "");
  const [warn, setWarn] = useState(String(initial.warn || 80));
  const [limits, setLimits] = useState(() => (initial.limits || []).map((x) => ({ ...x, gb: String(Math.round((x.limit / GB) * 100) / 100) })));
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const d = Math.max(0, Number(day) || 0);
    const m = Math.max(0, Number(month) || 0);
    const w = Math.min(100, Math.max(1, Number(warn) || 80));
    setSaving(true);
    try {
      const payload = {
        day: Math.round(d * GB), month: Math.round(m * GB), warn: w,
        limits: limits.filter((x) => x.key && Number(x.gb) > 0).map((x) => ({
          type: x.type, key: x.key.trim(), limit: Math.round(Number(x.gb) * GB),
        })),
      };
      const r = (await saveBudgetApi(payload)).data;
      if (r && r.status) onSaved(r.status);
      toast.success("预算已保存");
      onClose();
    } catch (e) {
      if (!isAbortError(e)) toast.error("保存预算失败：" + e.message);
      setSaving(false);
    }
  };

  return (
    <div className="rule-form">
      <label className="rule-field">
        <span>日配额</span>
        <div className="budget-input">
          <input type="number" className="clash-search" value={day} placeholder="0 = 不限制" min="0" step="1" autoComplete="off" onChange={(e) => setDay(e.target.value)} />
          <em>GB</em>
        </div>
      </label>
      <label className="rule-field">
        <span>月配额</span>
        <div className="budget-input">
          <input type="number" className="clash-search" value={month} placeholder="0 = 不限制" min="0" step="1" autoComplete="off" onChange={(e) => setMonth(e.target.value)} />
          <em>GB</em>
        </div>
      </label>
      <label className="rule-field">
        <span>告警阈值</span>
        <div className="budget-input">
          <input type="number" className="clash-search" value={warn} placeholder="80" min="1" max="100" step="1" autoComplete="off" onChange={(e) => setWarn(e.target.value)} />
          <em>%</em>
        </div>
      </label>
      <div className="budget-limits">
        <div className="budget-limits__head"><span>按进程 / 域名限额（每日）</span>
          <Button label="添加一条" variant="ghost" size="sm" onClick={() => setLimits((ls) => [...ls, { type: "proc", key: "", gb: "" }])} />
        </div>
        {limits.map((x, i) => (
          <div className="budget-limit-row" key={i}>
            <Select options={[{ value: "proc", label: "进程" }, { value: "host", label: "域名" }]} value={x.type}
              onChange={(v) => setLimits((ls) => ls.map((y, j) => (j === i ? { ...y, type: v } : y)))} />
            <input type="text" className="clash-search" placeholder={x.type === "host" ? "example.com" : "进程名"}
              value={x.key} onChange={(e) => setLimits((ls) => ls.map((y, j) => (j === i ? { ...y, key: e.target.value } : y)))} />
            <div className="budget-input"><input type="number" className="clash-search" placeholder="GB" value={x.gb}
              onChange={(e) => setLimits((ls) => ls.map((y, j) => (j === i ? { ...y, gb: e.target.value } : y)))} /><em>GB</em></div>
            <button type="button" className="rui-btn rui-btn--ghost rui-btn--sm" onClick={() => setLimits((ls) => ls.filter((_, j) => j !== i))}>×</button>
          </div>
        ))}
      </div>
      <p className="cover-note">填 0 表示不限制；用量达到告警阈值后进度条会变为警示色。</p>
      <div className="rule-form__actions">
        <Button label={saving ? "保存中…" : "保存预算"} disabled={saving} onClick={save} />
      </div>
    </div>
  );
}

/* ── 抽屉：添加规则 ───────────────────────────────────────── */

function normalizeDomainPayload(raw) {
  let s = String(raw || "").trim();
  if (/^[a-z]+:\/\//i.test(s) || s.includes("/")) {
    s = s.replace(/^[a-z]+:\/\//i, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "");
  }
  return s.replace(/\.+$/, "").trim();
}

function AddRuleDrawer({ groups, onClose, onSaved }) {
  const [type, setType] = useState("DOMAIN-SUFFIX");
  const [payload, setPayload] = useState("");
  const [target, setTarget] = useState("DIRECT");
  const [noResolve, setNoResolve] = useState(false);
  const [insertTop, setInsertTop] = useState(true);
  const [saving, setSaving] = useState(false);

  const targetOptions = useMemo(() => {
    const list = groups || [];
    const main = list.filter((g) => /选择节点/.test(g.name || ""));
    const rest = list.filter((g) => !/选择节点/.test(g.name || ""));
    return [
      { value: "DIRECT", label: "DIRECT · 直连" },
      { value: "REJECT", label: "REJECT · 拦截" },
      ...main.concat(rest).map((g) => ({ value: g.name, label: g.name })),
    ];
  }, [groups]);

  const isDomainType = /^(DOMAIN|DOMAIN-SUFFIX|DOMAIN-KEYWORD)$/.test(type);

  const save = async () => {
    let p = payload.trim();
    if (isDomainType) p = normalizeDomainPayload(p);
    if (!p || !target) { toast.warning("请填写匹配内容并选择出口"); return; }
    let rule = `${type},${p},${target}`;
    if (noResolve && /^(IP-CIDR|IP-CIDR6|GEOIP)$/.test(type)) rule += ",no-resolve";
    setSaving(true);
    try {
      await saveRuleApi({ action: "add", rule, position: insertTop ? "top" : "before-match" });
      toast.success(`规则已添加并生效：${rule}`);
      onSaved();
      onClose();
    } catch (e) {
      if (!isAbortError(e)) toast.error("添加失败：" + e.message);
      setSaving(false);
    }
  };

  return (
    <div className="rule-form">
      <label className="rule-field">
        <span>规则类型</span>
        <Select options={RULE_TYPE_OPTIONS} value={type} fullWidth className="rule-select" placeholder="选择规则类型" onChange={setType} />
      </label>
      <label className="rule-field">
        <span>匹配内容</span>
        <input
          className="clash-search"
          value={payload}
          placeholder="richuff.top / 10.0.0.0/8 / chrome.exe"
          autoComplete="off"
          onChange={(e) => setPayload(e.target.value)}
          onBlur={() => {
            if (isDomainType && payload.trim()) {
              const cleaned = normalizeDomainPayload(payload);
              if (cleaned && cleaned !== payload.trim()) setPayload(cleaned);
            }
          }}
        />
      </label>
      <label className="rule-field">
        <span>出口</span>
        <Select options={targetOptions} value={target} fullWidth className="rule-select" placeholder="选择出口" searchPlaceholder="搜索代理组…" onChange={setTarget} />
      </label>
      <label className="rule-check">
        <input type="checkbox" checked={insertTop} onChange={(e) => setInsertTop(e.target.checked)} />
        优先插入规则最前（不被 PROCESS-NAME 进程规则覆盖）
      </label>
      <label className="rule-check">
        <input type="checkbox" checked={noResolve} onChange={(e) => setNoResolve(e.target.checked)} />
        跳过 DNS 解析（no-resolve，仅 IP-CIDR / GEOIP 有效）
      </label>
      <p className="cover-note">域名类规则会自动剥离 http(s):// 与路径，保存后内核立即热重载；Clash Verge 重新应用配置后可能被覆盖。</p>
      <div className="rule-form__actions">
        <Button label={saving ? "保存中…" : "添加并生效"} disabled={saving} onClick={save} />
      </div>
    </div>
  );
}

/* ── 抽屉：订阅配置 ───────────────────────────────────────── */

function SubscriptionDrawer({ initial, onClose, onSaved }) {
  const [url, setUrl] = useState(initial.url || "");
  const [name, setName] = useState(initial.name || "");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const u = url.trim();
    if (!u) { toast.warning("请填写订阅地址"); return; }
    setSaving(true);
    try {
      await saveSubscriptionApi({ url: u, name: name.trim() });
      toast.success("已保存并查询");
      onSaved();
      onClose();
    } catch (e) {
      if (!isAbortError(e)) toast.error("保存失败：" + e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rule-form">
      <label className="rule-field">
        <span>订阅 / 用户信息接口地址</span>
        <input className="clash-search" value={url} placeholder="https://…/api/v1/user/… 或订阅链接" autoComplete="off" onChange={(e) => setUrl(e.target.value)} />
      </label>
      <label className="rule-field">
        <span>备注名（可选）</span>
        <input className="clash-search" value={name} placeholder="例如：主力机场" autoComplete="off" onChange={(e) => setName(e.target.value)} />
      </label>
      <p className="cover-note">支持标准 subscription-userinfo 响应头与 JSON 接口；地址仅保存在本机，不会上传。</p>
      <div className="rule-form__actions">
        <Button label={saving ? "查询中…" : "保存并查询"} disabled={saving} onClick={save} />
      </div>
    </div>
  );
}

const CHECKIN_FIELDS = [
  { name: "email", label: "邮箱", placeholder: "name@example.com", required: false },
  { name: "uid", label: "uid", placeholder: "用户 ID，例如 7265536", required: true },
  { name: "key", label: "key", placeholder: "登录密钥", required: true, secret: true },
  { name: "ip", label: "ip", placeholder: "登录 IP，例如 1.2.3.4", required: true },
  { name: "expire_in", label: "expire_in", placeholder: "过期时间戳，例如 1797575514", required: true },
  { name: "PHPSESSID", label: "PHPSESSID", placeholder: "会话 ID（可留空）", required: false, secret: true },
  { name: "session_version", label: "session_version", placeholder: "通常为 0（可留空）", required: false },
];

const EMPTY_CHECKIN_FIELDS = CHECKIN_FIELDS.reduce((acc, f) => ({ ...acc, [f.name]: "" }), { __extra: "" });

// 把整行 Cookie 拆成各字段，忽略不认识的键（保留在 __extra 里）
function splitCookieString(raw) {
  const out = {};
  const extra = [];
  for (const part of String(raw || "").split(";")) {
    const s = part.trim();
    const i = s.indexOf("=");
    if (i <= 0) continue;
    const name = s.slice(0, i).trim();
    const value = s.slice(i + 1).trim();
    const hit = CHECKIN_FIELDS.find((f) => f.name.toLowerCase() === name.toLowerCase());
    if (hit) out[hit.name] = value;
    else extra.push(name + "=" + value);
  }
  if (extra.length) out.__extra = extra.join("; ");
  return out;
}

// 邮箱在 Cookie 里是 URL 编码的（%40 = @），输入框里显示可读形式，提交时再编码回去
function decodeEmail(v) {
  const s = String(v || "");
  if (!s.includes("%")) return s;
  try { return decodeURIComponent(s); } catch { return s.replace(/%40/gi, "@"); }
}
function encodeEmail(v) {
  const s = String(v || "").trim();
  if (!s) return "";
  return s.includes("%") ? s : s.replace(/@/g, "%40");
}

function CheckinDrawer({ state, onClose, onChanged }) {
  const [fields, setFields] = useState(EMPTY_CHECKIN_FIELDS);
  const [pasteAll, setPasteAll] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [msg, setMsg] = useState("");

  // 已保存过 Cookie 时回填各输入框（只回填一次，避免覆盖手动编辑）
  const filledRef = useRef("");
  useEffect(() => {
    if (!state || !state.cookieFields) return;
    const sig = JSON.stringify(state.cookieFields);
    if (!sig || sig === "{}" || filledRef.current === sig) return;
    filledRef.current = sig;
    setFields({ ...EMPTY_CHECKIN_FIELDS, ...state.cookieFields, email: decodeEmail(state.cookieFields.email) });
  }, [state]);

  const missingRequired = CHECKIN_FIELDS.filter((f) => f.required && !String(fields[f.name] || "").trim());

  const saveCookie = async () => {
    if (missingRequired.length) {
      toast.warning("还缺必填项：" + missingRequired.map((f) => f.label).join(" / "));
      return;
    }
    setSaving(true); setMsg("");
    try {
      const r = await saveCheckinCookieApi({ ...fields, email: encodeEmail(fields.email) });
      const d = r.data || {};
      if (d.authed) {
        toast.success("Cookie 已保存，登录校验通过");
        onChanged(); onClose();
      } else if (d.transient) {
        const hint = "Cookie 已保存，但网络暂时不通，没能完成校验。稍后点「重新校验登录」再试。";
        setMsg(hint);
        toast.warning(hint);
        onChanged();
      } else {
        const hint = d.hint || d.warning || "未通过登录校验，请检查 expire_in / uid / key / ip 是否与浏览器一致";
        setMsg(hint);
        toast.error("已保存，但未登录成功：" + hint);
        onChanged();
      }
    } catch (e) {
      if (!isAbortError(e)) { setMsg(e.message); toast.error("保存失败：" + e.message); }
    } finally { setSaving(false); }
  };

  const applyPaste = () => {
    const raw = pasteAll.trim();
    if (!raw) { toast.warning("请先粘贴整行 Cookie"); return; }
    const parsed = splitCookieString(raw);
    setFields((prev) => ({ ...prev, ...parsed }));
    setPasteAll("");
    const got = CHECKIN_FIELDS.filter((f) => parsed[f.name]).map((f) => f.label);
    toast.success("已拆分填入：" + (got.join("、") || "未识别到字段"));
  };

  const clearCookie = async () => {
    if (!window.confirm("确定清除已保存的 Cookie？清除后将无法自动签到。")) return;
    setSaving(true);
    try {
      await clearCheckinCookieApi();
      setFields(EMPTY_CHECKIN_FIELDS);
      filledRef.current = "";
      toast.success("已清除 Cookie");
      onChanged(); onClose();
    } catch (e) {
      if (!isAbortError(e)) toast.error("清除失败：" + e.message);
    } finally { setSaving(false); }
  };

  const runNow = async () => {
    setRunning(true); setMsg("");
    try {
      const r = await runCheckinApi();
      const d = r.data || {};
      const text = d.msg || d.error || (d.skipped ? "今日已签到" : "签到完成");
      setMsg(text);
      if (d.ok) toast.success(text); else toast.error(text);
      onChanged();
    } catch (e) {
      if (!isAbortError(e)) { setMsg(e.message); toast.error("签到失败：" + e.message); }
    } finally { setRunning(false); }
  };

  const markDone = async () => {
    setSaving(true); setMsg("");
    try {
      await markCheckinDoneApi();
      toast.success("已标记今日签到完成，自动签到将跳过");
      onChanged();
    } catch (e) {
      if (!isAbortError(e)) toast.error("标记失败：" + e.message);
    } finally { setSaving(false); }
  };

  const doProbe = async () => {
    setSaving(true); setMsg("");
    try {
      const r = await probeCheckinApi();
      const d = r.data || {};
      const text = d.authed ? "登录校验通过（" + (d.domain || "已登录") + "）" : (d.transient ? "网络暂时不通，未能校验" : "未登录：" + (d.hint || "未知原因"));
      setMsg(d.authed ? "" : text);
      if (d.authed) toast.success(text); else toast.error(text);
      onChanged();
    } catch (e) {
      if (!isAbortError(e)) { setMsg(e.message); toast.error("校验失败：" + e.message); }
    } finally { setSaving(false); }
  };

  const last = state && state.last;
  const probeInfo = state && state.cookieProbe;
  return (
    <div className="rule-form">
      <p className="cover-note">当前状态：{state && state.configured ? "已导入 Cookie（" + (state.cookieMasked || "") + "）" : "未导入 Cookie"} · 上次签到：{state && state.lastAt ? fmtDate(state.lastAt) : "暂无记录"}</p>
      {probeInfo && (
        <p className={"cover-note " + (probeInfo.authed ? "" : "is-err")}>
          登录校验：{probeInfo.authed ? "通过" : probeInfo.transient ? "暂时无法校验（网络问题）" : "未通过"}（{fmtDate(probeInfo.at)}）{probeInfo.hint ? " · " + probeInfo.hint : ""}
        </p>
      )}
      {last && <p className={"cover-note " + (last.ok ? "" : "is-err")}>最近结果：{last.msg || "—"}</p>}

      <div className="checkin-paste">
        <input
          className="clash-search"
          value={pasteAll}
          placeholder="想省事？把整行 Cookie 粘到这里，自动拆分到下面各栏"
          autoComplete="off"
          onChange={(e) => setPasteAll(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); applyPaste(); } }}
        />
        <Button label="拆分填入" variant="ghost" size="sm" disabled={!pasteAll.trim()} onClick={applyPaste} />
      </div>

      <div className="checkin-grid">
        {CHECKIN_FIELDS.map((f) => (
          <label className={"rule-field" + (f.name === "email" || f.name === "uid" ? "" : "")} key={f.name}>
            <span>
              {f.label}
              {f.required ? <b className="checkin-req">必填</b> : <b className="checkin-opt">可选</b>}
            </span>
            <input
              className="clash-search"
              type={f.secret && !showSecret ? "password" : "text"}
              value={fields[f.name] || ""}
              placeholder={f.placeholder}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setFields((prev) => ({ ...prev, [f.name]: e.target.value }))}
            />
          </label>
        ))}
      </div>

      <label className="rule-check">
        <input type="checkbox" checked={showSecret} onChange={(e) => setShowSecret(e.target.checked)} />
        显示 key / PHPSESSID 明文
      </label>

      <p className="cover-note">
        {missingRequired.length
          ? "还缺必填项：" + missingRequired.map((f) => f.label).join(" / ")
          : "必填项已填齐，可以保存。"}
      </p>
      <p className="cover-note">Cookie 只存在本机 checkin.json，不会上传；每次打开「流量余额」会自动签到一次（当天已签会跳过）。</p>
      {msg && <p className="cover-note is-err">{msg}</p>}
      <div className="rule-form__actions">
        <Button label={saving ? "处理中…" : "保存并校验"} disabled={saving} onClick={saveCookie} />
        <Button label="重新校验登录" variant="ghost" disabled={saving || !(state && state.configured)} onClick={doProbe} />
        <Button label={running ? "签到中…" : "立即签到"} variant="ghost" disabled={running || !(state && state.configured)} onClick={runNow} />
        <Button label="我已在网站签到" variant="ghost" disabled={saving} onClick={markDone} />
        {state && state.configured && <Button label="清除 Cookie" variant="ghost" disabled={saving} onClick={clearCookie} />}
      </div>
    </div>
  );
}

/* ── 页面 ─────────────────────────────────────────────────── */

export default function ClashPage({ active, store }) {
  const view = store.clashView;
  const [cache, setCache] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);
  const seqRef = useRef(0);

  const [expanded, setExpanded] = useState(new Set());
  const [busy, setBusy] = useState({});
  const [proxySearch, setProxySearch] = useState("");
  const [proxyMode, setProxyMode] = useState("grouped");
  const [proxySort, setProxySort] = useState("default");
  const [ruleSearch, setRuleSearch] = useState("");
  const [confirmRule, setConfirmRule] = useState("");
  const confirmTimer = useRef(0);

  const [nodeName, setNodeName] = useState(null);
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [addRuleOpen, setAddRuleOpen] = useState(false);
  const [subOpen, setSubOpen] = useState(false);
  const [budgetStatus, setBudgetStatus] = useState(null);
  const [checkin, setCheckin] = useState(null);
  const [checkinOpen, setCheckinOpen] = useState(false);
  const [checkinBusy, setCheckinBusy] = useState(false);

  const [fileKey, setFileKey] = useState("");
  const [fileData, setFileData] = useState(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState("");
  const [fileReload, setFileReload] = useState(0);

  const reload = useCallback(() => setRefreshTick((t) => t + 1), []);

  /* 测速候选：合并代理组成员并去重；组名本身不是真实节点，一并排除 */
  const collectNodes = useCallback((onlyGroup) => {
    const groups = (cache.proxies && cache.proxies.groups) || (cache.status && cache.status.groups) || [];
    const groupNames = new Set(groups.map((g) => g.name));
    const picked = onlyGroup ? groups.filter((g) => g.name === onlyGroup) : groups;
    const names = new Set();
    for (const g of picked) {
      for (const n of (g.all || [])) {
        if (!n || n === "DIRECT" || n === "REJECT" || groupNames.has(n)) continue;
        names.add(n);
      }
    }
    return [...names];
  }, [cache.proxies, cache.status]);

  /* 拉取当前视图数据 */
  useEffect(() => {
    if (!active) return;
    const seq = ++seqRef.current;
    setLoading(true);
    setError("");
    fetchClashApi(view)
      .then((res) => {
        if (seq !== seqRef.current || res.skipped || res.aborted) return;
        setCache((c) => ({ ...c, [view]: res.data }));
        setLoading(false);
      })
      .catch((e) => {
        if (seq !== seqRef.current || isAbortError(e)) return;
        setError(`读取 Clash ${view} 失败：${e.message}`);
        setLoading(false);
      });
  }, [active, view, refreshTick]);

  const isServer = store?.data?.mode === "server";
  const hasServerSync = Boolean(store?.data?.hasServerSync);
  const visibleViews = useMemo(() => {
    if (hasServerSync) return VIEWS.filter((v) => v.value !== "quota");
    if (isServer) return VIEWS.filter((v) => v.value !== "rules" && v.value !== "files");
    return VIEWS;
  }, [hasServerSync, isServer]);

  useEffect(() => {
    if (hasServerSync && view === "quota") store.changeClashView("status");
    else if (isServer && (view === "rules" || view === "files")) store.changeClashView("quota");
  }, [hasServerSync, isServer, view, store]);

  /* 流量余额视图：读取预算状态；进入视图时自动执行 iKuuu 签到（当天已签则后端跳过） */
  useEffect(() => {
    if (!active || view !== "quota" || hasServerSync) return;
    let stop = false;
    fetchBudgetApi()
      .then((r) => { if (!stop && r.data && r.data.status) setBudgetStatus(r.data.status); })
      .catch(() => { /* 预算读取失败不阻断页面 */ });
    fetchCheckinApi(true)
      .then((r) => { if (!stop && r.data) setCheckin(r.data); })
      .catch(() => { /* 签到失败不阻断页面 */ });
    return () => { stop = true; };
  }, [active, view, refreshTick, hasServerSync]);

  /* 配置文件：自动选中、按需加载 */
  const fileMeta = cache.files;
  useEffect(() => {
    if (!active || view !== "files" || !fileMeta || fileKey) return;
    const curItem = fileMeta.current && (fileMeta.files || []).find((f) => f.exists && f.key === "profile-" + fileMeta.current);
    const fallback = (fileMeta.files || []).find((f) => f.exists);
    const pick = curItem || fallback;
    if (pick) setFileKey(pick.key);
  }, [active, view, fileMeta, fileKey]);

  useEffect(() => {
    if (!active || view !== "files" || !fileKey) return;
    let stop = false;
    setFileLoading(true);
    setFileError("");
    fetchClashFileApi(fileKey)
      .then((res) => {
        if (stop || res.skipped || res.aborted) return;
        const content = String((res.data && res.data.content) || "");
        const lines = content.split(/\r?\n/);
        setFileData({ ...res.data, lines, lineCount: Number(res.data && res.data.lines) || lines.length });
        setFileLoading(false);
      })
      .catch((e) => {
        if (stop || isAbortError(e)) return;
        setFileData(null);
        setFileError("加载失败：" + e.message);
        setFileLoading(false);
      });
    return () => { stop = true; };
  }, [active, view, fileKey, fileReload]);

  /* 操作：测速 / 切换 */
  const runBusy = async (key, label, fn) => {
    if (busy[key]) return;
    setBusy((b) => ({ ...b, [key]: label }));
    try { await fn(); } finally {
      setBusy((b) => { const n = { ...b }; delete n[key]; return n; });
    }
  };

  const speedNode = (name) => runBusy("node:" + name, "测速中…", async () => {
    try {
      const r = (await delayNodeApi(name)).data;
      if (r && r.ok) toast.success(`${name}：${r.delay} ms`);
      else toast.warning(`${name} 测速失败：${(r && r.error) || "超时"}`);
      reload();
    } catch (e) {
      if (!isAbortError(e)) toast.error("测速失败：" + e.message);
    }
  });

  const speedGroup = (group) => runBusy("group:" + group, "测速中…", async () => {
    try {
      const names = collectNodes(group);
      if (!names.length) { toast.warning(`「${group}」没有可测速的节点`); return; }
      const r = (await delayBatchApi(names, 3000, "delay-batch:g:" + group)).data;
      if (!r) { toast.warning("未获取到测速结果"); return; }
      const fastest = r.fastest ? `，最快 ${r.fastest.name} ${r.fastest.delay} ms` : "";
      if (r.alive) toast.success(`${group}：${r.alive}/${r.total} 可用${fastest}`);
      else toast.warning(`${group}：${r.total} 个节点全部超时`);
      reload();
    } catch (e) {
      if (!isAbortError(e)) toast.error("整组测速失败：" + e.message);
    }
  });

  const speedAll = () => {
    const names = collectNodes();
    if (!names.length) { toast.warning("暂无代理组数据，请先刷新"); return; }
    runBusy("__all__", `测速中 ${names.length} 个…`, async () => {
      const CHUNK = 1000; // 服务端单次上限
      let alive = 0;
      let total = 0;
      const started = Date.now();
      for (let i = 0; i < names.length; i += CHUNK) {
        const part = names.slice(i, i + CHUNK);
        if (names.length > CHUNK) {
          setBusy((b) => ({ ...b, __all__: `测速中 ${i + 1}-${Math.min(i + CHUNK, names.length)}/${names.length}` }));
        }
        try {
          const r = (await delayBatchApi(part, 3000, "delay-batch:all")).data;
          if (r) { alive += r.alive || 0; total += r.total || 0; }
        } catch (e) {
          if (!isAbortError(e)) console.warn("测速失败", e.message);
        }
      }
      reload();
      const secs = Math.round((Date.now() - started) / 100) / 10;
      if (total) toast.success(`全部测速完成：${alive}/${total} 个节点可用（${secs}s）`);
      else toast.warning("全部测速完成，但没有可用节点");
    });
  };

  const switchNode = (group, name, isCurrent) => {
    if (isCurrent) { toast.info(`${group} 当前已在使用「${name}」`); return; }
    const key = `switch:${group}:${name}`;
    runBusy(key, "切换中…", async () => {
      try {
        await selectProxyApi(group, name);
        toast.success(`已切换：${group} → ${name}`);
        reload();
      } catch (e) {
        if (!isAbortError(e)) toast.error("切换失败：" + e.message);
      }
    });
  };

  const toggleGroup = (name) => {
    setExpanded((prev) => {
      const n = new Set(prev);
      if (n.has(name)) n.delete(name);
      else n.add(name);
      return n;
    });
  };

  /* 规则删除 */
  const handleDeleteRule = async (ruleStr, label) => {
    if (confirmRule !== ruleStr) {
      setConfirmRule(ruleStr);
      clearTimeout(confirmTimer.current);
      confirmTimer.current = setTimeout(() => setConfirmRule(""), 3000);
      return;
    }
    clearTimeout(confirmTimer.current);
    setConfirmRule("");
    try {
      await saveRuleApi({ action: "delete", rule: ruleStr });
      toast.success("规则已删除并生效");
      reload();
    } catch (e) {
      if (!isAbortError(e)) toast.error("删除失败：" + e.message);
    }
  };

  /* 视图切换 */
  const switchView = (v) => {
    if (v === view) return;
    store.changeClashView(v);
  };

  /* ── 当前视图数据 ── */
  const status = cache.status;
  const proxies = cache.proxies;
  const rulesData = cache.rules;
  const quota = cache.quota;
  const current = cache[view];
  const showLoading = loading && !current;
  const showError = error && !current;

  /* 代理视图派生数据 */
  const proxyView = useMemo(() => {
    if (!proxies) return null;
    const q = proxySearch.trim().toLowerCase();
    const match = (name, type) => !q || (name || "").toLowerCase().includes(q) || (type || "").toLowerCase().includes(q);
    const allGroups = proxies.groups || [];
    const allNodes = proxies.nodes || [];
    const groups = allGroups.filter((g) => match(g.name, g.type));
    const nodes = sortProxyNodes(allNodes.filter((n) => match(n.name, n.type)), proxySort);
    const activeSet = new Set(allGroups.map((g) => g.now).filter(Boolean));
    return { allGroups, allNodes, groups, nodes, activeSet, q };
  }, [proxies, proxySearch, proxySort]);

  const ruleRows = useMemo(() => {
    if (!rulesData) return [];
    const q = ruleSearch.trim().toLowerCase();
    return (rulesData.rules || []).filter((r) => !q || [r.type, r.payload, r.proxy].some((x) => (x || "").toLowerCase().includes(q)));
  }, [rulesData, ruleSearch]);

  const statusGroups = (status && status.groups) || (proxies && proxies.groups) || [];
  const budgetForm = (store.data && store.data.kpi && store.data.kpi.budget) || {};
  const quotaSub = (quota && quota.subscription) || {};

  return (
    <>
      <div className={"rui-card panel" + (active ? "" : " is-hidden")} id="panel-clash">
        <div className="rui-card__header panel-head">
          <div>
            <h2 className="rui-card__title">Clash Verge 管理</h2>
            <p className="panel-desc">内核运行状态、代理组完整链路、按地区分组节点与延迟排序、分流规则及脱敏配置文件。点节点组可展开候选，点节点看详情。</p>
          </div>
          <div className="clash-head-actions">
            <div className="seg" id="clash-refresh">
              {visibleViews.map((v) => (
                <button
                  key={v.value}
                  type="button"
                  className={"seg-btn" + (view === v.value ? " is-active" : "")}
                  data-view={v.value}
                  onClick={() => switchView(v.value)}
                >
                  {v.label}
                </button>
              ))}
            </div>
            <Button label="刷新" variant="ghost" size="sm" icon="refresh-cw" onClick={reload} />
          </div>
        </div>

        <div className="rui-card__body panel-body clash-body">
          {store?.data?.mode === "server" && view !== "quota" ? (
            <div className="cover-note" style={{ marginBottom: 12 }}>
              当前为服务端模式，仅展示客户端上报的节点状态；节点测速、切换、分流规则编辑与配置文件浏览请在本地桌面客户端操作。「流量余额」中的订阅查询、iKuuu 每日签到与预算限额可在服务端直接管理。
            </div>
          ) : null}
          {showError ? (
            <ErrorBox message={error} onRetry={reload} />
          ) : showLoading ? (
            <PanelSkeleton lines={6} />
          ) : null}

          {/* 状态 */}
          <div className={"clash-view" + (view === "status" ? "" : " is-hidden")} id="clash-view-status">
            {status ? (
              <>
                <div className="clash-kpis ribbon ribbon--compact" id="clash-kpis">
                  <Readout
                    label="内核状态"
                    value={<span className={status.online ? "is-ok" : "is-err"}>{status.online ? "在线" : (status.lastError ? "离线" : "未知")}</span>}
                    sub={status.version ? "mihomo " + status.version : (status.lastError || "未连接")}
                    live
                    offline={!status.online}
                  />
                  <Readout
                    label="当前节点"
                    value={<span className="readout-value--text is-accent" title={status.currentNode || ""}>{splitNodeLabel(status.currentNode).main}</span>}
                    sub={splitNodeLabel(status.currentNode).sub || (status.mode ? "模式 " + status.mode : "—")}
                    cls="is-live"
                  />
                  <Readout label="代理节点" value={<>{status.proxyCount || 0}<small>个</small></>} sub={`${(status.groups || []).length} 个代理组`} />
                  <Readout label="分流规则" value={<>{status.rules || 0}<small>条</small></>} sub={status.mode ? `模式 ${status.mode}` : "—"} />
                  <Readout label="活跃连接" value={<>{status.connections || 0}<small>条</small></>} sub="实时内核" />
                  <Readout label="TUN 模式" value={<span className={status.tun && status.tun.enable ? "is-ok" : "dim"}>{status.tun && status.tun.enable ? "已开启" : "关闭"}</span>} sub={status.tun && status.tun.stack ? "栈 " + status.tun.stack : "未启用"} />
                </div>

                <div className="clash-grid">
                  <section className="stats-block">
                    <h4 className="stats-block-title">内核与端口</h4>
                    <div>
                      {(() => {
                        const c = status.config || {};
                        return (
                          <KVGrid items={[
                            { k: "HTTP 混合端口", v: c.mixedPort },
                            { k: "SOCKS 端口", v: c.socksPort },
                            { k: "模式", v: status.mode },
                            { k: "日志级别", v: c.logLevel },
                            { k: "允许局域网", v: c.allowLan ? "是" : "否", tone: tone(c.allowLan) },
                            { k: "IPv6", v: c.ipv6 ? "开启" : "关闭", tone: tone(c.ipv6) },
                            { k: "系统代理", v: status.pipe ? "命名管道已连接" : "未连接", tone: tone(status.pipe) },
                            { k: "内核版本", v: status.version ? "mihomo " + status.version : "—" },
                          ]} />
                        );
                      })()}
                      {status.configError ? <p className="cover-note is-err">读取内核配置失败：{status.configError}</p> : null}
                    </div>
                  </section>
                  <section className="stats-block">
                    <h4 className="stats-block-title">TUN 状态</h4>
                    <div>
                      {status.tun ? (
                        <KVGrid items={[
                          { k: "启用", v: status.tun.enable ? "已开启" : "关闭", tone: tone(status.tun.enable) },
                          { k: "设备名", v: status.tun.device },
                          { k: "网络栈", v: status.tun.stack },
                          { k: "自动路由", v: status.tun["auto-route"] ? "是" : "否", tone: tone(status.tun["auto-route"]) },
                          { k: "自动检测网卡", v: status.tun["auto-detect-interface"] ? "是" : "否", tone: tone(status.tun["auto-detect-interface"]) },
                          { k: "虚拟地址", v: (status.tun["inet4-address"] || []).join(", ") },
                          { k: "路由排除", v: (status.tun["route-exclude-address"] || []).join(", ") || "—", wide: true },
                        ]} />
                      ) : <p className="cover-note">未获取到 TUN 信息</p>}
                    </div>
                  </section>
                </div>

                <section className="stats-block">
                  <h4 className="stats-block-title">代理组</h4>
                  <ProxyGroupList
                    groups={status.groups || []}
                    allGroups={status.groups || []}
                    expanded={expanded}
                    onToggle={toggleGroup}
                    busy={busy}
                    onGroupSpeed={speedGroup}
                    onSwitch={switchNode}
                    onDetail={setNodeName}
                    readOnly={isServer}
                  />
                </section>
              </>
            ) : !showLoading && !showError ? <Empty description="暂无状态数据" icon="inbox" /> : null}
          </div>

          {/* 代理 */}
          <div className={"clash-view" + (view === "proxies" ? "" : " is-hidden")} id="clash-view-proxies">
            {proxies ? (
              <>
                <div className="clash-toolbar">
                  <input
                    type="text"
                    className="clash-search"
                    placeholder="搜索节点名 / 类型…"
                    autoComplete="off"
                    value={proxySearch}
                    onChange={(e) => setProxySearch(e.target.value)}
                  />
                  <div className="seg" aria-label="节点视图模式">
                    <button type="button" className={"seg-btn" + (proxyMode === "grouped" ? " is-active" : "")} onClick={() => setProxyMode("grouped")}>按地区分组</button>
                    <button type="button" className={"seg-btn" + (proxyMode === "flat" ? " is-active" : "")} onClick={() => setProxyMode("flat")}>平铺表格</button>
                  </div>
                  <div className="seg" aria-label="节点排序方式">
                    {[
                      { v: "default", label: "默认" },
                      { v: "delay-asc", label: "延迟↑" },
                      { v: "delay-desc", label: "延迟↓" },
                      { v: "name", label: "名称" },
                    ].map((o) => (
                      <button key={o.v} type="button" className={"seg-btn" + (proxySort === o.v ? " is-active" : "")} onClick={() => setProxySort(o.v)}>{o.label}</button>
                    ))}
                  </div>
                  <span className="clash-count">
                    {proxyView.q
                      ? `匹配 ${proxyView.nodes.length} / ${proxies.nodeCount} 节点 · ${proxyView.groups.length} / ${proxies.groupCount} 组`
                      : `${proxies.nodeCount} 节点 / ${proxies.groupCount} 组`}
                  </span>
                  {!isServer ? (
                    <span className="clash-toolbar-actions">
                      <button type="button" className="kill-btn kill-btn--speed" title="对当前全部代理组去重后批量测速（内核侧 16 并发）" disabled={Boolean(busy.__all__)} onClick={speedAll}>
                        {busy.__all__ || "全部测速"}
                      </button>
                    </span>
                  ) : null}
                </div>

                {proxyView.groups.length ? (
                  <ProxyGroupList
                    groups={proxyView.groups}
                    allGroups={proxyView.allGroups}
                    expanded={expanded}
                    onToggle={toggleGroup}
                    busy={busy}
                    onGroupSpeed={speedGroup}
                    onSwitch={switchNode}
                    onDetail={setNodeName}
                    readOnly={isServer}
                  />
                ) : null}

                <section className="stats-block">
                  <h4 className="stats-block-title">全部节点 <small>{proxyView.q ? `(${proxyView.nodes.length} / ${proxies.nodeCount})` : `(${proxies.nodeCount})`}</small></h4>
                  <div className="table-wrap">
                    {!proxyView.nodes.length ? (
                      <Empty description={proxyView.q ? "没有匹配该关键词的节点。" : "暂无节点数据。"} icon={proxyView.q ? "search" : "inbox"} />
                    ) : proxyMode === "grouped" ? (
                      <>
                        <GroupedNodes nodes={proxyView.nodes.slice(0, 300)} activeSet={proxyView.activeSet} onDetail={setNodeName} />
                        {proxyView.nodes.length > 300 ? (
                          <div className="table-limit-note">当前仅展示前 300 / {proxyView.nodes.length} 个节点，请输入关键词缩小范围。</div>
                        ) : null}
                      </>
                    ) : (
                      <DataTable
                        compact
                        columns={flatNodeColumns()}
                        rows={proxyView.nodes.slice(0, 300).map((n, i) => ({ ...n, __key: i }))}
                        limitNote={proxyView.nodes.length > 300 ? `当前仅展示前 300 / ${proxyView.nodes.length} 个节点，请输入关键词缩小范围。` : ""}
                        rowClick={(r) => ({ title: `点击查看 ${r.name} 详情`, onClick: () => setNodeName(r.name) })}
                      />
                    )}
                  </div>
                </section>
              </>
            ) : !showLoading && !showError ? <Empty description="暂无代理数据" icon="inbox" /> : null}
          </div>

          {/* 规则 */}
          <div className={"clash-view" + (view === "rules" ? "" : " is-hidden")} id="clash-view-rules">
            {rulesData ? (
              <>
                <div className="clash-toolbar">
                  <input
                    type="text"
                    className="clash-search"
                    placeholder="搜索规则类型 / 内容 / 出口…"
                    autoComplete="off"
                    value={ruleSearch}
                    onChange={(e) => setRuleSearch(e.target.value)}
                  />
                  <span className="clash-count">{ruleSearch ? `匹配 ${ruleRows.length} / ${rulesData.total} 条规则` : `${rulesData.total} 条规则`}</span>
                  <div className="clash-toolbar-actions">
                    <Button label="添加规则" size="sm" onClick={() => setAddRuleOpen(true)} />
                  </div>
                </div>
                <div className="table-wrap">
                  {!ruleRows.length ? (
                    <Empty description={ruleSearch ? "没有匹配该关键词的规则。" : "暂无分流规则。"} icon={ruleSearch ? "search" : "inbox"} />
                  ) : (
                    <DataTable
                      compact
                      columns={[
                        { title: "#", align: "right", width: "48px", sortable: false, render: (_r, i) => <span className="cell-mono dim">{i + 1}</span> },
                        {
                          title: "类型",
                          width: "136px",
                          sortValue: (r) => r.type || "",
                          render: (r) => <span className={"sig-tag " + (/^match$/i.test(r.type || "") ? "is-muted" : "is-rule")}>{r.type}</span>,
                        },
                        { title: "匹配内容", titleOf: (r) => r.payload || "", render: (r) => <span className="cell-mono">{r.payload || "—"}</span> },
                        {
                          title: "出口",
                          width: "160px",
                          titleOf: (r) => (isDirect(r.proxy) ? (r.proxy || "DIRECT") : r.proxy),
                          render: (r) => {
                            const direct = isDirect(r.proxy);
                            const isReject = r.proxy === "REJECT";
                            const dotCls = isReject ? "is-alert" : (direct ? "is-direct" : "is-proxy");
                            const label = direct ? (isReject ? "REJECT" : "DIRECT") : splitNodeLabel(r.proxy).main;
                            return (
                              <span className="cell-with-dot">
                                <i className={"sig-dot " + dotCls} />
                                <span className={"cell-mono " + (direct ? "dim" : "is-accent")}>{label}</span>
                              </span>
                            );
                          },
                        },
                        { title: "命中", align: "right", width: "76px", sortValue: (r) => r.hit || 0, render: (r) => <span className={"cell-mono " + (r.hit ? "is-ok" : "dim")}>{Number(r.hit || 0).toLocaleString("en-US")}</span> },
                        { title: "未命中", align: "right", width: "76px", sortValue: (r) => r.miss || 0, render: (r) => <span className="cell-mono dim">{Number(r.miss || 0).toLocaleString("en-US")}</span> },
                        {
                          title: "操作",
                          align: "right",
                          width: "76px",
                          sortable: false,
                          render: (r) => {
                            if (/^match$/i.test(r.type || "")) return <span className="dim" title="MATCH 是兜底规则，不支持删除">—</span>;
                            const ruleStr = `${r.type},${r.payload},${r.proxy}`;
                            const confirming = confirmRule === ruleStr;
                            return (
                              <button type="button" className="rule-del" onClick={() => handleDeleteRule(ruleStr)}>
                                {confirming ? "确认？" : "删除"}
                              </button>
                            );
                          },
                        },
                      ]}
                      rows={ruleRows.slice(0, 400).map((r, i) => ({ ...r, __key: i }))}
                      limitNote={ruleRows.length > 400 ? `当前仅展示前 400 / ${ruleRows.length} 条规则，请输入关键词缩小范围。` : ""}
                    />
                  )}
                </div>
              </>
            ) : !showLoading && !showError ? <Empty description="暂无规则数据" icon="inbox" /> : null}
          </div>

          {/* 配置文件 */}
          <div className={"clash-view" + (view === "files" ? "" : " is-hidden")} id="clash-view-files">
            <FileViewer
              meta={fileMeta}
              fileKey={fileKey}
              fileData={fileData}
              loading={fileLoading}
              error={fileError}
              reloadKey={fileReload}
              onPick={(key) => { if (key !== fileKey) { setFileKey(key); setFileReload((n) => n + 1); } }}
            />
          </div>

          {/* 流量余额 */}
          <div className={"clash-view" + (view === "quota" ? "" : " is-hidden")} id="clash-view-quota">
            {quota ? (
              <>
                <div className="clash-kpis ribbon ribbon--compact">
                  {(() => {
                    const l = quota.local || {};
                    const today = l.today || {};
                    const month = l.month || {};
                    const last30 = l.last30 || {};
                    const todayP = fmtBytesParts(today.total);
                    const monthP = fmtBytesParts(month.total);
                    const last30P = fmtBytesParts(last30.total);
                    const downP = fmtBytesParts(today.down);
                    return (
                      <>
                        <Readout label="今日消耗" value={<>{todayP.num}<small>{todayP.unit}</small></>} sub={`${Number(today.hits || 0).toLocaleString("en-US")} 次命中`} cls="is-live" />
                        <Readout label="本月消耗" value={<>{monthP.num}<small>{monthP.unit}</small></>} sub={month.label || "—"} cls="is-peak" />
                        <Readout label="近 30 天" value={<>{last30P.num}<small>{last30P.unit}</small></>} sub={`${last30.days || 0} 天有数据`} />
                        <Readout label="今日下行" value={<>{downP.num}<small>{downP.unit}</small></>} sub={`↑ ${fmtBytes(today.up)}`} cls="is-down" />
                      </>
                    );
                  })()}
                </div>

                <section className="stats-block">
                  <div className="stats-block-head">
                    <h4 className="stats-block-title">流量预算 <small>本机代理流量实测消耗；超阈值时进度条变色提醒</small></h4>
                    <Button label="设置预算" variant="ghost" size="sm" onClick={() => setBudgetOpen(true)} />
                  </div>
                  <div className="budget-box"><BudgetBars status={budgetStatus} /></div>
                </section>

                <section className="stats-block">
                  <h4 className="stats-block-title">本机代理流量消耗</h4>
                  <p className="panel-desc">来自台账数据库，按天聚合的代理流量消耗（不含直连 / 拦截）。</p>
                  <div className="table-wrap">
                    <DataTable
                      compact
                      columns={[
                        { title: "范围", render: (r) => r.label },
                        { title: "上行", align: "right", sortValue: (r) => r.up || 0, render: (r) => <span className="num-up">{fmtBytes(r.up)}</span> },
                        { title: "下行", align: "right", sortValue: (r) => r.down || 0, render: (r) => <span className="num-down">{fmtBytes(r.down)}</span> },
                        { title: "合计", align: "right", sortValue: (r) => r.total || 0, render: (r) => <b>{fmtBytes(r.total)}</b> },
                        { title: "命中", align: "right", sortValue: (r) => r.hits || 0, render: (r) => Number(r.hits || 0).toLocaleString("en-US") },
                      ]}
                      rows={(() => {
                        const l = quota.local || {};
                        const today = l.today || {};
                        const month = l.month || {};
                        const last30 = l.last30 || {};
                        const todayTag = today.label || (store.data && store.data.today) || "今日";
                        return [
                          { label: `今日 (${todayTag})`, up: today.up, down: today.down, total: today.total, hits: today.hits },
                          { label: `本月 (${month.label || "—"})`, up: month.up, down: month.down, total: month.total, hits: month.hits },
                          { label: "近 30 天", up: last30.up, down: last30.down, total: last30.total, hits: last30.hits },
                        ].map((r, i) => ({ ...r, __key: i }));
                      })()}
                    />
                  </div>
                </section>

                <section className="stats-block">
                  <div className="stats-block-head">
                    <h4 className="stats-block-title">机场订阅余额</h4>
                    <Button label="配置订阅" variant="ghost" size="sm" onClick={() => setSubOpen(true)} />
                  </div>
                  <p className="panel-desc">从服务商拉取剩余流量（支持 subscription-userinfo 响应头与 JSON 接口），地址仅保存在本机。</p>
                  <div><QuotaRemote remote={quota.remote} /></div>
                </section>

                <section className="stats-block">
                  <div className="stats-block-head">
                    <h4 className="stats-block-title">每日签到 <small>iKuuu · 打开流量余额页自动签到</small></h4>
                    <Button label={checkin && checkin.configured ? "签到设置" : "设置签到"} variant="ghost" size="sm" onClick={() => setCheckinOpen(true)} />
                  </div>
                  <p className="cover-note">
                    状态：{checkin && checkin.configured ? "已导入 Cookie" : "未导入 Cookie"}
                    {checkin && checkin.lastAt ? " · 上次 " + fmtDate(checkin.lastAt) : ""}
                  </p>
                  {checkin && checkin.result && (
                    <p className="cover-note">{checkin.result.skipped ? "今日已签到，跳过" : checkin.result.ok ? (checkin.result.msg || "签到成功") : "签到失败：" + (checkin.result.error || checkin.result.msg || "未知原因")}</p>
                  )}
                  <div className="rule-form__actions">
                    <Button label="立即签到" variant="ghost" size="sm" disabled={!checkin || !checkin.configured || checkinBusy} onClick={async () => {
                      setCheckinBusy(true);
                      try {
                        const r = await runCheckinApi();
                        const d = r.data || {};
                        const text = d.msg || d.error || "签到完成";
                        if (d.ok) toast.success(text); else toast.error(text);
                        setCheckin((prev) => ({ ...(prev || {}), result: d, lastAt: d.at || (prev && prev.lastAt), last: d.ok ? { ok: true, msg: d.msg } : (prev && prev.last) }));
                      } catch (e) {
                        if (!isAbortError(e)) toast.error("签到失败：" + e.message);
                      } finally { setCheckinBusy(false); }
                    }} />
                  </div>
                </section>
              </>
            ) : !showLoading && !showError ? <Empty description="暂无余额数据" icon="inbox" /> : null}
          </div>
        </div>
      </div>

      <NodeDrawer
        nodeName={nodeName}
        proxies={proxies}
        statusGroups={statusGroups}
        busy={busy}
        onSpeedNode={speedNode}
        onSpeedGroup={speedGroup}
        onSwitch={switchNode}
        onClose={() => setNodeName(null)}
      />

      <Drawer open={budgetOpen} title="设置流量预算" onClose={() => setBudgetOpen(false)}>
        {budgetOpen ? (
          <BudgetDrawer
            initial={budgetForm}
            onClose={() => setBudgetOpen(false)}
            onSaved={(st) => setBudgetStatus(st)}
          />
        ) : null}
      </Drawer>

      <Drawer open={addRuleOpen} title="添加分流规则" onClose={() => setAddRuleOpen(false)}>
        {addRuleOpen ? (
          <AddRuleDrawer
            groups={statusGroups}
            onClose={() => setAddRuleOpen(false)}
            onSaved={reload}
          />
        ) : null}
      </Drawer>

      <Drawer open={subOpen} title="配置订阅地址" onClose={() => setSubOpen(false)}>
        {subOpen ? (
          <SubscriptionDrawer
            initial={quotaSub}
            onClose={() => setSubOpen(false)}
            onSaved={reload}
          />
        ) : null}
      </Drawer>

      <Drawer open={checkinOpen} title="iKuuu 每日签到设置" onClose={() => setCheckinOpen(false)}>
        {checkinOpen ? (
          <CheckinDrawer
            state={checkin}
            onClose={() => setCheckinOpen(false)}
            onChanged={() => fetchCheckinApi(false).then((r) => { if (r.data) setCheckin(r.data); }).catch(() => {})}
          />
        ) : null}
      </Drawer>
    </>
  );
}
