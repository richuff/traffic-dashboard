"use strict";

import { createProgress, createTimeline } from "/vendor/richuff-ui/vanilla/index.js";
import { $, fmtBytes, fmtBytesParts, fmtTime, scopeDayLabel } from "../utils/format.js";
import { showEmpty } from "../utils/feedback.js";
import { renderSpark } from "../utils/charts.js";
import { bus, renderSig, state } from "../state.js";

let cover = null;

export function initRail() {
  const host = $("cover-host");
  host.innerHTML = "";
  cover = createProgress({ percent: 100, showText: false, className: "cover-progress" });
  host.appendChild(cover.el);

  bus.on("theme:change", () => {
    if (state.data) renderSpark($("spark"), $("spark-span"), state.data.timeline || [], state.theme);
  });
}

export function renderKpi(d) {
  if (!d) return;
  const k = d.kpi;
  const total = (k.up || 0) + (k.down || 0);
  const scope = scopeDayLabel(d);

  const downParts = fmtBytesParts(k.down);
  $("hero-label").textContent = scope === "今日" ? "今日下行" : (scope === "全部日期" ? "全部日期下行" : `${scope} 下行`);
  $("hero-down").innerHTML = `${downParts.num}<small>${downParts.unit}</small>`;
  $("hero-up").textContent = fmtBytes(k.up);
  $("hero-total").textContent = fmtBytes(total);

  const rateDown = fmtBytesParts(k.downRate || 0);
  const rateEl = $("rate-down");
  if (rateEl) {
    rateEl.innerHTML = `${rateDown.num}<small>${rateDown.unit}/s</small>`;
    rateEl.title = `近 10 秒平均下行速率 ${fmtBytes(k.downRate || 0)}/s`;
    const rateUpEl = $("rate-up");
    if (rateUpEl) rateUpEl.textContent = fmtBytes(k.upRate || 0) + "/s";
  }

  $("m-active").innerHTML = `${k.active || 0}<small>条</small>`;
  $("m-procs").textContent = k.procs || 0;
  $("m-hosts").textContent = k.hosts || 0;
  $("m-hits").textContent = Number(k.hits || 0).toLocaleString("en-US");

  $("k-up").textContent = fmtBytes(k.kernelUp);
  $("k-down").textContent = fmtBytes(k.kernelDown);
  $("k-polls").textContent = d.status.pollCount || 0;

  const kernelDay = (k.kernelDayUp || 0) + (k.kernelDayDown || 0);
  const gap = k.gapTotal || 0;
  const sessLedger = (k.sessionUp || 0) + (k.sessionDown || 0);
  const sessKernel = (k.sessionKernelUp || 0) + (k.sessionKernelDown || 0);

  $("k-daytotal-label").textContent = d.day === "all" ? "全期内核" : (scope === "今日" ? "今日内核" : `${scope} 内核`);
  $("k-daytotal").textContent = fmtBytes(kernelDay);
  $("k-ledger").textContent = fmtBytes(total);
  $("k-gap").textContent = fmtBytes(gap);
  $("k-sess").textContent = fmtBytes(sessKernel);
  $("k-sess-ledger").textContent = fmtBytes(sessLedger);

  const coverVal = k.coverage == null ? 1 : k.coverage;
  const pct = Math.max(0, Math.min(100, coverVal * 100));
  const level = pct >= 95 ? "good" : pct >= 80 ? "warn" : "bad";
  if (cover) {
    cover.setPercent(pct);
    cover.el.className = `rui-progress cover-progress rui-progress--${
      level === "good" ? "success" : level === "warn" ? "warning" : "danger"}`;
  }

  const coverRibbon = $("cover-pct");
  if (coverRibbon) {
    coverRibbon.className = `readout-value is-${level}`;
    coverRibbon.innerHTML = `${pct.toFixed(1)}<small>%</small>`;
  }
  const coverRail = $("cover-pct-rail");
  if (coverRail) {
    coverRail.className = `cover-pct mono is-${level}`;
    coverRail.textContent = pct.toFixed(1) + "%";
  }
  $("k-gap").dataset.level = level;

  const pollMs = d.status.pollMs || 2000;
  const pollLabel = pollMs < 1000 ? `${pollMs} 毫秒` : `${(pollMs / 1000).toFixed(1).replace(/\.0$/, "")} 秒`;
  $("cover-note").textContent =
    `${pollLabel}轮询仍可能漏掉更短的连接，差额即「未归因」。${scope === "今日" ? "今日" : scope}内核累计 ${fmtBytes(kernelDay)}。`;
  $("cover-note").title =
    `本次运行：内核跑 ${fmtBytes(sessKernel)}，台账记到 ${fmtBytes(sessLedger)}，` +
    `差额 ${fmtBytes(gap)} 来自轮询间隔内建立又关闭的短连接。\n` +
    `${scope}内核累计 ${fmtBytes(kernelDay)}（含本服务启动前的部分）。`;

  renderSpark($("spark"), $("spark-span"), d.timeline || [], state.theme);
}

export function renderEvents(d) {
  if (!d) return;
  const host = $("events-host");
  const evs = d.events || [];
  const badge = $("event-count");

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const alerts = evs.filter((e) => e.kind === "alert" && e.ts >= todayStart.getTime()).length;
  if (badge) {
    badge.textContent = alerts > 99 ? "99+" : String(alerts);
    badge.hidden = alerts === 0;
    badge.title = alerts ? `今天有 ${alerts} 条流量告警` : "";
  }

  const sig = evs.length ? `${evs.length}|${evs[0].ts}|${evs[0].message}` : "empty";
  if (renderSig.events === sig) return;
  renderSig.events = sig;

  if (!evs.length) {
    showEmpty(host, "暂无事件记录", "clock");
    return;
  }

  host.innerHTML = "";
  const tl = createTimeline({
    items: evs.map((e) => ({
      title: e.message,
      timestamp: fmtTime(e.ts),
      status: e.kind === "alert" ? "err" : e.kind === "node" ? "warn" : "muted",
    })),
  });

  evs.forEach((e, i) => {
    const item = tl.el.children[i];
    if (item && e.kind === "alert") item.classList.add("is-alert");
  });

  host.appendChild(tl.el);
}
