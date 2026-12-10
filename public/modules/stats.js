"use strict";

import { $, esc, fmtBytes, fmtBytesParts, isAbortError } from "../utils/format.js";
import { showError, showLoading } from "../utils/feedback.js";
import { renderBarChart, renderDonutChart, renderHeatmap, renderLineChart, renderRankList } from "../utils/charts.js";
import { fetchStatsApi } from "../api.js";
import { bus, buildQuery, renderSig, setState, state } from "../state.js";

function statsReadout(label, num, unit, sub, cls = "") {
  const el = document.createElement("div");
  el.className = "readout" + (cls ? " " + cls : "");
  const valHtml = unit
    ? `${esc(num)}<small>${esc(unit)}</small>`
    : esc(num);
  el.innerHTML =
    `<div class="readout-label">${esc(label)}</div>` +
    `<div class="readout-value" title="${esc(unit ? num + " " + unit : num)}">${valHtml}</div>` +
    `<div class="readout-sub mono">${esc(sub || "—")}</div>`;
  return el;
}

export function initStats() {
  document.querySelectorAll("#stats-range .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#stats-range .seg-btn").forEach((b) => b.classList.remove("is-active"));
      btn.classList.add("is-active");
      const r = btn.dataset.r;
      setState({ statsRange: r === "all" ? "all" : Number(r) });
      bus.emit("stats:range-change");
    });
  });
}

export async function fetchStats({ priority = false, silent = false } = {}) {
  if (!silent && !state.stats) {
    showLoading($("stats-daily"), 3);
  }
  try {
    const res = await fetchStatsApi(buildQuery(), state.statsRange, { priority });
    if (res.skipped || res.aborted) return;
    setState({ stats: res.data });
    if (state.tab === "stats") renderStats(res.data);
  } catch (e) {
    if (isAbortError(e)) return;
    if (!silent) showError($("stats-daily"), "加载统计数据失败：" + e.message, () => fetchStats({ priority: true }));
  }
}

export function renderStats(s) {
  if (!s) return;
  const sig = JSON.stringify(s);
  if (renderSig.stats === sig) return;
  renderSig.stats = sig;

  const days = s.days || [];
  const sum = s.totals || { up: 0, down: 0, total: 0, days: 0 };
  const dailyAvg = days.length ? sum.total / days.length : 0;
  const peak = days.slice().sort((a, b) => ((b.up || 0) + (b.down || 0)) - ((a.up || 0) + (a.down || 0)))[0];
  const upRatio = sum.total ? (sum.up / sum.total * 100).toFixed(1) : "0.0";

  const isSingleDay = s.day && s.day !== "all";
  const descEl = $("stats-desc");
  if (descEl) {
    descEl.textContent = isSingleDay
      ? `当前已按顶部日期锁定为单日（${s.day}）；点击右侧区间按钮可切回跨天统计。`
      : `基于历史台账的跨天时间趋势、热力图、进程/域名排行与出口分布（当前范围：${s.hourLabel}）。`;
  }
  // 单日视图下区间按钮不亮，避免“近 7 天”与单日数据矛盾
  document.querySelectorAll("#stats-range .seg-btn").forEach((b) => {
    b.classList.toggle("is-active", !isSingleDay && String(s.range) === b.dataset.r);
  });
  const hourTitle = $("stats-hours-title");
  if (hourTitle) {
    hourTitle.textContent = isSingleDay ? `${s.day} 分时段流量` : `${s.hourLabel}汇总分时段流量`;
  }

  const totalP = fmtBytesParts(sum.total);
  const downP = fmtBytesParts(sum.down);
  const upP = fmtBytesParts(sum.up);
  const avgP = fmtBytesParts(dailyAvg);
  const peakP = peak ? fmtBytesParts((peak.up || 0) + (peak.down || 0)) : null;

  const kpis = $("stats-kpis");
  kpis.className = "ribbon ribbon--compact";
  kpis.innerHTML = "";
  kpis.append(
    statsReadout("区间总量", totalP.num, totalP.unit, `${days.length} 天有记录`, "is-live"),
    statsReadout("下行", downP.num, downP.unit, `占比 ${(100 - Number(upRatio)).toFixed(1)}%`, "is-down"),
    statsReadout("上行", upP.num, upP.unit, `占比 ${upRatio}%`, "is-up"),
    statsReadout("日均消耗", avgP.num, avgP.unit, "按有记录天数"),
    statsReadout("单日峰值", peakP ? peakP.num : "—", peakP ? peakP.unit : "", peak ? peak.day : "无记录", "is-peak"),
  );

  renderLineChart(
    $("stats-line"),
    days.map((r) => ({ label: r.day.slice(5), down: r.down || 0, up: r.up || 0 })),
  );

  renderBarChart(
    $("stats-daily"), days,
    (r) => (r.up || 0) + (r.down || 0),
    (r) => r.day.slice(5),
    fmtBytes,
  );

  renderBarChart(
    $("stats-hours"),
    (s.hours || []).map((v, h) => ({ h, v })),
    (r) => r.v,
    (r) => String(r.h).padStart(2, "0"),
    fmtBytes,
  );

  renderHeatmap($("stats-heatmap"), s.heatmap || []);

  renderRankList($("stats-procs"), s.procs || [], (r) => r.proc, (r) => (r.up || 0) + (r.down || 0));
  renderRankList($("stats-hosts"), s.hosts || [], (r) => r.host, (r) => (r.up || 0) + (r.down || 0));
  renderDonutChart($("stats-proxies"), s.proxies || [], (r) => r.name, (r) => (r.up || 0) + (r.down || 0));
  renderRankList($("stats-rules"), s.rules || [], (r) => r.name, (r) => (r.up || 0) + (r.down || 0));
}
