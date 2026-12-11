import React, { useCallback, useEffect, useRef, useState } from "react";
import { Button, DataTable, Empty, ErrorBox, Icon, Modal, PanelSkeleton } from "./ui.jsx";
import { BarChart, DonutChart, LineChart, RankList } from "./charts.jsx";
import { fetchConnsApi, fetchInspectApi } from "../api.js";
import { fmtBytes, fmtDate, fmtTime, isAbortError, isDirect, splitNodeLabel } from "../format.js";

function readableMinute(minute) {
  const d = new Date(Number(minute) * 60000);
  if (Number.isNaN(d.getTime())) return "—";
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60);
  if (m < 60) return m + "m";
  const h = Math.floor(m / 60);
  if (h < 24) return h + "h" + (m % 60 ? (m % 60) + "m" : "");
  return Math.floor(h / 24) + "d" + (h % 24 ? (h % 24) + "h" : "");
}

function targetCell(r) {
  const host = r.host || r.destIP || "(未知)";
  const ep = [r.destIP, r.destPort].filter(Boolean).join(":");
  const sub = ep && ep !== host ? <span className="inspect-conns-ep">{ep}</span> : null;
  return <>{host}{sub}</>;
}

function Sec({ title, extra, collapsible = false, defaultOpen = true, children }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="inspect-sec">
      {collapsible ? (
        <button
          type="button"
          className={"inspect-sec__toggle stats-block-title" + (open ? " is-open" : "")}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="inspect-sec__title-left">
            <Icon name="chevron-down" size={14} className="inspect-sec__caret" />
            <span>{title}</span>
          </span>
          <span className="inspect-sec__title-right">
            {extra ? <span className="inspect-sec__extra">{extra}</span> : null}
            <span className="inspect-sec__state">{open ? "收起" : "展开"}</span>
          </span>
        </button>
      ) : (
        <h4 className="stats-block-title">
          {title}
          {extra ? <span className="inspect-sec__extra">{extra}</span> : null}
        </h4>
      )}
      {!collapsible || open ? (
        <div className="inspect-sec__body">{children}</div>
      ) : null}
    </section>
  );
}

const liveColumns = [
  { title: "目标", render: targetCell, titleOf: (r) => [r.host, r.destIP, r.destPort].filter(Boolean).join(" ") },
  { title: "协议", render: (r) => [r.network, r.type].filter(Boolean).join("/") || "—" },
  {
    title: "出口",
    render: (r) => (isDirect(r.proxy) ? "直连" : splitNodeLabel(r.proxy).main),
    titleOf: (r) => (r.chains && r.chains.length ? r.chains.join(" ⇐ ") : r.proxy),
  },
  {
    title: "命中规则",
    render: (r) => r.rule + (r.rulePayload ? ` (${r.rulePayload})` : ""),
    titleOf: (r) => r.rule + (r.rulePayload ? ` ${r.rulePayload}` : ""),
  },
  { title: "上行", align: "right", sortValue: (r) => r.up || 0, render: (r) => fmtBytes(r.up) },
  { title: "下行", align: "right", sortValue: (r) => r.down || 0, render: (r) => fmtBytes(r.down) },
  { title: "持续", align: "right", sortValue: (r) => Date.now() - (Date.parse(r.start) || Date.now()), render: (r) => fmtDuration(Date.now() - (Date.parse(r.start) || Date.now())) },
];

const historyColumns = [
  { title: "开始", width: "112px", render: (r) => <span className="cell-mono dim">{r.start ? fmtDate(r.start) + " " + fmtTime(r.start) : "—"}</span> },
  { title: "目标", render: targetCell, titleOf: (r) => [r.host, r.destIP, r.destPort].filter(Boolean).join(" ") },
  { title: "协议", width: "92px", render: (r) => [r.network, r.type].filter(Boolean).join("/") || "—" },
  {
    title: "出口",
    width: "120px",
    render: (r) => (isDirect(r.proxy) ? "直连" : splitNodeLabel(r.proxy).main),
    titleOf: (r) => (r.chains && r.chains.length ? r.chains.join(" ⇐ ") : r.proxy),
  },
  {
    title: "命中规则",
    width: "140px",
    render: (r) => r.rule + (r.rulePayload ? ` (${r.rulePayload})` : ""),
    titleOf: (r) => r.rule + (r.rulePayload ? ` ${r.rulePayload}` : ""),
  },
  { title: "上行", align: "right", width: "70px", sortValue: (r) => r.up || 0, render: (r) => fmtBytes(r.up) },
  { title: "下行", align: "right", width: "70px", sortValue: (r) => r.down || 0, render: (r) => fmtBytes(r.down) },
  { title: "持续", align: "right", width: "64px", sortValue: (r) => (r.lastSeen || 0) - (r.start || 0), render: (r) => fmtDuration((r.lastSeen || 0) - (r.start || 0)) },
];

