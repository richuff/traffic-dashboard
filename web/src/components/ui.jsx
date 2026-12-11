import React, { useEffect, useRef } from "react";
import { LUCIDE_ICONS, resolveIconName } from "../vendor/richuff-ui/icons/lucideRegistry.js";
import { createSelect } from "../vendor/richuff-ui/vanilla/index.js";

const SVG_NS = "http://www.w3.org/2000/svg";

export function Icon({ name, size = 14, className = "", title = "", strokeWidth = 1.75, spin = false }) {
  const nodes = LUCIDE_ICONS[resolveIconName(name)] || [];
  return (
    <svg
      xmlns={SVG_NS}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={"rui-icon" + (spin ? " rui-spin" : "") + (className ? " " + className : "")}
      aria-hidden={title ? undefined : "true"}
    >
      {title ? <title>{title}</title> : null}
      {nodes.map(([tag, attrs], i) => React.createElement(tag, { key: i, ...attrs }))}
    </svg>
  );
}

export function Button({
  label, variant = "primary", size = "md", icon = "", loading = false,
  disabled = false, tooltip = "", className = "", type = "button", children, ...rest
}) {
  return (
    <button
      type={type}
      className={`rui-btn rui-btn--${variant} rui-btn--${size}${className ? " " + className : ""}`}
      disabled={Boolean(disabled || loading)}
      data-tooltip={tooltip || undefined}
      {...rest}
    >
      {loading
        ? <Icon name="loader-circle" spin size={14} />
        : icon ? <Icon name={icon} size={14} /> : null}
      {label ? <span>{label}</span> : null}
      {children}
    </button>
  );
}

export function Badge({ label, variant = "neutral", dotStatus = "", className = "", title, hidden }) {
  return (
    <span className={`rui-badge rui-badge--${variant}${className ? " " + className : ""}`} title={title} hidden={hidden}>
      {dotStatus ? <span className={`rui-status-dot rui-status-dot--${dotStatus}`} /> : null}
      <span>{label}</span>
    </span>
  );
}

export function Tag({ label, variant = "neutral", className = "", title, onClick }) {
  const cls = `rui-tag rui-tag--${variant}${className ? " " + className : ""}${onClick ? " is-clickable" : ""}`;
  if (onClick) {
    return (
      <button type="button" className={cls} title={title} onClick={onClick}>
        <span>{label}</span>
      </button>
    );
  }
  return (
    <span className={cls} title={title}>
      <span>{label}</span>
    </span>
  );
}

export function Progress({ percent = 0, status = "default", showText = false, className = "" }) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div className={`rui-progress${status !== "default" ? " rui-progress--" + status : ""}${className ? " " + className : ""}`}>
      <div className="rui-progress__track">
        <div className="rui-progress__bar" style={{ width: clamped + "%" }} />
      </div>
      {showText ? <span className="rui-progress__label">{clamped}%</span> : null}
    </div>
  );
}

export function Empty({ description = "暂无数据", icon = "inbox", className = "" }) {
  return (
    <div className={"rui-empty" + (className ? " " + className : "")}>
      <Icon name={icon} size={28} className="rui-empty__icon" />
      <p className="rui-empty__desc">{description}</p>
    </div>
  );
}

export function Skeleton({ width = "100%", height = "16px", rounded = "8px", className = "" }) {
  return <div className={"rui-skeleton" + (className ? " " + className : "")} style={{ width, height, borderRadius: rounded }} />;
}

export function PanelSkeleton({ lines = 4 }) {
  const widths = ["38%", "100%", "92%", "85%", "76%", "96%"];
  return (
    <div className="panel-skeleton">
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} width={widths[i % widths.length]} height={i === 0 ? "18px" : "14px"} rounded="6px" />
      ))}
    </div>
  );
}

export function ErrorBox({ message, onRetry }) {
  return (
    <div className="panel-error">
      <Icon name="circle-alert" size={22} style={{ color: "var(--rui-danger)" }} />
      <div className="panel-error__msg">{message || "加载失败"}</div>
      {onRetry ? <Button label="重试" variant="secondary" size="sm" icon="refresh-cw" onClick={onRetry} /> : null}
    </div>
  );
}

