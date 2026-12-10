"use strict";

import { $, esc, fmtBytes } from "../utils/format.js";
import { showEmpty } from "../utils/feedback.js";
import { progressCell, renderTable, sortRows } from "../utils/table.js";
import { hasFilter, renderSig, setState, state } from "../state.js";

export function initProcs() {
  document.querySelectorAll("#sort-procs .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#sort-procs .seg-btn").forEach((b) => b.classList.remove("is-active"));
      btn.classList.add("is-active");
      setState({ sortProcs: btn.dataset.s });
      if (state.data) renderProcs(state.data);
    });
  });
}

export function renderProcs(d) {
  if (!d) return;
  const host = $("table-procs");
  const rows = sortRows(d.procs || [], state.sortProcs);

  if (!rows.length) {
    const sig = "empty|" + hasFilter();
    if (renderSig.procs === sig) return;
    renderSig.procs = sig;
    return showEmpty(host, hasFilter() ? "当前筛选条件下没有流量。" : "采集到流量后会自动出现在这里。", "inbox");
  }

  const sig = state.sortProcs + "|" + JSON.stringify(rows.map((r) => [r.proc, r.down, r.up, r.hosts, r.hits]));
  if (renderSig.procs === sig) return;
  renderSig.procs = sig;

  const totalAll = rows.reduce((s, r) => s + (r.up || 0) + (r.down || 0), 0) || 1;
  const max = Math.max(...rows.map((r) => (r.up || 0) + (r.down || 0)), 1);

  renderTable(host, {
    columns: [
      {
        title: "进程",
        titleOf: (r) => r.proc,
        render: (r) => {
          const share = ((r.up || 0) + (r.down || 0)) / totalAll;
          const dotCls = share >= 0.15 ? "is-proxy" : "is-direct";
          return { html: `<span class="cell-with-dot"><i class="sig-dot ${dotCls}"></i><span class="cell-name">${esc(r.proc)}</span></span>` };
        },
      },
      { title: "下行", align: "right", render: (r) => ({ html: `<span class="num-down">${fmtBytes(r.down)}</span>` }) },
      { title: "上行", align: "right", render: (r) => ({ html: `<span class="num-up">${fmtBytes(r.up)}</span>` }) },
      { title: "域名数", align: "right", render: (r) => r.hosts || 0 },
      { title: "连接", align: "right", render: (r) => Number(r.hits || 0).toLocaleString("en-US") },
      { title: "占比", render: (r) => progressCell((r.up || 0) + (r.down || 0), max) },
    ],
    rows: rows.map((r) => ({
      ...r,
      __click: { key: "proc", value: r.proc, title: `点击按 ${r.proc} 筛选` },
    })),
  });
}
