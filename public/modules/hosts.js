"use strict";

import { $, esc, fmtBytes } from "../utils/format.js";
import { showEmpty } from "../utils/feedback.js";
import { progressCell, renderTable, sortRows } from "../utils/table.js";
import { hasFilter, renderSig, setState, state } from "../state.js";

export function initHosts() {
  document.querySelectorAll("#sort-hosts .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#sort-hosts .seg-btn").forEach((b) => b.classList.remove("is-active"));
      btn.classList.add("is-active");
      setState({ sortHosts: btn.dataset.s });
      if (state.data) renderHosts(state.data);
    });
  });
}

export function renderHosts(d) {
  if (!d) return;
  const host = $("table-hosts");
  const rows = sortRows(d.hosts || [], state.sortHosts);

  if (!rows.length) {
    const sig = "empty|" + hasFilter();
    if (renderSig.hosts === sig) return;
    renderSig.hosts = sig;
    return showEmpty(host, hasFilter() ? "当前筛选条件下没有流量。" : "还没有采集到域名记录。", "inbox");
  }

  const sig = state.sortHosts + "|" + JSON.stringify(rows.map((r) => [r.host, r.down, r.up, r.procs, r.hits]));
  if (renderSig.hosts === sig) return;
  renderSig.hosts = sig;

  const totalAll = rows.reduce((s, r) => s + (r.up || 0) + (r.down || 0), 0) || 1;
  const max = Math.max(...rows.map((r) => (r.up || 0) + (r.down || 0)), 1);

  renderTable(host, {
    columns: [
      {
        title: "域名",
        titleOf: (r) => r.host,
        render: (r) => {
          const share = ((r.up || 0) + (r.down || 0)) / totalAll;
          const dotCls = share >= 0.15 ? "is-proxy" : "is-direct";
          return { html: `<span class="cell-with-dot"><i class="sig-dot ${dotCls}"></i><span class="cell-name">${esc(r.host)}</span></span>` };
        },
      },
      { title: "下行", align: "right", render: (r) => ({ html: `<span class="num-down">${fmtBytes(r.down)}</span>` }) },
      { title: "上行", align: "right", render: (r) => ({ html: `<span class="num-up">${fmtBytes(r.up)}</span>` }) },
      { title: "进程数", align: "right", render: (r) => r.procs || 0 },
      { title: "连接", align: "right", render: (r) => Number(r.hits || 0).toLocaleString("en-US") },
      { title: "占比", render: (r) => progressCell((r.up || 0) + (r.down || 0), max) },
    ],
    rows: rows.map((r) => ({
      ...r,
      __click: { key: "host", value: r.host, title: `点击按 ${r.host} 筛选` },
    })),
  });
}