export default function InspectDrawer({ target, onClose }) {
  const [currentDay, setCurrentDay] = useState("");
  const [data, setData] = useState(null);
  const [status, setStatus] = useState({ loading: false, error: "" });
  const [conns, setConns] = useState({ live: [], history: [] });
  const seqRef = useRef(0);
  const open = Boolean(target);

  useEffect(() => {
    if (target) { setCurrentDay(""); setData(null); setStatus({ loading: true, error: "" }); }
  }, [target]);

  const load = useCallback(async (proc, host, day) => {
    const seq = ++seqRef.current;
    setStatus({ loading: true, error: "" });
    try {
      const res = await fetchInspectApi({ proc, host, day });
      if (seq !== seqRef.current) return;
      if (res.skipped || res.aborted) return;
      if (res.data && res.data.error) {
        setStatus({ loading: false, error: res.data.error });
        return;
      }
      setData(res.data || {});
      setStatus({ loading: false, error: "" });
    } catch (e) {
      if (seq !== seqRef.current || isAbortError(e)) return;
      setStatus({ loading: false, error: "加载排查详情失败：" + e.message });
    }
  }, []);

  useEffect(() => {
    if (!target) return;
    load(target.proc, target.host, currentDay);
  }, [target, currentDay, load]);

  /* 连接明细轮询：3 秒 */
  useEffect(() => {
    if (!target) return;
    let stop = false;
    setConns({ live: [], history: [] });
    const tick = async () => {
      try {
        const res = await fetchConnsApi({ proc: target.proc, host: target.host, day: currentDay });
        if (stop || res.skipped || res.aborted) return;
        setConns({ live: (res.data && res.data.live) || [], history: (res.data && res.data.history) || [] });
      } catch { /* 明细刷新失败不打断排查 */ }
    };
    tick();
    const timer = setInterval(tick, 3000);
    return () => { stop = true; clearInterval(timer); };
  }, [target, currentDay]);

  const o = (data && data.overview) || {};
  const total = (o.up || 0) + (o.down || 0);
  const avg = o.hits ? Math.round(total / o.hits) : 0;
  const livePaths = [...new Set((conns.live || []).map((r) => r.procPath).filter(Boolean))];

  return (
    <Modal
      open={open}
      title={target ? `${target.proc} → ${target.host}` : ""}
      width="1120px"
      className="inspect-modal"
      onClose={onClose}
    >
      {!target ? null : (
        <div className="inspect-body">
          <div className="inspect-scope">
            <span className="dim">范围</span>
            {target.day ? (
              <Button
                label={target.day}
                variant={currentDay === target.day ? "secondary" : "ghost"}
                size="sm"
                onClick={() => setCurrentDay(target.day)}
              />
            ) : null}
            <Button
              label="全部日期"
              variant={currentDay === "" ? "secondary" : "ghost"}
              size="sm"
              onClick={() => setCurrentDay("")}
            />
          </div>

          <div className="inspect-content">
            {status.error ? (
              <ErrorBox message={status.error} onRetry={() => load(target.proc, target.host, currentDay)} />
            ) : status.loading || !data ? (
              <PanelSkeleton lines={8} />
            ) : (
              <>
                <div className="inspect-kpis">
                  {[
                    ["合计流量", fmtBytes(total), ""],
                    ["下行", fmtBytes(o.down), "num-down"],
                    ["上行", fmtBytes(o.up), "num-up"],
                    ["发起次数", Number(o.hits || 0).toLocaleString("en-US"), ""],
                    ["跨天数", Number(o.days || 0) + " 天", ""],
                    ["活跃跨度", o.first_seen ? fmtDate(o.first_seen) + " → " + fmtDate(o.last_seen) : "—", "is-wide"],
                  ].map(([k, v, c], i) => (
                    <div className="inspect-kpi" key={i}><span>{k}</span><b className={c}>{v}</b></div>
                  ))}
                </div>

                <div className="inspect-hint">
                  <b>怎么看：</b>总计 {fmtBytes(total)}，平均每轮 {fmtBytes(avg)}；
                  下行 / 上行 {o.down ? ((o.down / Math.max(1, o.up + o.down)) * 100).toFixed(0) : 0}% / {o.up ? ((o.up / Math.max(1, o.up + o.down)) * 100).toFixed(0) : 0}%。
                  下面按出口、规则、网络和天数拆解，并给出最近 48 小时的分钟级曲线。
                </div>

                <Sec title="活跃连接明细" extra={`实时 · ${conns.live.length} 条活跃连接 · 3s 刷新`}>
                  <div className="inspect-conns-meta" title={livePaths.join("\n")}>
                    {livePaths.length ? "进程路径：" + livePaths.slice(0, 2).join("；") : ""}
                  </div>
                  <div className="table-wrap">
                    {!conns.live.length
                      ? <Empty description="该组合当前没有活跃连接。" icon="wifi-off" />
                      : <DataTable compact columns={liveColumns} rows={conns.live.map((r, i) => ({ ...r, __key: i }))} />}
                  </div>
                  <p className="panel-desc">仅对此刻仍存活的连接可见；Clash 只提供连接元数据（目标、端口、命中规则、收发字节），HTTPS 内容端到端加密，看不到报文正文。</p>
                </Sec>

                <Sec title="历史连接明细" extra={`${conns.history.length} 条 · 最近 7 天`} collapsible defaultOpen>
                  <div className="table-wrap inspect-scroll inspect-scroll--table">
                    {!conns.history.length
                      ? <Empty description="最近 7 天没有该组合的连接明细（只记录传输过数据的连接）。" icon="wifi-off" />
                      : <DataTable compact columns={historyColumns} rows={conns.history.map((r, i) => ({ ...r, __key: i }))} />}
                  </div>
                  <p className="panel-desc">连接关闭后仍可回看具体连到了哪里、传了多少；连接元数据来自内核，不含报文正文。</p>
                </Sec>

                <div className="inspect-grid-2">
                  {data.byExit && data.byExit.length ? (
                    <Sec title="出口分布">
                      <DonutChart
                        rows={data.byExit}
                        nameOf={(r) => (isDirect(r.name) ? (r.name === "REJECT" ? "REJECT" : "直连") : splitNodeLabel(r.name).main)}
                        valueOf={(r) => (r.up || 0) + (r.down || 0)}
                      />
                      <div className="inspect-rank">
                        <RankList
                          rows={data.byExit}
                          nameOf={(r) => (isDirect(r.name) ? (r.name === "REJECT" ? "REJECT" : "直连") : splitNodeLabel(r.name).main)}
                          valueOf={(r) => (r.up || 0) + (r.down || 0)}
                          limit={8}
                        />
                      </div>
                    </Sec>
                  ) : null}

                  {(data.byRule && data.byRule.length) || (data.byNetwork && data.byNetwork.length) ? (
                    <div className="inspect-stack">
                      {data.byRule && data.byRule.length ? (
                        <Sec title="命中规则">
                          <div className="inspect-rank">
                            <RankList rows={data.byRule} nameOf={(r) => r.name} valueOf={(r) => (r.up || 0) + (r.down || 0)} limit={8} />
                          </div>
                        </Sec>
                      ) : null}

                      {data.byNetwork && data.byNetwork.length ? (
                        <Sec title="网络类型">
                          <div className="inspect-rank">
                            <RankList rows={data.byNetwork} nameOf={(r) => r.name} valueOf={(r) => (r.up || 0) + (r.down || 0)} limit={8} />
                          </div>
                        </Sec>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <div className="inspect-grid-2">
                  <Sec title="分钟级趋势" extra={(data.minutes || []).length ? "最近 48 小时" : ""}>
                    {(data.minutes || []).length ? (
                      <LineChart rows={(() => {
                        const mins = data.minutes;
                        const step = Math.max(1, Math.ceil(mins.length / 240));
                        const rows = [];
                        for (let i = 0; i < mins.length; i += step) {
                          const m = mins[i];
                          rows.push({ label: readableMinute(m.minute), down: m.down || 0, up: m.up || 0 });
                        }
                        if (rows.length && rows.length < 2) rows.push({ ...rows[0], label: rows[0].label });
                        return rows;
                      })()} height={114} />
                    ) : <Empty description="这条组合最近 48 小时没有分钟级流量记录。" icon="activity" />}
                  </Sec>

                  {data.byDay && data.byDay.length ? (
                    <Sec title="按天分布">
                      <BarChart
                        rows={data.byDay}
                        valueOf={(r) => (r.up || 0) + (r.down || 0)}
                        labelOf={(r) => (r.day || "").slice(5)}
                      />
                      <div className="inspect-rank">
                        <RankList rows={data.byDay} nameOf={(r) => r.day} valueOf={(r) => (r.up || 0) + (r.down || 0)} limit={8} />
                      </div>
                    </Sec>
                  ) : null}
                </div>

                <Sec title="相关流量告警" extra={(data.alerts || []).length ? `${data.alerts.length} 条` : ""} collapsible defaultOpen>
                  {(data.alerts || []).length ? (
                    <div className="inspect-alerts inspect-scroll inspect-scroll--alerts">
                      {data.alerts.map((ev, i) => (
                        <div className="inspect-alert" key={i}>
                          <span className="inspect-alert__time mono">{fmtDate(ev.ts)} {fmtTime(ev.ts)}</span>
                          <span className="inspect-alert__msg">{ev.message}</span>
                        </div>
                      ))}
                    </div>
                  ) : <Empty description="这条组合没有触发过流量异常告警。" icon="shield-check" />}
                </Sec>
              </>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
