import React from "react";
import { Button, ErrorBox, PanelSkeleton } from "../components/ui.jsx";
import { BarChart, DonutChart, Heatmap, LineChart, RankList, StatsReadout } from "../components/charts.jsx";
import { fmtBytesParts } from "../format.js";
import { exportStats } from "../exporters.js";

export default function StatsPage({ active, store }) {
  const s = store.stats;
  const status = store.statsStatus || {};
  const days = (s && s.days) || [];
  const sum = (s && s.totals) || { up: 0, down: 0, total: 0, days: 0 };
  const dailyAvg = days.length ? sum.total / days.length : 0;
  const peak = days.slice().sort((a, b) => ((b.up || 0) + (b.down || 0)) - ((a.up || 0) + (a.down || 0)))[0];
  const upRatio = sum.total ? (sum.up / sum.total * 100).toFixed(1) : "0.0";
  const isSingleDay = Boolean(s && s.day && s.day !== "all");
  const desc = isSingleDay
    ? `当前已按顶部日期锁定为单日（${s.day}）；点击右侧区间按钮可切回跨天统计。`
    : `基于历史台账的跨天时间趋势、热力图、进程/域名排行与出口分布（当前范围：${s ? s.hourLabel : "—"}）。`;
  const hourTitle = isSingleDay ? `${s.day} 分时段流量` : `${s ? s.hourLabel : ""}汇总分时段流量`;

  const totalP = fmtBytesParts(sum.total);
  const downP = fmtBytesParts(sum.down);
  const upP = fmtBytesParts(sum.up);
  const avgP = fmtBytesParts(dailyAvg);
  const peakP = peak ? fmtBytesParts((peak.up || 0) + (peak.down || 0)) : null;

  return (
    <div className={"rui-card panel" + (active ? "" : " is-hidden")} id="panel-stats">
      <div className="rui-card__header panel-head">
        <div>
          <h2 className="rui-card__title">统计概览</h2>
          <p className="panel-desc" id="stats-desc">{desc}</p>
        </div>
        <div className="panel-head-tools">
          <div className="seg" id="stats-range">
            {[
              { r: 7, label: "近 7 天" },
              { r: 30, label: "近 30 天" },
              { r: 90, label: "近 90 天" },
              { r: 365, label: "近一年" },
              { r: "all", label: "全部" },
            ].map((o) => (
              <button
                key={String(o.r)}
                type="button"
                className={"seg-btn" + (!isSingleDay && String(s && s.range) === String(o.r) ? " is-active" : "")}
                data-r={o.r}
                onClick={() => store.changeStatsRange(o.r)}
              >
                {o.label}
              </button>
            ))}
          </div>
          <span id="export-stats">
            <Button label="导出 CSV" variant="ghost" size="sm" icon="download" onClick={() => exportStats(store)} />
          </span>
        </div>
      </div>
      <div className="rui-card__body panel-body stats-body">
        {status.error ? (
          <ErrorBox message={status.error} onRetry={() => store.fetchStats({ priority: true })} />
        ) : !s ? (
          <PanelSkeleton lines={4} />
        ) : (
          <>
            <div className="ribbon ribbon--compact" id="stats-kpis">
              <StatsReadout label="区间总量" num={totalP.num} unit={totalP.unit} sub={`${days.length} 天有记录`} cls="is-live" />
              <StatsReadout label="下行" num={downP.num} unit={downP.unit} sub={`占比 ${(100 - Number(upRatio)).toFixed(1)}%`} cls="is-down" />
              <StatsReadout label="上行" num={upP.num} unit={upP.unit} sub={`占比 ${upRatio}%`} cls="is-up" />
              <StatsReadout label="日均消耗" num={avgP.num} unit={avgP.unit} sub="按有记录天数" />
              <StatsReadout label="单日峰值" num={peakP ? peakP.num : "—"} unit={peakP ? peakP.unit : ""} sub={peak ? peak.day : "无记录"} cls="is-peak" />
            </div>

            {s.yoy && s.yoy.previous > 0 ? (
              <div className="stats-extra-strip">
                <span>同比去年同期：<b className={s.yoy.pct >= 0 ? "is-up" : "is-down"}>{s.yoy.pct >= 0 ? "+" : ""}{s.yoy.pct.toFixed(1)}%</b></span>
                <span>工作日 {(() => { const p = fmtBytesParts(s.weekdayAgg.weekday); return p.num + " " + p.unit; })()} / 周末 {(() => { const p = fmtBytesParts(s.weekdayAgg.weekend); return p.num + " " + p.unit; })()}</span>
              </div>
            ) : null}

            {s.longRange ? (
              <section className="stats-block">
                <h4 className="stats-block-title">长周期趋势 <small>基于 traffic_daily 日聚合（timeline 仅保留 48 小时）</small></h4>
                <BarChart
                  rows={s.dailyAgg || []}
                  valueOf={(r) => r.total}
                  labelOf={(r) => r.day.slice(5)}
                  theme={store.theme}
                  active={active}
                />
              </section>
            ) : null}

            <section className="stats-block">
              <h4 className="stats-block-title">流量趋势折线 <small>下行 / 上行对比，鼠标悬停圆点看具体数值</small></h4>
              <LineChart
                rows={days.map((r) => ({ label: r.day.slice(5), down: r.down || 0, up: r.up || 0 }))}
                theme={store.theme}
                active={active}
              />
            </section>

            <section className="stats-block">
              <h4 className="stats-block-title">每日流量趋势</h4>
              <BarChart
                rows={days}
                valueOf={(r) => (r.up || 0) + (r.down || 0)}
                labelOf={(r) => r.day.slice(5)}
                theme={store.theme}
                active={active}
              />
            </section>

            <section className="stats-block">
              <h4 className="stats-block-title" id="stats-hours-title">{hourTitle}</h4>
              <div className="stats-chart stats-chart--hours">
                <BarChart
                  rows={(s.hours || []).map((v, h) => ({ h, v }))}
                  valueOf={(r) => r.v}
                  labelOf={(r) => String(r.h).padStart(2, "0")}
                  theme={store.theme}
                  active={active}
                />
              </div>
            </section>

            <section className="stats-block">
              <h4 className="stats-block-title">时段热力图 <small>按日期 × 24 小时展示活跃流量强度</small></h4>
              <div className="stats-heatmap-box" id="stats-heatmap">
                <Heatmap matrix={s.heatmap || []} />
              </div>
            </section>

            <div className="stats-grid">
              <section className="stats-block">
                <h4 className="stats-block-title">进程排行</h4>
                <div id="stats-procs">
                  <RankList rows={s.procs || []} nameOf={(r) => r.proc} valueOf={(r) => (r.up || 0) + (r.down || 0)} />
                </div>
              </section>
              <section className="stats-block">
                <h4 className="stats-block-title">域名排行</h4>
                <div id="stats-hosts">
                  <RankList rows={s.hosts || []} nameOf={(r) => r.host} valueOf={(r) => (r.up || 0) + (r.down || 0)} />
                </div>
              </section>
            </div>

            <div className="stats-grid">
              <section className="stats-block">
                <h4 className="stats-block-title">出口分布</h4>
                <div id="stats-proxies">
                  <DonutChart
                    rows={s.proxies || []}
                    nameOf={(r) => r.name}
                    valueOf={(r) => (r.up || 0) + (r.down || 0)}
                    theme={store.theme}
                    active={active}
                  />
                </div>
              </section>
              <section className="stats-block">
                <h4 className="stats-block-title">规则分布</h4>
                <div id="stats-rules">
                  <RankList rows={s.rules || []} nameOf={(r) => r.name} valueOf={(r) => (r.up || 0) + (r.down || 0)} />
                </div>
              </section>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