/** 全站唯一表格：保留 richuff-ui .rui-table 样式，纯 React 渲染。 */
export function DataTable({ columns, rows, compact = false, limitNote = "", rowClick, empty = null, selectable = false, selected, onSelect }) {
  if (!rows || !rows.length) return empty;
  const hasSel = Boolean(selectable && onSelect);
  return (
    <>
      <div className="table-scroll">
        <table className={"rui-table" + (compact ? " is-compact" : "")}>
          <thead>
            <tr>
              {hasSel ? <th style={{ width: "32px" }}><input type="checkbox" aria-label="全选" checked={rows.length > 0 && rows.every((r) => selected?.has(r.id))} onChange={(e) => {
                const next = new Set(selected || []);
                for (const r of rows) { if (e.target.checked) next.add(r.id); else next.delete(r.id); }
                onSelect(next);
              }} /></th> : null}
              {columns.map((col, i) => (
                <th
                  key={i}
                  className={col.align === "right" ? "is-num" : undefined}
                  style={col.width ? { width: col.width } : undefined}
                >
                  {col.title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, idx) => {
              const click = rowClick ? rowClick(row, idx) : null;
              const onKey = click ? (e) => {
                if (e.key === "Enter" || e.key === " ") { e.preventDefault(); click.onClick(e); }
              } : undefined;
              return (
                <tr
                  key={row.__key ?? idx}
                  className={click ? "is-clickable" : undefined}
                  tabIndex={click ? 0 : undefined}
                  title={click ? click.title : undefined}
                  onClick={click ? click.onClick : undefined}
                  onKeyDown={onKey}
                >
                  {hasSel ? <td onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label="选择此行" checked={selected?.has(row.id)} onChange={() => {
                    const next = new Set(selected || []);
                    if (next.has(row.id)) next.delete(row.id); else next.add(row.id);
                    onSelect(next);
                  }} /></td> : null}
                  {columns.map((col, ci) => (
                    <td
                      key={ci}
                      className={col.align === "right" ? "is-num" : undefined}
                      title={col.titleOf ? String(col.titleOf(row, idx) || "") || undefined : undefined}
                    >
                      {col.render(row, idx)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {limitNote ? <div className="table-limit-note">{limitNote}</div> : null}
    </>
  );
}

/** 分段按钮组（替代原 .seg / .seg-btn 的初始化逻辑） */
export function Seg({ options, value, onChange, id, ariaLabel }) {
  return (
    <div className="seg" id={id} aria-label={ariaLabel}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          className={"seg-btn" + (String(opt.value) === String(value) ? " is-active" : "")}
          data-s={opt.value}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

/** richuff-ui 原生 Select 的 React 包装：保留完整交互与视觉。 */
export function Select({ options, value = "", placeholder = "请选择...", className = "", fullWidth = false, onChange, searchable = "auto" }) {
  const hostRef = useRef(null);
  const instRef = useRef(null);
  const changeRef = useRef(onChange);
  changeRef.current = onChange;

  useEffect(() => {
    const inst = createSelect({
      options,
      value,
      placeholder,
      className,
      fullWidth,
      searchable,
      onChange: (v, item) => changeRef.current?.(v, item),
    });
    hostRef.current.appendChild(inst.el);
    instRef.current = inst;
    return () => { inst.destroy(); instRef.current = null; };
    // 仅在挂载时创建实例，后续通过 setOptions/setValue 同步
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    instRef.current?.setOptions(options);
  }, [options]);

  useEffect(() => {
    instRef.current?.setValue(value);
  }, [value]);

  return <span ref={hostRef} style={{ display: "contents" }} />;
}

export function Timeline({ items }) {
  return (
    <div className="rui-timeline">
      {items.map((item, i) => (
        <div key={i} className={"rui-timeline__item" + (item.alert ? " is-alert" : "")}>
          <div className="rui-timeline__rail">
            <span className={`rui-status-dot rui-status-dot--${item.status ?? "live"}`} />
            <span className="rui-timeline__line" />
          </div>
          <div className="rui-timeline__content">
            <div className="rui-timeline__title">{item.title}</div>
            {item.description ? <div className="rui-timeline__desc">{item.description}</div> : null}
            <div className="rui-timeline__time">{item.timestamp}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function Modal({ open, title, onClose, children, width = "520px" }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === "Escape") onClose?.(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="rui-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div className="rui-modal" role="dialog" aria-modal="true" style={{ maxWidth: width }}>
        <div className="rui-modal__header">
          <h3 className="rui-modal__title">{title}</h3>
          <button type="button" className="rui-btn rui-btn--ghost rui-btn--sm" style={{ padding: "5px" }} onClick={onClose}><Icon name="x" size={15} /></button>
        </div>
        <div className="rui-modal__body">{children}</div>
      </div>
    </div>
  );
}

export function Drawer({ open, title, onClose, children, footer, className = "" }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === "Escape") onClose?.(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="rui-drawer-backdrop rui-drawer-backdrop--right"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}
    >
      <div className="rui-drawer" role="dialog" aria-modal="true">
        <div className="rui-drawer__header">
          <h3 className="rui-drawer__title">{title}</h3>
          <button type="button" className="rui-btn rui-btn--ghost rui-btn--sm" style={{ padding: "5px" }} onClick={onClose}>
            <Icon name="x" size={15} />
          </button>
        </div>
        <div className={"rui-drawer__body" + (className ? " " + className : "")}>{children}</div>
        {footer ? <div className="rui-drawer__footer">{footer}</div> : null}
      </div>
    </div>
  );
}
