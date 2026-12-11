import React from "react";
import { Button, DataTable, Empty, ErrorBox, PanelSkeleton } from "../components/ui.jsx";
import { fmtBytes, fmtTime, isDirect, splitNodeLabel } from "../format.js";
import { exportRecords } from "../exporters.js";

export default function RecordsPage({ active, store, onInspect }) {
  const rows = store.records || [];
  const status = store.recordsStatus || {};

  return (
    <div className={"rui-card panel" + (active ? "" : " is-hidden")} id="panel-records">
      <div className="rui-card__header panel-head">
        <div>
          <h2 className="rui-card__title">原始台账</h2>
          <p className="panel-desc">按 日 / 进程 / 域名 / 出口 聚合的完整记录。顶部筛选对本页同样生效。</p>
        </div>
        <div className="panel-head-tools">
          <span id="export-records">
            <Button label="导出 CSV" variant="ghost" size="sm" icon="download" onClick={() => exportRecords(store)} />
          </span>
        </div>
      </div>
      <div className="rui-card__body panel-body">
        <div className="table-wrap" id="table-records">
          {status.error ? (
            <ErrorBox message={status.error} onRetry={() => store.fetchRecords({ priority: true })} />
          ) : status.loading && !rows.length ? (
            <PanelSkeleton lines={6} />
          ) : !rows.length ? (
            <Empty description="没有匹配的记录，试试换个日期，或者清空搜索与筛选条件。" icon="search" />
          ) : (
            <DataTable
              compact
              columns={[
                { title: "日期", width: "98px", sortValue: (r) => r.day || "", render: (r) => <span className="cell-mono dim">{r.day}</span> },
                { title: "进程", width: "126px", titleOf: (r) => r.proc, render: (r) => <span className="cell-name">{r.proc}</span> },
                { title: "域名", width: "168px", titleOf: (r) => r.host, render: (r) => <span className="cell-name" title={r.host}>{r.host}</span> },
                {
                  title: "出口",
                  width: "144px",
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
                {
                  title: "规则",
                  width: "214px",
                  titleOf: (r) => (r.rule_payload ? `${r.rule}/${r.rule_payload}` : (r.rule || "Match")),
                  render: (r) => {
                    const name = r.rule || "Match";
                    const isMatch = /^match$/i.test(name);
                    const text = r.rule_payload ? `${name}/${r.rule_payload}` : name;
                    return (
                      <button
                        type="button"
                        className={"sig-tag is-wrap " + (isMatch ? "is-muted" : "is-rule")}
                        title={`按 ${name} 筛选`}
                        onClick={() => store.toggleRule(name)}
                      >
                        {text}
                      </button>
                    );
                  },
                },
                { title: "下行", align: "right", width: "74px", sortValue: (r) => r.down || 0, render: (r) => <span className="num-down">{fmtBytes(r.down)}</span> },
                { title: "上行", align: "right", width: "74px", sortValue: (r) => r.up || 0, render: (r) => <span className="num-up">{fmtBytes(r.up)}</span> },
                { title: "次数", align: "right", width: "54px", sortValue: (r) => r.hits || 0, render: (r) => Number(r.hits || 0).toLocaleString("en-US") },
                { title: "最后活动", align: "right", width: "68px", sortValue: (r) => r.last_seen || 0, render: (r) => <span className="cell-mono dim">{r.last_seen ? fmtTime(r.last_seen) : "—"}</span> },
                {
                  title: "排查",
                  width: "64px",
                  render: (r) => (
                    <button
                      type="button"
                      className="inspect-trigger"
                      title={`排查 ${r.proc} → ${r.host}`}
                      onClick={() => onInspect(r.proc, r.host, r.day)}
                    >
                      排查 ↗
                    </button>
                  ),
                },
              ]}
              rows={rows.map((r, i) => ({ ...r, __key: i }))}
            />
          )}
        </div>
      </div>
    </div>
  );
}
