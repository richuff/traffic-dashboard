"use strict";

import { $, esc, fmtBytes, isDirect, splitNodeLabel } from "../utils/format.js";
import { showEmpty } from "../utils/feedback.js";
import { renderTable } from "../utils/table.js";
import { hasFilter, renderSig } from "../state.js";

export function renderRoutes(d) {
  if (!d) return;
  const host = $("table-routes");
  const rows = d.routes || [];

  if (!rows.length) {
    const sig = "empty|" + hasFilter();
    if (renderSig.routes === sig) return;
    renderSig.routes = sig;
    return showEmpty(host, hasFilter() ? "当前筛选条件下没有流量。" : "还没有命中任何分流规则。", "inbox");
  }

  const sig = JSON.stringify(rows.map((r) => [r.rule, r.rule_payload, r.proxy, r.down, r.up, r.hits]));
  if (renderSig.routes === sig) return;
  renderSig.routes = sig;

  renderTable(host, {
    columns: [
      {
        title: "规则",
        render: (r) => {
          const name = r.rule || "Match";
          const isMatch = /^match$/i.test(name);
          return {
            html: `<button type="button" class="sig-tag ${isMatch ? "is-muted" : "is-rule"}" data-rule="${esc(name)}" title="只看 ${esc(name)} 规则（再点取消）">${esc(name)}</button>`,
          };
        },
      },
      {
        title: "匹配内容",
        titleOf: (r) => r.rule_payload || "",
        render: (r) => ({ html: `<span class="cell-mono">${esc(r.rule_payload || "—")}</span>` }),
      },
      {
        title: "出口",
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
      { title: "下行", align: "right", render: (r) => ({ html: `<span class="num-down">${fmtBytes(r.down)}</span>` }) },
      { title: "上行", align: "right", render: (r) => ({ html: `<span class="num-up">${fmtBytes(r.up)}</span>` }) },
      { title: "连接", align: "right", render: (r) => Number(r.hits || 0).toLocaleString("en-US") },
    ],
    rows,
  });
}
