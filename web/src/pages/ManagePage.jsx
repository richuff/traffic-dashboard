import React, { useEffect, useState } from "react";
import { Badge, Button, Empty, Icon, PanelSkeleton, Seg, Select } from "../components/ui.jsx";
import {
  dbBackupApi, dbRestoreApi, dbVacuumApi, fetchDbBackupsApi,
  fetchReportsApi, pushReportApi, saveReportsApi,
} from "../api.js";
import { fmtBytes } from "../format.js";
import { toast } from "../vendor/richuff-ui/vanilla/index.js";

const EMPTY_CFG = {
  enabled: false, days: 30, hour: 9, title: "流量报告", targets: [],
};

const DAYS_OPTIONS = [
  { value: "7", label: "近 7 天（周报）" },
  { value: "30", label: "近 30 天（月报）" },
];

const TARGET_TYPE_OPTIONS = [
  { value: "webhook", label: "Webhook" },
  { value: "telegram", label: "Telegram" },
  { value: "bark", label: "Bark" },
  { value: "email", label: "邮件 (SMTP)" },
];

const SMTP_SECURITY_OPTIONS = [
  { value: "ssl", label: "SSL / TLS (465)" },
  { value: "starttls", label: "STARTTLS (587)" },
  { value: "none", label: "无加密 (25)" },
];

const CSV_TABLES = [
  { id: "traffic_daily", label: "每日汇总" },
  { id: "timeline", label: "时间线" },
  { id: "events", label: "事件日志" },
  { id: "conn_log", label: "连接记录" },
  { id: "capture_flow", label: "抓包流量" },
];

function newTarget() {
  return {
    type: "webhook",
    url: "",
    token: "",
    chat: "",
    host: "",
    port: 465,
    security: "ssl",
    user: "",
    pass: "",
    from: "",
    to: "",
  };
}

