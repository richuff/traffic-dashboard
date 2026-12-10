"use strict";

/**
 * CSV 导出：把当前面板「已经渲染的那份数据」原样落盘。
 * 数据来源全部是 state（records / data / stats），不额外发请求，
 * 因此导出内容与屏幕所见严格一致。
 */

import { createButton, toast } from "/vendor/richuff-ui/vanilla/index.js";
import { $, fmtBytes } from "../utils/format.js";
import { downloadCsv, stamp } from "../utils/csv.js";
import { sortRows } from "../utils/table.js";
import { state } from "../state.js";

const BTN = { label: "导出 CSV", variant: "ghost", size: "sm", icon: "download" };

/* 文件名里的筛选后缀，让多份导出放一起还能分清 */
function filterTag() {
  const parts = [];
  if (state.day && state.day !== "all") parts.push(state.day);
  else if (state.day === "all") parts.push("全部日期");
  else if (state.data && state.data.today) parts.push(state.data.today);
  if (state.q) parts.push("搜索-" + state.q.replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 24));
  if (state.exit) parts.push("出口-" + state.exit);
  if (state.rule) parts.push("规则-" + state.rule);
  return parts.length ? "_" + parts.join("_") : "";
}

function bytesRow(name, up, down, extra) {
  const u = Number(up) || 0;
  const d = Number(down) || 0;
  return [name, d, u, d + u, fmtBytes(d + u), ...extra];
}

function emit(prefix, headers, rows) {
  if (!rows.length) {
    toast.warning("当前没有可导出的数据");
    return;
  }
  const name = `${prefix}${filterTag()}_${stamp()}.csv`;
  downloadCsv(name, headers, rows);
  toast.success(`已导出 ${rows.length} 行 → ${name}`);
}

function mount(hostId, onClick) {
  const host = $(hostId);
  if (!host) return;
  host.innerHTML = "";
  host.appendChild(createButton({ ...BTN, onClick }).el);
}

/* ───────────── 进程 ───────────── */
export function exportProcs() {
  const d = state.data;
  if (!d) return toast.warning("数据尚未加载完成");
  const rows = sortRows(d.procs || [], state.sortProcs);
  emit("流量台账_按进程", ["进程", "下行(字节)", "上行(字节)", "总量(字节)", "总量(可读)", "域名数", "连接数"],
    rows.map((r) => bytesRow(r.proc, r.up, r.down, [r.hosts || 0, r.hits || 0])));
}

/* ───────────── 域名 ───────────── */
export function exportHosts() {
  const d = state.data;
  if (!d) return toast.warning("数据尚未加载完成");
  const rows = sortRows(d.hosts || [], state.sortHosts);
  emit("流量台账_按域名", ["域名", "下行(字节)", "上行(字节)", "总量(字节)", "总量(可读)", "进程数", "连接数"],
    rows.map((r) => bytesRow(r.host, r.up, r.down, [r.procs || 0, r.hits || 0])));
}

/* ───────────── 规则 ───────────── */
export function exportRoutes() {
  const d = state.data;
  if (!d) return toast.warning("数据尚未加载完成");
  const rows = d.routes || [];
  emit("流量台账_按规则", ["规则", "匹配内容", "出口", "下行(字节)", "上行(字节)", "总量(字节)", "总量(可读)", "连接数"],
    rows.map((r) => {
      const u = Number(r.up) || 0;
      const dn = Number(r.down) || 0;
      return [r.rule || "Match", r.rule_payload || "", r.proxy || "DIRECT", dn, u, dn + u, fmtBytes(dn + u), r.hits || 0];
    }));
}

/* ───────────── 原始台账 ───────────── */
export function exportRecords() {
  const rows = state.records || [];
  emit(
    "流量台账_原始记录",
    ["日期", "进程", "域名", "出口", "规则", "匹配内容", "网络", "下行(字节)", "上行(字节)", "总量(字节)", "总量(可读)", "连接数", "首次出现", "最后活动"],
    rows.map((r) => {
      const u = Number(r.up) || 0;
      const dn = Number(r.down) || 0;
      return [
        r.day, r.proc, r.host, r.proxy || "DIRECT", r.rule || "Match", r.rule_payload || "",
        r.network || "", dn, u, dn + u, fmtBytes(dn + u), r.hits || 0,
        r.first_seen ? new Date(r.first_seen).toISOString() : "",
        r.last_seen ? new Date(r.last_seen).toISOString() : "",
      ];
    }),
  );
}

/* ───────────── 统计概览（单文件多维度，首列「维度」区分） ───────────── */
export function exportStats() {
  const s = state.stats;
  if (!s) return toast.warning("统计数据尚未加载完成");

  const rows = [];
  for (const r of s.days || []) rows.push(bytesRow(r.day, r.up, r.down, ["每日趋势"]));
  (s.hours || []).forEach((v, h) => rows.push(bytesRow(`${String(h).padStart(2, "0")}:00`, 0, v, ["分时段"])));
  for (const row of s.heatmap || []) {
    (row.hours || []).forEach((v, h) => {
      if (v > 0) rows.push(bytesRow(`${row.day} ${String(h).padStart(2, "0")}:00`, 0, v, ["热力图"]));
    });
  }
  for (const r of s.procs || []) rows.push(bytesRow(r.proc, r.up, r.down, ["进程排行"]));
  for (const r of s.hosts || []) rows.push(bytesRow(r.host, r.up, r.down, ["域名排行"]));
  for (const r of s.proxies || []) rows.push(bytesRow(r.name, r.up, r.down, ["出口分布"]));
  for (const r of s.rules || []) rows.push(bytesRow(r.name, r.up, r.down, ["规则分布"]));

  emit(
    `流量台账_统计_${s.hourLabel || "概览"}`,
    ["名称", "下行(字节)", "上行(字节)", "总量(字节)", "总量(可读)", "维度"],
    rows,
  );
}

/* ───────────── 挂载 ───────────── */
export function initExport() {
  mount("export-procs", exportProcs);
  mount("export-hosts", exportHosts);
  mount("export-routes", exportRoutes);
  mount("export-stats", exportStats);
  mount("export-records", exportRecords);
}
