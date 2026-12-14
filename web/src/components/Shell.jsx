import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Empty, Icon, Progress, Select, Timeline } from "./ui.jsx";
import { Sparkline, sparkLabel } from "./charts.jsx";
import { fmtBytes, fmtBytesParts, fmtTime, scopeDayLabel, splitNodeLabel } from "../format.js";
import { TABS } from "../store.js";

const NAV_GROUPS = [
  {
    title: "实时观测",
    items: [
      { value: "chain", label: "转发链路", icon: "network", key: "1" },
      { value: "procs", label: "进程", icon: "cpu", key: "2" },
      { value: "hosts", label: "域名", icon: "link", key: "3" },
      { value: "routes", label: "规则", icon: "route", key: "4" },
    ],
  },
  {
    title: "分析",
    items: [
      { value: "stats", label: "统计概览", icon: "pie-chart", key: "5" },
      { value: "records", label: "原始台账", icon: "table", key: "7" },
    ],
  },
  {
    title: "管理",
    items: [
      { value: "clash", label: "Clash 管理", icon: "settings", key: "6", badge: true },
      { value: "capture", label: "抓包", icon: "radar", key: "8" },
      { value: "manage", label: "运维设置", icon: "database", key: "9" },
    ],
  },
];

export const Topbar = memo(function Topbar({ theme, applyTheme, data, offline }) {
  const s = (data && data.status) || {};
  const isServer = data?.mode === "server";
  const variant = offline ? "danger" : s.stale ? "warning" : s.error ? "danger" : s.online ? "success" : "neutral";
  const dotStatus = offline ? "err" : s.stale ? "warn" : s.error ? "err" : s.online ? "live" : "warn";
  const label = offline
    ? "服务未响应"
    : s.online
      ? (isServer ? "同步正常" : "采集正常")
      : s.stale
        ? (s.lastPoll ? "客户端离线" : "等待同步")
        : (s.error ? "内核断开" : "连接中");
  const title = s.error || (s.lastPoll ? "上次同步 " + new Date(s.lastPoll).toLocaleTimeString() : "");

  return (
    <header className="topbar">
        <div className="brand">
          <span className="brand-mark">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 17 L8 7 L13 17 L18 7 L21 14" />
            </svg>
          </span>
          <span className="brand-text">
            <h1>流量转发台</h1>
            <span className="brand-sub">Traffic Ledger · Signal Console</span>
          </span>
        </div>

        <div className="topbar-meta" id="topbar-meta">
          <Badge label={label} variant={variant} dotStatus={dotStatus} title={title} />
          {data?.mode === "server" ? <Badge label="服务端模式" variant="brand" /> : null}
          <span className="badge-with-icon">
            <Icon name="cpu" size={12} />
            <Badge label={s.version ? "mihomo " + s.version : "—"} />
          </span>
          <Badge label={"×" + (s.pollCount || 0)} />
          <div className="theme-switch" id="theme-toggle" role="group" aria-label="切换浅色或深色主题">
            <button type="button" id="btn-theme-light" className="theme-switch-btn" aria-pressed={theme !== "dark"} onClick={() => applyTheme("light", true)}>
              <Icon name="sun" size={13} /><span>浅色</span>
            </button>
            <button type="button" id="btn-theme-dark" className="theme-switch-btn" aria-pressed={theme === "dark"} onClick={() => applyTheme("dark", true)}>
              <Icon name="moon" size={13} /><span>深色</span>
            </button>
          </div>
        </div>
      </header>
  );
});