export default function ManagePage({ active, store }) {
  const hasServerSync = Boolean(store?.data?.hasServerSync);
  const isServer = store?.data?.mode === "server";
  const [cfg, setCfg] = useState(EMPTY_CFG);
  const [cfgLoading, setCfgLoading] = useState(true);
  const [reportBusy, setReportBusy] = useState(false);
  const [reportPreview, setReportPreview] = useState("");
  const [reportHtml, setReportHtml] = useState("");
  const [previewMode, setPreviewMode] = useState("html");
  const [backups, setBackups] = useState([]);
  const [dbBusy, setDbBusy] = useState("");

  useEffect(() => {
    if (!active) return;
    if (!hasServerSync) loadConfig();
    else setCfgLoading(false);
    loadBackups();
  }, [active, hasServerSync]);

  const loadConfig = async () => {
    setCfgLoading(true);
    try {
      const r = await fetchReportsApi();
      if (r.data && r.data.config) setCfg(r.data.config);
    } catch (e) {
      toast.error("加载报告配置失败：" + e.message);
    } finally {
      setCfgLoading(false);
    }
  };

  const loadBackups = async () => {
    try {
      const r = await fetchDbBackupsApi();
      if (r.data) setBackups(r.data.files || []);
    } catch (e) {
      toast.error("加载备份列表失败：" + e.message);
    }
  };

  const saveConfig = async () => {
    setReportBusy(true);
    try {
      const r = await saveReportsApi(cfg);
      if (r.data) setCfg(r.data.config);
      toast.success("报告配置已保存");
    } catch (e) {
      toast.error("保存失败：" + e.message);
    } finally {
      setReportBusy(false);
    }
  };

  const pushNow = async () => {
    setReportBusy(true);
    try {
      const r = await pushReportApi();
      const d = r.data || {};
      setReportPreview(d.text || "");
      setReportHtml(d.html || "");
      setPreviewMode(d.html ? "html" : "text");
      const failed = (d.results || []).filter((x) => !x.ok);
      if (failed.length) toast.error(`推送完成，${failed.length} 个目标失败：${failed[0].error || ""}`);
      else toast.success("报告已推送到所有目标");
    } catch (e) {
      toast.error("推送失败：" + e.message);
    } finally {
      setReportBusy(false);
    }
  };

  const updateTarget = (i, patch) => setCfg((c) => ({
    ...c, targets: c.targets.map((t, j) => (j === i ? { ...t, ...patch } : t)),
  }));

  const runDb = async (kind, file) => {
    setDbBusy(kind + (file || ""));
    try {
      if (kind === "backup") {
        const r = await dbBackupApi();
        toast.success(`备份完成：${r.data.file}`);
      } else if (kind === "vacuum") {
        const r = await dbVacuumApi();
        toast.success(`VACUUM 完成，当前 ${fmtBytes(r.data.size)}`);
      } else if (kind === "restore") {
        if (!window.confirm(`确定从 ${file} 恢复数据库吗？当前数据会被覆盖（恢复前会自动创建备份）。`)) return;
        await dbRestoreApi(file);
        toast.success("数据库已恢复");
        window.location.reload();
      }
      await loadBackups();
    } catch (e) {
      toast.error("操作失败：" + e.message);
    } finally {
      setDbBusy("");
    }
  };

  const hourStr = `${String(Number.isFinite(cfg.hour) ? cfg.hour : 9).padStart(2, "0")}:00`;

  return (
    <div className={"rui-card panel" + (active ? "" : " is-hidden")} id="panel-manage">
      <div className="rui-card__header panel-head">
        <div>
          <h2 className="rui-card__title">运维设置</h2>
          <p className="panel-desc">定时报告推送、数据库快照备份 / 恢复 / 压缩与全量 CSV 导出。</p>
        </div>
        <div className="panel-head-tools manage-head-badges">
          {!hasServerSync ? (
            <Badge
              label={cfg.enabled ? `定时推送已启用 · ${hourStr}` : "定时推送未启用"}
              variant={cfg.enabled ? "success" : "neutral"}
              dotStatus={cfg.enabled ? "online" : "offline"}
            />
          ) : (
            <Badge label="定时报告已托管至服务端" variant="brand" />
          )}
          <Badge label={`${backups.length} 份快照`} variant="brand" />
        </div>
      </div>

      <div className="rui-card__body panel-body manage-body">
        {hasServerSync ? (
          <section className="manage-section">
            <div className="manage-section__head">
              <div className="manage-section__title-wrap">
                <h3 className="manage-section__title">定时报告推送（已迁移至服务端）</h3>
                <p className="manage-section__desc">定时报告推送、订阅余额、iKuuu 每日签到与预算限额已拆至服务端统一托管执行，本机不再保留重复配置界面，请前往服务端控制台或花见「Clash 看板」管理。</p>
              </div>
            </div>
          </section>
        ) : (
        <section className="manage-section">
          <div className="manage-section__head">
            <div className="manage-section__title-wrap">
              <h3 className="manage-section__title">定时报告推送</h3>
              <p className="manage-section__desc">按日/月周期汇总流量总量、Top 进程与域名及出口分布，自动推送到指定通道。</p>
            </div>
            <div className="rui-switch manage-switch-wrap">
              <button
                type="button"
                role="switch"
                aria-checked={cfg.enabled}
                aria-label="启用定时报告"
                className={"rui-switch__track" + (cfg.enabled ? " is-checked" : "")}
                onClick={() => setCfg((c) => ({ ...c, enabled: !c.enabled }))}
              >
                <span className="rui-switch__thumb" />
              </button>
              <span
                className={"manage-switch-text" + (cfg.enabled ? " is-on" : "")}
                onClick={() => setCfg((c) => ({ ...c, enabled: !c.enabled }))}
              >
                {cfg.enabled ? "已启用" : "未启用"}
              </span>
            </div>
          </div>

          {cfgLoading ? <PanelSkeleton lines={4} /> : (
            <div className="manage-form">
              <div className="manage-row">
                <div className="manage-field">
                  <span className="manage-field__label">统计周期</span>
                  <Select
                    options={DAYS_OPTIONS}
                    value={String(cfg.days)}
                    fullWidth
                    searchable={false}
                    className="manage-select"
                    onChange={(v) => setCfg((c) => ({ ...c, days: Number(v) }))}
                  />
                </div>
                <label className="manage-field">
                  <span className="manage-field__label">推送时间（0–23 时）</span>
                  <input
                    type="number"
                    className="rui-input manage-input"
                    min="0"
                    max="23"
                    value={cfg.hour}
                    onChange={(e) => setCfg((c) => ({ ...c, hour: Number(e.target.value) }))}
                  />
                </label>
                <label className="manage-field">
                  <span className="manage-field__label">报告标题</span>
                  <input
                    type="text"
                    className="rui-input manage-input"
                    placeholder="例如：每日流量简报"
                    value={cfg.title}
                    onChange={(e) => setCfg((c) => ({ ...c, title: e.target.value }))}
                  />
                </label>
              </div>

              <div className="rui-card--recessed manage-targets">
                <div className="manage-targets__head">
                  <div className="manage-targets__title">
                    <span>推送目标</span>
                    <Badge label={`${cfg.targets.length} 个`} variant={cfg.targets.length ? "brand" : "neutral"} />
                  </div>
                  <Button
                    label="添加目标"
                    variant="secondary"
                    size="sm"
                    icon="plus"
                    onClick={() => setCfg((c) => ({ ...c, targets: [...c.targets, newTarget()] }))}
                  />
                </div>
                {cfg.targets.length ? (
                  <div className="manage-targets__list">
                    {cfg.targets.map((t, i) => (
                      <div className={"report-target-row" + (t.type === "email" ? " is-email" : "")} key={i}>
                        <div className="report-target-top">
                          <Select
                            options={TARGET_TYPE_OPTIONS}
                            value={t.type}
                            searchable={false}
                            className="manage-target-select"
                            onChange={(v) => updateTarget(i, { type: v })}
                          />
                          {(t.type === "webhook" || t.type === "bark") ? (
                            <input
                              type="text"
                              className="rui-input manage-target-input"
                              placeholder={t.type === "bark" ? "https://api.day.app/<key>/" : "https://hooks.example.com/…"}
                              value={t.url || ""}
                              onChange={(e) => updateTarget(i, { url: e.target.value })}
                            />
                          ) : null}
                          {t.type === "telegram" ? (
                            <>
                              <input
                                type="text"
                                className="rui-input manage-target-input"
                                placeholder="Bot Token"
                                value={t.token || ""}
                                onChange={(e) => updateTarget(i, { token: e.target.value })}
                              />
                              <input
                                type="text"
                                className="rui-input manage-target-input"
                                placeholder="Chat ID"
                                value={t.chat || ""}
                                onChange={(e) => updateTarget(i, { chat: e.target.value })}
                              />
                            </>
                          ) : null}
                          {t.type === "email" ? (
                            <>
                              <input
                                type="text"
                                className="rui-input manage-target-input"
                                placeholder="SMTP 服务器（如 smtp.qq.com）"
                                value={t.host || ""}
                                onChange={(e) => updateTarget(i, { host: e.target.value })}
                              />
                              <input
                                type="number"
                                className="rui-input manage-target-port"
                                min="1"
                                max="65535"
                                placeholder="端口"
                                value={t.port ?? 465}
                                onChange={(e) => updateTarget(i, { port: Number(e.target.value) })}
                              />
                              <Select
                                options={SMTP_SECURITY_OPTIONS}
                                value={t.security || "ssl"}
                                searchable={false}
                                className="manage-smtp-sec"
                                onChange={(v) => {
                                  const nextPort = v === "ssl" ? 465 : v === "starttls" ? 587 : 25;
                                  updateTarget(i, { security: v, port: nextPort });
                                }}
                              />
                            </>
                          ) : null}
                          <button
                            type="button"
                            className="rui-btn rui-btn--ghost rui-btn--sm manage-target-del"
                            title="移除此目标"
                            aria-label="移除此目标"
                            onClick={() => setCfg((c) => ({ ...c, targets: c.targets.filter((_, j) => j !== i) }))}
                          >
                            <Icon name="trash-2" size={14} />
                          </button>
                        </div>
                        {t.type === "email" ? (
                          <div className="report-email-grid">
                            <input
                              type="text"
                              className="rui-input manage-target-input"
                              placeholder="SMTP 账号 / 发件邮箱（如 you@qq.com）"
                              value={t.user || ""}
                              onChange={(e) => updateTarget(i, { user: e.target.value })}
                            />
                            <input
                              type="password"
                              className="rui-input manage-target-input"
                              placeholder="密码或授权码"
                              value={t.pass || ""}
                              onChange={(e) => updateTarget(i, { pass: e.target.value })}
                            />
                            <input
                              type="text"
                              className="rui-input manage-target-input"
                              placeholder="收件邮箱（多个用逗号分隔）"
                              value={t.to || ""}
                              onChange={(e) => updateTarget(i, { to: e.target.value })}
                            />
                            <input
                              type="text"
                              className="rui-input manage-target-input"
                              placeholder="发件人 From（可选，默认同账号）"
                              value={t.from || ""}
                              onChange={(e) => updateTarget(i, { from: e.target.value })}
                            />
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="manage-targets__empty">
                    尚未配置推送目标，点击右上角「添加目标」接入 Webhook、Telegram、Bark 或 SMTP 邮件。
                  </div>
                )}
              </div>

              <div className="manage-actions">
                <Button
                  label={reportBusy ? "处理中…" : "保存配置"}
                  icon="save"
                  loading={reportBusy}
                  disabled={reportBusy}
                  onClick={saveConfig}
                />
                <Button
                  label="立即推送预览"
                  variant="secondary"
                  icon="play"
                  disabled={reportBusy}
                  onClick={pushNow}
                />
              </div>

              {(reportPreview || reportHtml) ? (
                <div className="manage-preview">
                  <div className="manage-subhead">
                    <span>最近一次推送内容</span>
                    <div className="manage-preview__tools">
                      {reportHtml ? (
                        <Seg
                          ariaLabel="预览格式"
                          value={previewMode}
                          onChange={setPreviewMode}
                          options={[
                            { value: "html", label: "邮件视图" },
                            { value: "text", label: "纯文本" },
                          ]}
                        />
                      ) : null}
                      <button
                        type="button"
                        className="rui-btn rui-btn--ghost rui-btn--sm"
                        onClick={() => { setReportPreview(""); setReportHtml(""); }}
                      >
                        收起
                      </button>
                    </div>
                  </div>
                  {previewMode === "html" && reportHtml ? (
                    <iframe
                      title="邮件 HTML 预览"
                      className="manage-preview__frame"
                      sandbox=""
                      srcDoc={reportHtml}
                    />
                  ) : (
                    <pre className="capture-pre manage-preview__pre">{reportPreview}</pre>
                  )}
                </div>
              ) : null}
            </div>
          )}
        </section>
        )}

        <section className="manage-section">
          <div className="manage-section__head">
            <div className="manage-section__title-wrap">
              <h3 className="manage-section__title">数据库维护与导出</h3>
              <p className="manage-section__desc">备份使用 SQLite <code>VACUUM INTO</code> 生成一致快照；恢复前会自动创建安全备份。</p>
            </div>
            <div className="manage-db-toolbar">
              <Button
                label="立即备份"
                variant="primary"
                size="sm"
                icon="hard-drive"
                loading={dbBusy === "backup"}
                disabled={Boolean(dbBusy)}
                onClick={() => runDb("backup")}
              />
              <Button
                label="VACUUM 整理"
                variant="secondary"
                size="sm"
                icon="sparkles"
                loading={dbBusy === "vacuum"}
                disabled={Boolean(dbBusy)}
                onClick={() => runDb("vacuum")}
              />
            </div>
          </div>

          {dbBusy ? (
            <div className="manage-busy-banner">
              <Icon name="loader-circle" size={14} spin />
              <span>正在执行数据库操作：{dbBusy}…</span>
            </div>
          ) : null}

          <div className="manage-subblock">
            <div className="manage-subhead">
              <span>全量 CSV 导出</span>
              <span className="manage-subhead__hint">点击直接下载 UTF-8 表格</span>
            </div>
            <div className="manage-export-grid">
              {CSV_TABLES.filter((t) => !(isServer && t.id === "capture_flow")).map((t) => (
                <a key={t.id} className="manage-export-card" href={`/api/db/csv?table=${t.id}`} download>
                  <span className="manage-export-card__icon">
                    <Icon name="download" size={14} />
                  </span>
                  <span className="manage-export-card__text">
                    <strong>{t.label}</strong>
                    <code>{t.id}.csv</code>
                  </span>
                </a>
              ))}
            </div>
          </div>

          <div className="manage-subblock">
            <div className="manage-subhead">
              <div className="manage-targets__title">
                <span>历史快照</span>
                <Badge label={`${backups.length} 份`} variant={backups.length ? "brand" : "neutral"} />
              </div>
              <Button
                label="刷新"
                variant="ghost"
                size="sm"
                icon="refresh-cw"
                disabled={Boolean(dbBusy)}
                onClick={loadBackups}
              />
            </div>

            {backups.length ? (
              <div className="manage-backups">
                {backups.map((b) => (
                  <div className="manage-backup-row" key={b.file}>
                    <span className="manage-backup-row__icon">
                      <Icon name="archive" size={14} />
                    </span>
                    <div className="manage-backup-row__info">
                      <span className="manage-backup-row__name">{b.file}</span>
                      <span className="manage-backup-row__meta">
                        {fmtBytes(b.size)} · {new Date(b.mtime).toLocaleString()}
                      </span>
                    </div>
                    <Button
                      label="恢复到此备份"
                      variant="ghost"
                      size="sm"
                      icon="rotate-ccw"
                      className="manage-restore-btn"
                      loading={dbBusy === "restore" + b.file}
                      disabled={Boolean(dbBusy)}
                      onClick={() => runDb("restore", b.file)}
                    />
                  </div>
                ))}
              </div>
            ) : (
              <Empty description="暂无数据库快照，点击右上角「立即备份」创建第一份快照。" icon="archive" className="manage-empty" />
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
