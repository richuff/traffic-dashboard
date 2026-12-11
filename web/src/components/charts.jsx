import React, { useEffect, useMemo, useRef, useState } from "react";
import { createBarChart, createLineChart, createPieChart } from "../vendor/richuff-ui/vanilla/index.js";
import { fmtBytes, fmtBytesParts } from "../format.js";
import { Empty } from "./ui.jsx";

function cssVar(name, fallback) {
  if (typeof document === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function lineColors() {
  return {
    down: cssVar("--down", "#4f46e5"),
    up: cssVar("--up", "#10b981"),
  };
}

/** 依据容器实际宽度绘制图表；宽度变化时自动重绘。 */
function useChartHost(factory, sig, active = true) {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const cs = getComputedStyle(el);
      const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      const w = Math.round((el.clientWidth || 0) - pad);
      setWidth(w >= 240 ? w : 640);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const prev = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (Math.abs(el.clientWidth - prev) < 16) return;
      measure();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el || !active) return;
    el.innerHTML = "";
    const inst = factory(width || 640);
    if (inst && inst.el) el.appendChild(inst.el);
    return () => inst?.destroy?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, width, active]);

  return ref;
}

/** 脉冲窗口标签（右栏卡片标题旁） */
export function sparkLabel(points) {
  const nowMin = Math.floor(Date.now() / 60000);
  const map = new Map();
  let first = Infinity;
  for (const p of points || []) {
    map.set(p.minute, p);
    if (p.minute < first) first = p.minute;
  }
  if (!map.size) return "暂无数据";
  const start = Math.min(first, nowMin - 30);
  const span = Math.max(30, Math.min(180, nowMin - start));
  const hasAny = [...map.values()].some((p) => p.down > 0);
  if (!hasAny) return "近 30 分钟";
  return span >= 120 ? `近 ${Math.round(span / 60)} 小时` : `近 ${span} 分钟`;
}

/** 流量脉冲面积图（右栏） */
export function Sparkline({ points, theme = "light" }) {
  const nowMin = Math.floor(Date.now() / 60000);
  const last = points && points.length ? points[points.length - 1] : null;
  const W = 300;
  const H = 76;
  const axisColor = "var(--line)";
  const mutedColor = "var(--ink-3)";
  const lineColor = "var(--accent)";

  const view = useMemo(() => {
    const map = new Map();
    let first = Infinity;
    for (const p of points || []) {
      map.set(p.minute, p);
      if (p.minute < first) first = p.minute;
    }
    if (!map.size) return { empty: "暂无流量", label: "暂无数据" };
    const start = Math.min(first, nowMin - 30);
    const span = Math.max(30, Math.min(180, nowMin - start));
    const from = nowMin - span;
    const series = [];
    let max = 0;
    for (let m = from; m <= nowMin; m++) {
      const p = map.get(m);
      const v = p ? p.down : 0;
      if (v > max) max = v;
      series.push(v);
    }
    const label = span >= 120 ? `近 ${Math.round(span / 60)} 小时` : `近 ${span} 分钟`;
    if (max === 0) return { empty: "窗口内暂无流量", label: "近 30 分钟" };
    const stepX = W / (series.length - 1 || 1);
    const pts = series.map((v, i) => [i * stepX, H - 2 - (v / max) * (H - 10)]);
    const line = pts.map((p, i) => (i === 0 ? "M" : "L") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
    const area = line + ` L${W} ${H} L0 ${H} Z`;
    return { line, area, max, label };
  }, [points, nowMin, theme]);

  return (
    <>
      <svg className="spark" id="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        {view.empty ? (
          <>
            <line x1="0" y1={H - 1} x2={W} y2={H - 1} stroke={axisColor} strokeWidth="1" />
            <text x={W / 2} y={H / 2} fill={mutedColor} fontSize="10" textAnchor="middle" fontFamily="ui-monospace,monospace">
              {view.empty}
            </text>
          </>
        ) : (
          <>
            <defs>
              <linearGradient id="sparkFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={lineColor} stopOpacity="0.24" />
                <stop offset="100%" stopColor={lineColor} stopOpacity="0" />
              </linearGradient>
            </defs>
            <line x1="0" y1={H - 1} x2={W} y2={H - 1} stroke={axisColor} strokeWidth="1" />
            <path d={view.area} fill="url(#sparkFill)" />
            <path d={view.line} fill="none" stroke={lineColor} strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" />
            <text x="0" y="9" fill={mutedColor} fontSize="8.5" fontFamily="ui-monospace,monospace">{fmtBytes(view.max)}</text>
          </>
        )}
      </svg>
    </>
  );
}

