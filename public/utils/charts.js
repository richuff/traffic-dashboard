"use strict";

import { fmtBytes, esc } from "./format.js";
import { showEmpty } from "./feedback.js";
import { createLineChart, createBarChart, createPieChart } from "/vendor/richuff-ui/vanilla/index.js";

const chartCache = new WeakMap();

/* 图表按容器实际宽度绘制：SVG 不再被等比拉伸，字号/线条/高度保持设计尺寸 */
const widthBindings = new WeakMap();

function hostContentWidth(host, fallback = 640) {
  const cs = getComputedStyle(host);
  const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const w = Math.round((host.clientWidth || 0) - pad);
  return w >= 240 ? w : fallback;
}

function bindChartWidth(host, rerender) {
  const prev = widthBindings.get(host);
  if (prev) {
    prev.rerender = rerender;
    prev.width = host.clientWidth;
    return;
  }
  if (typeof ResizeObserver === "undefined") return;
  const entry = { rerender, width: host.clientWidth };
  widthBindings.set(host, entry);
  new ResizeObserver(() => {
    if (Math.abs(host.clientWidth - entry.width) < 16) return;
    entry.width = host.clientWidth;
    requestAnimationFrame(() => entry.rerender());
  }).observe(host);
}

/* 用 richuff-ui 官方图表组件渲染（.rui-chart__*），统一走本项目的缓存与空态 */
function mountChart(host, sig, className, factory) {
  if (!host) return;
  if (chartCache.get(host) === sig) return;
  chartCache.set(host, sig);
  host.innerHTML = "";
  const inst = factory();
  if (inst && inst.el) host.appendChild(inst.el);
}

function lineColors() {
  const css = getComputedStyle(document.documentElement);
  const pick = (name, fallback) => {
    const v = css.getPropertyValue(name).trim();
    return v || fallback;
  };
  return {
    down: pick("--down", "#4f46e5"),
    up: pick("--up", "#10b981"),
  };
}

function hitCache(el, sig) {
  if (!el) return true;
  if (chartCache.get(el) === sig) return true;
  chartCache.set(el, sig);
  return false;
}

