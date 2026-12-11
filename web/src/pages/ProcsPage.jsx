import React, { useMemo, useState } from "react";
import { Button, DataTable, Empty, Progress } from "../components/ui.jsx";
import { fmtBytes, sortRows } from "../format.js";
import { exportProcs } from "../exporters.js";

const SORTS = [
  { value: "total", label: "按总量" },
  { value: "down", label: "按下行" },
  { value: "up", label: "按上行" },
  { value: "hits", label: "按次数" },
];

export default function ProcsPage({ active, data, store }) {
  const rows = useMemo(() => sortRows((data && data.procs) || [], store.sortProcs), [data, store.sortProcs]);
  const max = Math.max(...rows.map((r) => (r.up || 0) + (r.down || 0)), 1);
  const totalAll = rows.reduce((s, r) => s + (r.up || 0) + (r.down || 0), 0) || 1;
  const filtered = Boolean(store.q || store.exit || store.rule);
  // 表头排序：不点表头时用上面的「按总量/按下行…」分段排序，点了表头就以表头为准
  const [headSort, setHeadSort] = useState({ key: -1, dir: "" });

  const goRecords = (proc) => {
    store.setFilters({ q: proc });
    store.navigate("records", { updateHash: true });
  };

  return (
    <div className={"rui-card panel" + (active ? "" : " is-hidden")} id="panel-procs">
      <div className="rui-card__header panel-head">
        <div>
          <h2 className="rui-card__title">按进程</h2>
          <p className="panel-desc">每个进程在所选日期的累计消耗。点任意一行可按该进程继续筛选。</p>
        </div>
        <div className="panel-head-tools">
          <div className="seg" id="sort-procs">
            {SORTS.map((o) => (
              <button
                key={o.value}
                type="button"
                className={"seg-btn" + (store.sortProcs === o.value ? " is-active" : "")}
                data-s={o.value}
                onClick={() => { store.setSortProcs(o.value); setHeadSort({ key: -1, dir: "" }); }}
              >
                {o.label}
              </button>
            ))}
          </div>
          <span id="export-procs">
            <Button label="导出 CSV" variant="ghost" size="sm" icon="download" onClick={() => exportProcs(store)} />
          </span>
        </div>
      </div>
      <div className="rui-card__body panel-body">
        <div className="table-wrap" id="table-procs">
          {!rows.length ? (
            <Empty
              description={filtered ? "当前筛选条件下没有流量。" : "采集到流量后会自动出现在这里。"}
              icon="inbox"
            />
          ) : (
            <DataTable
              columns={[
                {
                  title: "进程",
                  titleOf: (r) => r.proc,
                  render: (r) => {
                    const share = ((r.up || 0) + (r.down || 0)) / totalAll;
                    return (
                      <span className="cell-with-dot">
                        <i className={"sig-dot " + (share >= 0.15 ? "is-proxy" : "is-direct")} />
                        <span className="cell-name">{r.proc}</span>
                      </span>
                    );
                  },
                },
                { title: "下行", align: "right", sortValue: (r) => r.down || 0, render: (r) => <span className="num-down">{fmtBytes(r.down)}</span> },
                { title: "上行", align: "right", sortValue: (r) => r.up || 0, render: (r) => <span className="num-up">{fmtBytes(r.up)}</span> },
                { title: "域名数", align: "right", sortValue: (r) => r.hosts || 0, render: (r) => r.hosts || 0 },
                { title: "连接", align: "right", sortValue: (r) => r.hits || 0, render: (r) => Number(r.hits || 0).toLocaleString("en-US") },
                { title: "占比", sortValue: (r) => (r.up || 0) + (r.down || 0), render: (r) => <Progress percent={Math.min(100, ((r.up || 0) + (r.down || 0)) / max * 100)} className="bar-mini" /> },
              ]}
              rows={rows.map((r, i) => ({ ...r, __key: i }))}
              sortState={headSort}
              onSortChange={setHeadSort}
              rowClick={(r) => ({ title: `点击按 ${r.proc} 筛选`, onClick: () => goRecords(r.proc) })}
            />
          )}
        </div>
      </div>
    </div>
  );
}