export function LineChart({ rows, unit = "", height = 114, theme = "light", active = true }) {
  const data = (rows || []).map((r) => ({
    label: String(r.label),
    down: Number(r.down) || 0,
    up: Number(r.up) || 0,
  }));
  const max = Math.max(1, ...data.map((d) => Math.max(d.down, d.up)));
  const sig = `${theme}|${unit}|${height}|${JSON.stringify(data)}`;

  const ref = useChartHost((width) => {
    if (!data.length) {
      const stub = document.createElement("div");
      stub.className = "rui-chart-wrap";
      stub.innerHTML = `<div class="rui-empty"><p class="rui-empty__desc">该时间范围内没有流量数据。</p></div>`;
      return { el: stub };
    }
    const wrap = document.createElement("div");
    wrap.className = "rui-chart-wrap";
    const note = document.createElement("div");
    note.className = "rui-chart-peak-note mono";
    note.textContent = `峰值 ${fmtBytes(max)}${unit}`;
    const colors = lineColors();
    const dense = data.length > 60;
    const maxTicks = Math.max(2, Math.floor(width / 92));
    const step = Math.max(1, Math.ceil(data.length / maxTicks));
    const labels = data.map((d, i) => (i % step === 0 || i === data.length - 1 ? d.label : ""));
    const chart = createLineChart({
      labels,
      series: [
        { name: "下行", values: data.map((d) => d.down), color: colors.down },
        { name: "上行", values: data.map((d) => d.up), color: colors.up },
      ],
      width,
      height,
      smooth: true,
      area: true,
      showLegend: true,
      showGrid: true,
      yTicks: 4,
      ariaLabel: "流量趋势折线图",
      className: dense ? "is-dense" : "",
    });
    wrap.appendChild(chart.el);
    wrap.appendChild(note);
    return { el: wrap, destroy: chart.destroy };
  }, sig, active);

  return <div ref={ref} className="stats-chart stats-chart--line" id="stats-line" />;
}

export function BarChart({ rows, valueOf, labelOf, theme = "light", height = 102, active = true }) {
  const data = (rows || []).map((r) => ({ label: String(labelOf(r)), value: Number(valueOf(r)) || 0 }));
  const sig = `${theme}|${height}|${JSON.stringify(data)}`;

  const ref = useChartHost((width) => {
    if (!data.length) {
      const stub = document.createElement("div");
      stub.innerHTML = `<div class="rui-empty"><p class="rui-empty__desc">该时间范围内没有流量数据。</p></div>`;
      return { el: stub };
    }
    const step = Math.max(1, Math.ceil(data.length / 12));
    const labels = data.map((d, i) => (i % step === 0 || i === data.length - 1 ? d.label : ""));
    const color = lineColors().down;
    return createBarChart({
      labels,
      series: [{ name: "流量", values: data.map((d) => d.value), color }],
      width,
      height,
      showLegend: false,
      ariaLabel: "流量柱状图",
    });
  }, sig, active);

  return <div ref={ref} className="stats-chart" />;
}

