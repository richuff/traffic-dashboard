import React, { useMemo, useState } from "react";
import { Button, DataTable, Empty, Progress } from "../components/ui.jsx";
import { fmtBytes, sortRows } from "../format.js";
import { exportHosts } from "../exporters.js";

const SORTS = [
  { value: "total", label: "按总量" },
  { value: "down", label: "按下行" },
  { value: "up", label: "按上行" },
  { value: "hits", label: "按次数" },
];

export default function HostsPage({ active, data, store }) {
  const rows = useMemo(() => sortRows((data && data.hosts) || [], store.sortHosts), [data, store.sortHosts]);
  const max = Math.max(...rows.map((r) => (r.up || 0) + (r.down || 0)), 1);
  const totalAll = rows.reduce((s, r) => s + (r.up || 0) + (r.down || 0), 0) || 1;
  const filtered = Boolean(store.q || store.exit || store.rule);
  // 表头排序：与顶部分段排序互斥，点表头后以表头为准
  const [headSort, setHeadSort] = useState({ key: -1, dir: "" });

  const goRecords = (host) => {
    store.setFilters({ q: host });
    store.navigate("records", { updateHash: true });
  };

  return (
    <div className={"rui-card panel" + (active ? "" : " is-hidden")} id="panel-hosts">
      <div className="rui-card__header panel-head">
        <div>
          <h2 className="rui-card__title">按域名</h2>
          <p className="panel-desc">访问的目标域名累计消耗。点任意一行可按该域名继续筛选。</p>
        </div>
        <div className="panel-head-tools">
          <div className="seg" id="sort-hosts">
            {SORTS.map((o) => (
              <button
                key={o.value}
                type="button"
                className={"seg-btn" + (store.sortHosts === o.value ? " is-active" : "")}
                data-s={o.value}
                onClick={() => { store.setSortHosts(o.value); setHeadSort({ key: -1, dir: "" }); }}
              >
                {o.label}
              </button>
            ))}
          </div>
          <span id="export-hosts">
            <Button label="导出 CSV" variant="ghost" size="sm" icon="download" onClick={() => exportHosts(store)} />
          </span>
        </div>
      </div>
      <div className="rui-card__body panel-body">
        <div className="table-wrap" id="table-hosts">
          {!rows.length ? (
            <Empty
              description={filtered ? "当前筛选条件下没有流量。" : "还没有采集到域名记录。"}
              icon="inbox"
            />
          ) : (
            <DataTable
              columns={[
                {
                  title: "域名",
                  titleOf: (r) => r.host,
                  render: (r) => {
                    const share = ((r.up || 0) + (r.down || 0)) / totalAll;
                    return (
                      <span className="cell-with-dot">
                        <i className={"sig-dot " + (share >= 0.15 ? "is-proxy" : "is-direct")} />
                        <span className="cell-name">{r.host}</span>
                      </span>
                    );
                  },
                },
                { title: "下行", align: "right", sortValue: (r) => r.down || 0, render: (r) => <span className="num-down">{fmtBytes(r.down)}</span> },
                { title: "上行", align: "right", sortValue: (r) => r.up || 0, render: (r) => <span className="num-up">{fmtBytes(r.up)}</span> },
                { title: "进程数", align: "right", sortValue: (r) => r.procs || 0, render: (r) => r.procs || 0 },
                { title: "连接", align: "right", sortValue: (r) => r.hits || 0, render: (r) => Number(r.hits || 0).toLocaleString("en-US") },
                { title: "占比", sortValue: (r) => (r.up || 0) + (r.down || 0), render: (r) => <Progress percent={Math.min(100, ((r.up || 0) + (r.down || 0)) / max * 100)} className="bar-mini" /> },
              ]}
              rows={rows.map((r, i) => ({ ...r, __key: i }))}
              sortState={headSort}
              onSortChange={setHeadSort}
              rowClick={(r) => ({ title: `点击按 ${r.host} 筛选`, onClick: () => goRecords(r.host) })}
            />
          )}
        </div>
      </div>
    </div>
  );
}