/* 流量趋势面积图：CSS 变量自适应明暗主题，按分钟签名缓存 */
export function renderSpark(svg, label, points, theme = "light") {
  if (!svg) return;
  const nowMin = Math.floor(Date.now() / 60000);
  const last = points.length ? points[points.length - 1] : null;
  const sig = `${theme}|${nowMin}|${points.length}|${last ? last.minute + ":" + last.down : ""}`;
  if (hitCache(svg, sig)) return;

  const W = 300;
  const H = 76;
  const map = new Map();
  let first = Infinity;
  for (const p of points) {
    map.set(p.minute, p);
    if (p.minute < first) first = p.minute;
  }

  const axisColor = "var(--line)";
  const mutedColor = "var(--ink-3)";
  const lineColor = "var(--accent)";

  const empty = (text) => {
    svg.innerHTML =
      `<line x1="0" y1="${H - 1}" x2="${W}" y2="${H - 1}" stroke="${axisColor}" stroke-width="1"/>` +
      `<text x="${W / 2}" y="${H / 2}" fill="${mutedColor}" font-size="10" text-anchor="middle" font-family="ui-monospace,monospace">${esc(text)}</text>`;
  };

  if (!map.size) {
    if (label) label.textContent = "暂无数据";
    return empty("暂无流量");
  }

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

  if (label) label.textContent = span >= 120 ? `近 ${Math.round(span / 60)} 小时` : `近 ${span} 分钟`;

  if (max === 0) {
    if (label) label.textContent = "近 30 分钟";
    return empty("窗口内暂无流量");
  }

  const stepX = W / (series.length - 1 || 1);
  const pts = series.map((v, i) => [i * stepX, H - 2 - (v / max) * (H - 10)]);
  const line = pts.map((p, i) => (i === 0 ? "M" : "L") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
  const area = line + ` L${W} ${H} L0 ${H} Z`;

  svg.innerHTML = `
    <defs>
      <linearGradient id="sparkFill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${lineColor}" stop-opacity="0.24"/>
        <stop offset="100%" stop-color="${lineColor}" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <line x1="0" y1="${H - 1}" x2="${W}" y2="${H - 1}" stroke="${axisColor}" stroke-width="1"/>
    <path d="${area}" fill="url(#sparkFill)"/>
    <path d="${line}" fill="none" stroke="${lineColor}" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/>
    <text x="0" y="9" fill="${mutedColor}" font-size="8.5" font-family="ui-monospace,monospace">${fmtBytes(max)}</text>
  `;
}

/* 纵向柱状图：改用 richuff-ui 官方柱状图组件 */
export function renderBarChart(host, rows, valueOf, labelOf, fmt) {
  if (!host) return;
  const data = (rows || []).map((r) => ({ label: String(labelOf(r)), value: Number(valueOf(r)) || 0 }));
  const width = hostContentWidth(host);
  const sig = `${width}|${document.documentElement.dataset.theme || "light"}|${JSON.stringify(data)}`;
  mountChart(host, sig, "rui-chart--bar-host", () => {
    if (!data.length) {
      const stub = document.createElement("div");
      showEmpty(stub, "该时间范围内没有流量数据。", "activity");
      return { el: stub };
    }
    // 标签过密时抽稀，仅保留首尾与等距采样
    const step = Math.max(1, Math.ceil(data.length / 12));
    const labels = data.map((d, i) => (i % step === 0 || i === data.length - 1 ? d.label : ""));
    const color = lineColors().down;
    return createBarChart({
      labels,
      series: [{ name: "流量", values: data.map((d) => d.value), color }],
      width,
      height: 128,
      showLegend: false,
      ariaLabel: "流量柱状图",
    });
  });
  bindChartWidth(host, () => renderBarChart(host, rows, valueOf, labelOf, fmt));
}

/* 横向排名条（带缓存） */
export function renderRankList(host, rows, nameOf, valueOf, limit = 10) {
  if (!host) return;
  const sig = limit + "|" + JSON.stringify(rows.map((r) => [nameOf(r), valueOf(r)]));
  if (hitCache(host, sig)) return;

  host.innerHTML = "";
  if (!rows.length) {
    showEmpty(host, "暂无数据。", "inbox");
    return;
  }
  const top = rows.slice().sort((a, b) => valueOf(b) - valueOf(a)).slice(0, limit);
  const total = rows.reduce((s, r) => s + valueOf(r), 0) || 1;
  const frag = document.createDocumentFragment();
  for (const r of top) {
    const v = valueOf(r);
    const item = document.createElement("div");
    item.className = "rank-row";
    const name = document.createElement("span");
    name.className = "rank-name";
    name.textContent = nameOf(r);
    name.title = nameOf(r);
    const track = document.createElement("span");
    track.className = "rank-track";
    const fill = document.createElement("span");
    fill.className = "rank-fill";
    fill.style.width = Math.min(100, v / total * 100).toFixed(1) + "%";
    track.appendChild(fill);
    const amount = document.createElement("span");
    amount.className = "rank-val";
    amount.textContent = fmtBytes(v);
    const pct = document.createElement("span");
    pct.className = "rank-pct";
    pct.textContent = (v / total * 100).toFixed(0) + "%";
    item.append(name, track, amount, pct);
    frag.appendChild(item);
  }
  host.appendChild(frag);
}

/* 环形饼图：出口分布可视化，改用 richuff-ui 官方饼图组件（颜色由 richuff-ui 默认色板提供） */
export function renderDonutChart(host, rows, nameOf, valueOf) {
  if (!host) return;
  const sorted = rows
    .map((r) => ({ name: nameOf(r), val: valueOf(r) }))
    .filter((r) => r.val > 0)
    .sort((a, b) => b.val - a.val);

  const sig = JSON.stringify(sorted);
  const width = Math.min(360, hostContentWidth(host));
  mountChart(host, `${width}|${sig}`, "rui-chart--donut-host", () => {
    if (!sorted.length) {
      const stub = document.createElement("div");
      showEmpty(stub, "暂无出口分布数据。", "pie-chart");
      return { el: stub };
    }

    // 前 6 项独立着色，其余归并到「其他」
    const slices = sorted.slice(0, 6);
    if (sorted.length > 6) {
      const rest = sorted.slice(6).reduce((s, r) => s + r.val, 0);
      if (rest > 0) slices.push({ name: `其他 (${sorted.length - 6})`, val: rest });
    }
    const total = slices.reduce((s, r) => s + r.val, 0) || 1;

    return createPieChart({
      data: slices.map((s) => ({ name: s.name, value: s.val })),
      width,
      height: 188,
      donut: true,
      showPercent: true,
      centerValue: fmtBytes(total),
      centerLabel: `${slices.length} 个出口`,
      ariaLabel: "出口分布环形图",
    });
  });
  bindChartWidth(host, () => renderDonutChart(host, rows, nameOf, valueOf));
}

/**
 * 折线趋势图：用 richuff-ui 官方折线图组件渲染下行 / 上行双序列。
 * rows: [{ label, down, up }]，按 label 升序传入。
 */
export function renderLineChart(host, rows, opts = {}) {
  if (!host) return;
  const { unit = "", height = 150 } = opts;
  const data = (rows || []).map((r) => ({
    label: String(r.label),
    down: Number(r.down) || 0,
    up: Number(r.up) || 0,
  }));
  const width = hostContentWidth(host);
  const sig = `${width}|${unit}|${height}|${document.documentElement.dataset.theme || "light"}|${JSON.stringify(data)}`;
  mountChart(host, sig, "rui-chart--line-host", () => {
    const wrap = document.createElement("div");
    wrap.className = "rui-chart-wrap";
    if (!data.length) {
      showEmpty(wrap, "该时间范围内没有流量数据。", "activity");
      return { el: wrap };
    }

    const max = Math.max(1, ...data.map((d) => Math.max(d.down, d.up)));
    const note = document.createElement("div");
    note.className = "rui-chart-peak-note mono";
    note.textContent = `峰值 ${fmtBytes(max)}${unit}`;

    const colors = lineColors();
    // 点过密时隐藏圆点，避免连成一片；宽度决定刻度数量，避免标签重叠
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
  });
  bindChartWidth(host, () => renderLineChart(host, rows, opts));
}

/* 天 × 24 小时时段热力图（纯 DOM Grid + 5 档强度色阶，带缓存） */
export function renderHeatmap(host, matrix) {
  if (!host) return;
  const sig = JSON.stringify(matrix || []);
  if (hitCache(host, sig)) return;

  host.innerHTML = "";
  if (!matrix || !matrix.length) {
    showEmpty(host, "暂无分时段热力数据。", "activity");
    return;
  }

  let max = 0;
  for (const row of matrix) {
    for (const v of (row.hours || [])) {
      if (v > max) max = v;
    }
  }

  const levelOf = (v) => {
    if (!v || max <= 0) return 0;
    const r = v / max;
    if (r < 0.12) return 1;
    if (r < 0.35) return 2;
    if (r < 0.68) return 3;
    return 4;
  };

  const wrap = document.createElement("div");
  wrap.className = "heatmap-wrap";

  const head = document.createElement("div");
  head.className = "heatmap-row heatmap-head";
  head.innerHTML = `<span class="heatmap-day"></span>` +
    Array.from({ length: 24 }, (_, h) => `<span class="heatmap-h">${h % 3 === 0 ? String(h).padStart(2, "0") : ""}</span>`).join("");
  wrap.appendChild(head);

  for (const row of matrix) {
    const rEl = document.createElement("div");
    rEl.className = "heatmap-row";
    const dSpan = document.createElement("span");
    dSpan.className = "heatmap-day";
    dSpan.textContent = row.day.slice(5);
    dSpan.title = row.day;
    rEl.appendChild(dSpan);

    for (let h = 0; h < 24; h++) {
      const v = (row.hours && row.hours[h]) || 0;
      const cell = document.createElement("span");
      cell.className = `heatmap-cell lv-${levelOf(v)}`;
      cell.title = `${row.day} ${String(h).padStart(2, "0")}:00–${String(h).padStart(2, "0")}:59 · ${fmtBytes(v)}`;
      rEl.appendChild(cell);
    }
    wrap.appendChild(rEl);
  }

  const foot = document.createElement("div");
  foot.className = "heatmap-legend";
  foot.innerHTML = `
    <span class="dim">低</span>
    <span class="heatmap-cell lv-0"></span>
    <span class="heatmap-cell lv-1"></span>
    <span class="heatmap-cell lv-2"></span>
    <span class="heatmap-cell lv-3"></span>
    <span class="heatmap-cell lv-4"></span>
    <span class="dim">高（峰值 ${fmtBytes(max)}/h）</span>
  `;
  wrap.appendChild(foot);
  host.appendChild(wrap);
}
