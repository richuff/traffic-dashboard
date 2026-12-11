import React from "react";
import { Button, DataTable, Empty } from "../components/ui.jsx";
import { fmtBytes, isDirect, splitNodeLabel } from "../format.js";
import { exportRoutes } from "../exporters.js";

export default function RoutesPage({ active, data, store }) {
  const rows = (data && data.routes) || [];
  const filtered = Boolean(store.q || store.exit || store.rule);

  return (
    <div className={"rui-card panel" + (active ? "" : " is-hidden")} id="panel-routes">
      <div className="rui-card__header panel-head">
        <div>
          <h2 className="rui-card__title">按分流规则</h2>
          <p className="panel-desc">哪条规则命中、落到了哪个出口。点规则标签可只看该类。</p>
        </div>
        <div className="panel-head-tools">
          <span id="export-routes">
            <Button label="导出 CSV" variant="ghost" size="sm" icon="download" onClick={() => exportRoutes(store)} />
          </span>
        </div>
      </div>
      <div className="rui-card__body panel-body">
        <div className="table-wrap" id="table-routes">
          {!rows.length ? (
            <Empty
              description={filtered ? "当前筛选条件下没有流量。" : "还没有命中任何分流规则。"}
              icon="inbox"
            />
          ) : (
            <DataTable
              columns={[
                {
                  title: "规则",
                  sortValue: (r) => r.rule || "Match",
                  render: (r) => {
                    const name = r.rule || "Match";
                    const isMatch = /^match$/i.test(name);
                    return (
                      <button
                        type="button"
                        className={"sig-tag " + (isMatch ? "is-muted" : "is-rule")}
                        title={`只看 ${name} 规则（再点取消）`}
                        onClick={() => store.toggleRule(name)}
                      >
                        {name}
                      </button>
                    );
                  },
                },
                {
                  title: "匹配内容",
                  titleOf: (r) => r.rule_payload || "",
                  render: (r) => <span className="cell-mono">{r.rule_payload || "—"}</span>,
                },
                {
                  title: "出口",
                  titleOf: (r) => (isDirect(r.proxy) ? "DIRECT（直连）" : r.proxy),
                  render: (r) => {
                    const direct = isDirect(r.proxy);
                    const isReject = r.proxy === "REJECT";
                    const dotCls = isReject ? "is-alert" : (direct ? "is-direct" : "is-proxy");
                    const label = direct ? (isReject ? "REJECT" : "直连") : splitNodeLabel(r.proxy).main;
                    return (
                      <span className="cell-with-dot">
                        <i className={"sig-dot " + dotCls} />
                        <span className={"cell-mono " + (direct ? "dim" : "is-accent")}>{label}</span>
                      </span>
                    );
                  },
                },
                { title: "下行", align: "right", sortValue: (r) => r.down || 0, render: (r) => <span className="num-down">{fmtBytes(r.down)}</span> },
                { title: "上行", align: "right", sortValue: (r) => r.up || 0, render: (r) => <span className="num-up">{fmtBytes(r.up)}</span> },
                { title: "连接", align: "right", sortValue: (r) => r.hits || 0, render: (r) => Number(r.hits || 0).toLocaleString("en-US") },
              ]}
              rows={rows.map((r, i) => ({ ...r, __key: i }))}
            />
          )}
        </div>
      </div>
    </div>
  );
}
