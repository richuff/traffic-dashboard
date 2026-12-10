"use strict";

import { $, esc, fmtBytes, fmtTime, isAbortError, isDirect, splitNodeLabel } from "../utils/format.js";
import { showEmpty, showError, showLoading } from "../utils/feedback.js";
import { renderTable } from "../utils/table.js";
import { fetchRecordsApi } from "../api.js";
import { buildQuery, renderSig, setState, state } from "../state.js";

export async function fetchRecords({ priority = false, silent = false } = {}) {
  const host = $("table-records");
  if (!silent && !state.records.length) showLoading(host, 6);

  try {
    const res = await fetchRecordsApi(buildQuery(), { priority });
    if (res.skipped || res.aborted) return;
    setState({ records: (res.data && res.data.rows) || [] });
    if (state.tab === "records") renderRecords();
  } catch (e) {
    if (isAbortError(e)) return;
    if (!silent) showError(host, "加载台账失败：" + e.message, () => fetchRecords({ priority: true }));
  }
}

export function renderRecords() {
  const host = $("table-records");
  const rows = state.records;

  if (!rows.length) {
    const sig = "empty|" + buildQuery();
    if (renderSig.records === sig) return;
    renderSig.records = sig;
    return showEmpty(host, "没有匹配的记录，试试换个日期，或者清空搜索与筛选条件。", "search");
  }

  const sig = JSON.stringify(rows.map((r) => [r.day, r.proc, r.host, r.proxy, r.down, r.up, r.hits, r.last_seen]));
  if (renderSig.records === sig) return;
  renderSig.records = sig;

  renderTable(host, {
    compact: true,
    columns: [
      { title: "日期", width: "98px", render: (r) => ({ html: `<span class="cell-mono dim">${esc(r.day)}</span>` }) },
      { title: "进程", width: "126px", titleOf: (r) => r.proc, render: (r) => ({ html: `<span class="cell-name">${esc(r.proc)}</span>` }) },
      { title: "域名", width: "168px", titleOf: (r) => r.host, render: (r) => ({ html: `<span class="cell-name" title="${esc(r.host)}">${esc(r.host)}</span>` }) },
      {
        title: "出口",
        width: "144px",
        titleOf: (r) => (isDirect(r.proxy) ? "DIRECT（直连）" : r.proxy),
        render: (r) => {
          const direct = isDirect(r.proxy);
          const isReject = r.proxy === "REJECT";
          const dotCls = isReject ? "is-alert" : (direct ? "is-direct" : "is-proxy");
          const label = direct ? (isReject ? "REJECT" : "直连") : splitNodeLabel(r.proxy).main;
          return {
            html: `<span class="cell-with-dot"><i class="sig-dot ${dotCls}"></i><span class="cell-mono ${direct ? "dim" : "is-accent"}">${esc(label)}</span></span>`,
          };
        },
      },
      {
        title: "规则",
        width: "214px",
        titleOf: (r) => (r.rule_payload ? `${r.rule}/${r.rule_payload}` : (r.rule || "Match")),
        render: (r) => {
          const name = r.rule || "Match";
          const isMatch = /^match$/i.test(name);
          const text = r.rule_payload ? `${name}/${r.rule_payload}` : name;
          return {
            html: `<button type="button" class="sig-tag is-wrap ${isMatch ? "is-muted" : "is-rule"}" data-rule="${esc(name)}" title="按 ${esc(name)} 筛选">${esc(text)}</button>`,
          };
        },
      },
      { title: "下行", align: "right", width: "74px", render: (r) => ({ html: `<span class="num-down">${fmtBytes(r.down)}</span>` }) },
      { title: "上行", align: "right", width: "74px", render: (r) => ({ html: `<span class="num-up">${fmtBytes(r.up)}</span>` }) },
      { title: "次数", align: "right", width: "54px", render: (r) => Number(r.hits || 0).toLocaleString("en-US") },
      { title: "最后活动", align: "right", width: "68px", render: (r) => ({ html: `<span class="cell-mono dim">${r.last_seen ? fmtTime(r.last_seen) : "—"}</span>` }) },
      {
        title: "排查",
        width: "64px",
        render: (r) => ({
          html: `<button type="button" class="inspect-trigger" data-inspect-proc="${esc(r.proc)}" data-inspect-host="${esc(r.host)}" data-inspect-day="${esc(r.day)}" title="排查 ${esc(r.proc)} → ${esc(r.host)}">排查 ↗</button>`,
        }),
      },
    ],
    rows,
  });
}