export function DonutChart({ rows, nameOf, valueOf, theme = "light", active = true }) {
  const sorted = (rows || [])
    .map((r) => ({ name: nameOf(r), val: valueOf(r) }))
    .filter((r) => r.val > 0)
    .sort((a, b) => b.val - a.val);
  const sig = `${theme}|${JSON.stringify(sorted)}`;

  const ref = useChartHost((width) => {
    if (!sorted.length) {
      const stub = document.createElement("div");
      stub.innerHTML = `<div class="rui-empty"><p class="rui-empty__desc">暂无出口分布数据。</p></div>`;
      return { el: stub };
    }
    const slices = sorted.slice(0, 6);
    if (sorted.length > 6) {
      const rest = sorted.slice(6).reduce((s, r) => s + r.val, 0);
      if (rest > 0) slices.push({ name: `其他 (${sorted.length - 6})`, val: rest });
    }
    const total = slices.reduce((s, r) => s + r.val, 0) || 1;
    const w = Math.min(240, width);
    return createPieChart({
      data: slices.map((s) => ({ name: s.name, value: s.val })),
      width: w,
      height: 136,
      donut: true,
      showPercent: true,
      centerValue: fmtBytes(total),
      centerLabel: `${slices.length} 个出口`,
      ariaLabel: "出口分布环形图",
    });
  }, sig, active);

  return <div ref={ref} className="stats-donut-host" />;
}

export function RankList({ rows, nameOf, valueOf, limit = 10 }) {
  if (!rows || !rows.length) return <Empty description="暂无数据。" icon="inbox" />;
  const total = rows.reduce((s, r) => s + valueOf(r), 0) || 1;
  const top = rows.slice().sort((a, b) => valueOf(b) - valueOf(a)).slice(0, limit);
  return (
    <>
      {top.map((r, i) => {
        const v = valueOf(r);
        const name = nameOf(r);
        return (
          <div className="rank-row" key={i}>
            <span className="rank-name" title={name}>{name}</span>
            <span className="rank-track">
              <span className="rank-fill" style={{ width: Math.min(100, (v / total) * 100).toFixed(1) + "%" }} />
            </span>
            <span className="rank-val">{fmtBytes(v)}</span>
            <span className="rank-pct">{((v / total) * 100).toFixed(0)}%</span>
          </div>
        );
      })}
    </>
  );
}

export function Heatmap({ matrix }) {
  if (!matrix || !matrix.length) return <Empty description="暂无分时段热力数据。" icon="activity" />;
  let max = 0;
  for (const row of matrix) for (const v of row.hours || []) if (v > max) max = v;
  const levelOf = (v) => {
    if (!v || max <= 0) return 0;
    const r = v / max;
    if (r < 0.12) return 1;
    if (r < 0.35) return 2;
    if (r < 0.68) return 3;
    return 4;
  };
  return (
    <div className="heatmap-wrap">
      <div className="heatmap-row heatmap-head">
        <span className="heatmap-day" />
        {Array.from({ length: 24 }, (_, h) => (
          <span className="heatmap-h" key={h}>{h % 3 === 0 ? String(h).padStart(2, "0") : ""}</span>
        ))}
      </div>
      {matrix.map((row) => (
        <div className="heatmap-row" key={row.day}>
          <span className="heatmap-day" title={row.day}>{row.day.slice(5)}</span>
          {Array.from({ length: 24 }, (_, h) => {
            const v = (row.hours && row.hours[h]) || 0;
            return (
              <span
                key={h}
                className={`heatmap-cell lv-${levelOf(v)}`}
                title={`${row.day} ${String(h).padStart(2, "0")}:00–${String(h).padStart(2, "0")}:59 · ${fmtBytes(v)}`}
              />
            );
          })}
        </div>
      ))}
      <div className="heatmap-legend">
        <span className="dim">低</span>
        {[0, 1, 2, 3, 4].map((lv) => <span key={lv} className={`heatmap-cell lv-${lv}`} />)}
        <span className="dim">高（峰值 {fmtBytes(max)}/h）</span>
      </div>
    </div>
  );
}

export function StatsReadout({ label, num, unit, sub, cls = "" }) {
  return (
    <div className={"readout" + (cls ? " " + cls : "")}>
      <div className="readout-label">{label}</div>
      <div className="readout-value" title={unit ? num + " " + unit : num}>
        {num}
        {unit ? <small>{unit}</small> : null}
      </div>
      <div className="readout-sub mono">{sub || "—"}</div>
    </div>
  );
}