export const SideNav = memo(function SideNav({ data, offline, tab, navigate }) {
  const s = (data && data.status) || {};
  const isServer = data?.mode === "server";
  const clashBadge = !offline && !s.online;
  return (
        <aside className="sidenav" id="sidenav" aria-label="主导航">
          <nav className="nav-groups" id="tabs-host">
            {NAV_GROUPS.map((grp) => (
              <div className="nav-group" key={grp.title}>
                <div className="nav-group-title">{grp.title}</div>
                {grp.items.filter((item) => !(isServer && item.value === "capture")).map((item) => {
                  const active = item.value === tab;
                  return (
                    <button
                      key={item.value}
                      type="button"
                      className={"nav-item" + (active ? " is-active" : "")}
                      data-tab={item.value}
                      aria-current={active ? "page" : undefined}
                      onClick={() => { if (!active) navigate(item.value, { updateHash: true }); }}
                    >
                      <Icon name={item.icon} size={14} className="nav-icon" />
                      <span className="nav-label">{item.label}</span>
                      <span className="nav-tail">
                        {item.badge ? (
                          <span className="nav-badge" id="nav-clash-badge" hidden={!clashBadge} title={clashBadge ? (s.error || "内核离线") : undefined}>
                            {clashBadge ? "!" : ""}
                          </span>
                        ) : null}
                        <kbd className="nav-key">{item.key}</kbd>
                        {item.value === "capture" ? <span className="nav-badge" id="capture-rec-badge" hidden /> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
          <div className="sidenav-foot">
            <div className="sidenav-hint"><kbd>1</kbd>–<kbd>9</kbd> 切页 · <kbd>/</kbd> 搜索</div>
          </div>
        </aside>

  );
});

export const Ribbon = memo(function Ribbon({ data, offline }) {
  const k = (data && data.kpi) || {};
  const s = (data && data.status) || {};
  const scope = scopeDayLabel(data);
  const total = (k.up || 0) + (k.down || 0);
  const down = fmtBytesParts(k.down);
  const rateDown = fmtBytesParts(k.downRate || 0);
  const coverVal = k.coverage == null ? 1 : k.coverage;
  const pct = Math.max(0, Math.min(100, coverVal * 100));
  const level = pct >= 95 ? "good" : pct >= 80 ? "warn" : "bad";
  const node = splitNodeLabel(s.node);
  const groupCount = (s.groups || []).length;
  const subParts = [];
  if (node.sub) subParts.push(node.sub);
  if (groupCount) subParts.push(`${groupCount} 代理组`);
  if (!subParts.length) subParts.push(offline ? "服务未响应" : (s.online ? "管道已连接" : (s.error || "等待内核")));

  return (
    <section className="ribbon" id="signal-ribbon" aria-label="核心读数带">
      <div className="readout is-live">
        <div className="readout-label">
          <span className={"pulse" + (offline || !s.online ? " is-offline" : "")} id="ribbon-pulse" />
          <span id="hero-label">{scope === "今日" ? "今日下行" : (scope === "全部日期" ? "全部日期下行" : `${scope} 下行`)}</span>
        </div>
        <div className="readout-value" id="hero-down">{down.num}<small>{down.unit}</small></div>
        <div className="readout-sub mono">↑ <span id="hero-up">{fmtBytes(k.up)}</span> · 总计 <span id="hero-total">{fmtBytes(total)}</span></div>
      </div>
      <div className="readout">
        <div className="readout-label">实时速率</div>
        <div className="readout-value" id="rate-down" title={`近 10 秒平均下行速率 ${fmtBytes(k.downRate || 0)}/s`}>{rateDown.num}<small>{rateDown.unit}/s</small></div>
        <div className="readout-sub mono">↑ <span id="rate-up">{fmtBytes(k.upRate || 0)}/s</span> · 近 10 秒</div>
      </div>
      <div className="readout">
        <div className="readout-label">活跃连接</div>
        <div className="readout-value" id="m-active">{k.active || 0}<small>条</small></div>
        <div className="readout-sub mono"><span id="m-procs">{k.procs || 0}</span> 进程 · <span id="m-hosts">{k.hosts || 0}</span> 域名</div>
      </div>
      <div className="readout">
        <div className="readout-label">采集覆盖率</div>
        <div className={"readout-value is-" + level} id="cover-pct">{pct.toFixed(1)}<small>%</small></div>
        <div className="readout-sub mono">未归因 <span id="k-gap" data-level={level}>{fmtBytes(k.gapTotal || 0)}</span> · <span id="m-hits">{Number(k.hits || 0).toLocaleString("en-US")}</span> 次</div>
      </div>
      <div className="readout">
        <div className="readout-label">当前出口节点</div>
        <div className="readout-value readout-value--text" id="ribbon-node" title={s.node || ""}>{node.main || "—"}</div>
        <div className="readout-sub mono" id="ribbon-node-sub" title={s.error || s.node || ""}>{subParts.join(" · ")}</div>
      </div>
    </section>
  );
});

export function FilterBar({ store }) {
  const { q, exit, rule, day, data, offline } = store;
  const [search, setSearch] = useState(q);
  const timerRef = useRef(0);
  const setFiltersRef = useRef(store.setFilters);
  setFiltersRef.current = store.setFilters;

  useEffect(() => { setSearch(q); }, [q]);

  const onSearch = (e) => {
    const v = e.target.value;
    setSearch(v);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setFiltersRef.current({ q: v.trim() });
    }, 240);
  };
  useEffect(() => () => clearTimeout(timerRef.current), []);

  const lastData = data || {};
  const ruleOptions = useMemo(() => [
    { value: "", label: "全部规则" },
    ...((lastData.ruleTypes || []).map((r) => ({ value: r.rule, label: `${r.rule} · ${r.n}` }))),
  ], [lastData.ruleTypes]);

  const dayOptions = useMemo(() => {
    const today = lastData.today || (lastData.day && lastData.day !== "all" ? lastData.day : "");
    const allDays = lastData.days || [];
    const todayRow = allDays.find((x) => x.day === today);
    const todayBytes = todayRow ? (todayRow.up || 0) + (todayRow.down || 0) : 0;
    const todayLabel = today ? `今天（${today}）` + (todayBytes ? ` · ${fmtBytes(todayBytes)}` : "") : "今天";
    return [
      { value: "", label: todayLabel },
      { value: "all", label: "全部日期" },
      ...allDays.filter((x) => x.day !== today).map((x) => ({
        value: x.day,
        label: `${x.day} · ${fmtBytes((x.up || 0) + (x.down || 0))}`,
      })),
    ];
  }, [lastData.today, lastData.day, lastData.days]);

  const hasFilter = Boolean(q || exit || rule);

  return (
    <>
      <div className="toolbar">
        <div className="toolbar-filters" id="filters-host">
          <div className="search-field">
            <Icon name="search" size={14} className="search-icon" />
            <input
              type="text"
              className={"rui-input filter-search" + (q ? " is-set" : "")}
              value={search}
              placeholder="搜索进程 / 域名 / 出口 / 规则… (按 / 聚焦)"
              spellCheck="false"
              autoComplete="off"
              onChange={onSearch}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setSearch("");
                  setFiltersRef.current({ q: "" });
                }
              }}
            />
          </div>
          <Select
            options={[
              { value: "", label: "全部出口" },
              { value: "proxied", label: "仅已代理" },
              { value: "direct", label: "仅直连" },
            ]}
            value={exit}
            placeholder="全部出口"
            className={"filter-select" + (exit ? " is-set" : "")}
            onChange={(v) => setFiltersRef.current({ exit: v })}
          />
          <Select
            options={ruleOptions}
            value={rule}
            placeholder="全部规则"
            className={"filter-select" + (rule ? " is-set" : "")}
            onChange={(v) => setFiltersRef.current({ rule: v })}
          />
          <Select
            options={dayOptions}
            value={day}
            placeholder="今天"
            className={"filter-select" + (day ? " is-set" : "")}
            onChange={(v) => setFiltersRef.current({ day: v })}
          />
          <Button label="重置" variant="ghost" size="sm" icon="rotate-ccw" onClick={store.resetFilters} />
        </div>
      </div>
      <FilterNote data={data} q={q} exit={exit} rule={rule} hasFilter={hasFilter} />
    </>
  );
}

function FilterNote({ data, q, exit, rule, hasFilter }) {
  if (!hasFilter || !data) return <div className="filter-note" id="filter-note" hidden />;
  const f = data.filtered || { up: 0, down: 0, hits: 0, rows: 0 };
  const parts = [];
  if (q) parts.push(`“${q}”`);
  if (exit) parts.push(exit === "proxied" ? "仅已代理" : "仅直连");
  if (rule) parts.push(`规则 ${rule}`);
  const scope = scopeDayLabel(data);
  return (
    <div className="filter-note" id="filter-note">
      筛选 <b>{parts.join(" · ")}</b>
      —— 命中 <b>{f.rows}</b> 条记录，共 <b>{fmtBytes((f.up || 0) + (f.down || 0))}</b>
      <span className="note-hint">{scope}合计 {fmtBytes((data.kpi.up || 0) + (data.kpi.down || 0))}</span>
    </div>
  );
}

export const Rail = memo(function Rail({ data, theme, offline }) {
  const k = (data && data.kpi) || {};
  const s = (data && data.status) || {};
  const total = (k.up || 0) + (k.down || 0);
  const scope = scopeDayLabel(data);
  const kernelDay = (k.kernelDayUp || 0) + (k.kernelDayDown || 0);
  const gap = k.gapTotal || 0;
  const sessLedger = (k.sessionUp || 0) + (k.sessionDown || 0);
  const sessKernel = (k.sessionKernelUp || 0) + (k.sessionKernelDown || 0);
  const coverVal = k.coverage == null ? 1 : k.coverage;
  const pct = Math.max(0, Math.min(100, coverVal * 100));
  const level = pct >= 95 ? "good" : pct >= 80 ? "warn" : "bad";
  const pollMs = s.pollMs || 2000;
  const pollLabel = pollMs < 1000 ? `${pollMs} 毫秒` : `${(pollMs / 1000).toFixed(1).replace(/\.0$/, "")} 秒`;
  const events = (data && data.events) || [];
  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
  const alerts = events.filter((e) => e.kind === "alert" && e.ts >= todayStart.getTime()).length;

  return (
    <aside className="rail">
      <div className="rui-card card-spark">
        <div className="rui-card__header">
          <h3 className="rui-card__title">流量脉冲</h3>
          <span className="spark-span-tag mono" id="spark-span">{sparkLabel((data && data.timeline) || [])}</span>
        </div>
        <div className="rui-card__body">
          <Sparkline points={(data && data.timeline) || []} theme={theme} />
          <div className="spark-foot">
            <span className="spark-legend"><i className="swatch swatch-down" />下行脉冲</span>
            <span className="spark-legend dim mono">2s 采样</span>
          </div>
        </div>
      </div>

      <div className="rui-card">
        <div className="rui-card__header">
          <h3 className="rui-card__title">采集诊断</h3>
          <b className={"cover-pct mono is-" + level} id="cover-pct-rail">{pct.toFixed(1)}%</b>
        </div>
        <div className="rui-card__body">
          <div className="rail-readout-strip">
            <div className="rail-cell"><span>本次内核</span><b id="k-sess">{fmtBytes(sessKernel)}</b></div>
            <div className="rail-cell"><span>本次台账</span><b id="k-sess-ledger">{fmtBytes(sessLedger)}</b></div>
          </div>
          <div className="cover-host" id="cover-host">
            <Progress percent={pct} status={level === "good" ? "success" : level === "warn" ? "warning" : "danger"} className="cover-progress" />
          </div>
          <p
            className="cover-note"
            id="cover-note"
            title={`本次运行：内核跑 ${fmtBytes(sessKernel)}，台账记到 ${fmtBytes(sessLedger)}，差额 ${fmtBytes(gap)} 来自轮询间隔内建立又关闭的短连接。\n${scope}内核累计 ${fmtBytes(kernelDay)}（含本服务启动前的部分）。`}
          >
            {`${pollLabel}轮询仍可能漏掉更短的连接，差额即「未归因」。${scope === "今日" ? "今日" : scope}内核累计 ${fmtBytes(kernelDay)}。`}
          </p>
          <div className="rail-divider" />
          <div className="kv"><span id="k-daytotal-label">{data && data.day === "all" ? "全期内核" : (scope === "今日" ? "今日内核" : `${scope} 内核`)}</span><b id="k-daytotal">{fmtBytes(kernelDay)}</b></div>
          <div className="kv"><span>内核下行 / 上行</span><b className="mono"><span id="k-down">{fmtBytes(k.kernelDown)}</span> / <span id="k-up">{fmtBytes(k.kernelUp)}</span></b></div>
          <div className="kv"><span>台账已记</span><b id="k-ledger">{fmtBytes(total)}</b></div>
          <div className="kv"><span>采集轮次</span><b id="k-polls">{s.pollCount || 0}</b></div>
        </div>
      </div>

      <div className="rui-card">
        <div className="rui-card__header">
          <h3 className="rui-card__title">事件流</h3>
          <span className="rui-badge rui-badge--danger event-count" id="event-count" hidden={alerts === 0} title={alerts ? `今天有 ${alerts} 条流量告警` : ""}>
            {alerts > 99 ? "99+" : alerts}
          </span>
        </div>
        <div className="rui-card__body">
          <div id="events-host">
            {!events.length ? (
              <Empty description="暂无事件记录" icon="clock" />
            ) : (
              <Timeline items={events.map((e) => ({
                title: e.message,
                timestamp: fmtTime(e.ts),
                status: e.kind === "alert" ? "err" : e.kind === "node" ? "warn" : "muted",
                alert: e.kind === "alert",
              }))} />
            )}
          </div>
        </div>
      </div>
    </aside>
  );
});
