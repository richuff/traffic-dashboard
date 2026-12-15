import React, { useEffect, useMemo, useRef, useState } from "react";
import { LUCIDE_ICONS, resolveIconName } from "../vendor/richuff-ui/icons/lucideRegistry.js";
import { createPopconfirm, createSelect } from "../vendor/richuff-ui/vanilla/index.js";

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

/** 取某列表格的排序值：优先 col.sortValue，其次 titleOf，都没有则不参与排序。 */
function cellSortValue(col, row, idx) {
  if (typeof col.sortValue === "function") return col.sortValue(row, idx);
  if (typeof col.titleOf === "function") return col.titleOf(row, idx);
  if (Array.isArray(col.sortBy)) {
    return col.sortBy.map((k) => row?.[k]).find((v) => v != null && v !== "");
  }
  if (typeof col.sortBy === "string") return row?.[col.sortBy];
  return undefined;
}

/** 值比较：数字按大小，其他按中文本地化，空值恒排最后。 */
function compareValues(a, b) {
  const aEmpty = a == null || a === "" || Number.isNaN(a);
  const bEmpty = b == null || b === "" || Number.isNaN(b);
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;
  const na = typeof a === "number" ? a : Number(a);
  const nb = typeof b === "number" ? b : Number(b);
  if (!Number.isNaN(na) && !Number.isNaN(nb) && String(a).trim() !== "" && String(b).trim() !== "") {
    return na - nb;
  }
  return String(a).localeCompare(String(b), "zh-Hans-CN", { numeric: true, sensitivity: "base" });
}

/** 全站唯一表格：保留 richuff-ui .rui-table 样式，纯 React 渲染。
 *  表头可点击排序：一次升序、再点降序、第三次恢复默认顺序。
 *  某列是否可排序：列定义里给了 sortValue / sortBy / titleOf 任一即可，或显式 sortable:true。 */
export function DataTable({
  columns, rows, compact = false, limitNote = "", rowClick, empty = null,
  selectable = false, selected, onSelect, sortState, onSortChange, defaultSort = null,
}) {
  const [innerSort, setInnerSort] = useState(() => (defaultSort ? { key: defaultSort.key, dir: defaultSort.dir || "asc" } : { key: -1, dir: "" }));
  const sort = sortState !== undefined ? (sortState || { key: -1, dir: "" }) : innerSort;
  const setSort = (next) => { if (onSortChange) onSortChange(next); if (sortState === undefined) setInnerSort(next); };

  const sortableOf = (col) => (col.sortable === false
    ? false
    : col.sortable === true || typeof col.sortValue === "function" || typeof col.sortBy === "string" || Array.isArray(col.sortBy) || typeof col.titleOf === "function");

  const sortedRows = useMemo(() => {
    if (!rows || !rows.length) return rows || [];
    const col = sort && sort.key >= 0 ? columns[sort.key] : null;
    if (!col || !sort.dir || !sortableOf(col)) return rows;
    const sign = sort.dir === "desc" ? -1 : 1;
    return rows
      .map((row, idx) => ({ row, idx, v: cellSortValue(col, row, idx) }))
      .sort((x, y) => {
        const c = compareValues(x.v, y.v);
        return c === 0 ? x.idx - y.idx : c * sign;
      })
      .map((x) => x.row);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, columns, sort.key, sort.dir]);

  if (!rows || !rows.length) return empty;
  const hasSel = Boolean(selectable && onSelect);

  const cycleSort = (i) => {
    const col = columns[i];
    if (!sortableOf(col)) return;
    if (!sort || sort.key !== i) { setSort({ key: i, dir: "asc" }); return; }
    if (sort.dir === "asc") { setSort({ key: i, dir: "desc" }); return; }
    setSort({ key: -1, dir: "" });
  };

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
              {columns.map((col, i) => {
                const can = sortableOf(col);
                const active = Boolean(sort && sort.key === i && sort.dir);
                const dir = active ? sort.dir : "";
                return (
                  <th
                    key={i}
                    className={[
                      col.align === "right" ? "is-num" : "",
                      col.align === "center" ? "is-center" : "",
                      can ? "is-sortable" : "",
                      active ? "is-sorted" : "",
                    ].filter(Boolean).join(" ") || undefined}
                    style={col.width ? { width: col.width } : undefined}
                    aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined}
                  >
                    {can ? (
                      <button
                        type="button"
                        className="th-btn"
                        onClick={() => cycleSort(i)}
                        title={dir === "" ? "点击按此列升序" : dir === "asc" ? "点击改为降序" : "点击恢复默认顺序"}
                      >
                        <span className="th-label">{col.title}</span>
                        <i className={"th-sort" + (dir ? " is-" + dir : "")} aria-hidden="true">
                          <svg viewBox="0 0 10 14" width="7" height="10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                            <path className="th-sort__up" d="M2 5.5 5 2.5l3 3" />
                            <path className="th-sort__down" d="M2 8.5 5 11.5l3-3" />
                          </svg>
                        </i>
                      </button>
                    ) : (
                      <span className="th-label">{col.title}</span>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sortedRows.map((row, idx) => {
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
                      className={[col.align === "right" ? "is-num" : "", col.align === "center" ? "is-center" : ""].filter(Boolean).join(" ") || undefined}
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

/** richuff-ui 原生 Popconfirm 的 React 包装：在触发按钮附近弹出气泡确认框。 */
export function Popconfirm({ title, label = "删除", confirmText = "确定", cancelText = "取消", className = "", onConfirm, onCancel }) {
  const hostRef = useRef(null);
  const cbRef = useRef({ onConfirm, onCancel });
  cbRef.current = { onConfirm, onCancel };

  useEffect(() => {
    const btn = document.createElement("button");
    btn.type = "button";
    if (className) btn.className = className;
    btn.textContent = label;
    const inst = createPopconfirm({
      trigger: btn,
      title,
      confirmText,
      cancelText,
      onConfirm: () => cbRef.current.onConfirm?.(),
      onCancel: () => cbRef.current.onCancel?.(),
    });
    hostRef.current.appendChild(inst.el);
    return () => inst.destroy();
  }, [title, label, confirmText, cancelText, className]);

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

function useAnimatedPresence(open, exitMs = 180) {
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    if (open) {
      setMounted(true);
      setClosing(false);
      return;
    }
    if (!mounted) return;
    setClosing(true);
    const t = setTimeout(() => {
      setMounted(false);
      setClosing(false);
    }, exitMs);
    return () => clearTimeout(t);
  }, [open, mounted, exitMs]);

  return { mounted, closing };
}

export function Modal({ open, title, onClose, children, width = "520px", className = "" }) {
  const { mounted, closing } = useAnimatedPresence(open, 175);
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      if (document.querySelector(".rui-select.is-open")) return;
      onClose?.();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!mounted) return null;
  return (
    <div
      className={"rui-modal-backdrop" + (closing ? " is-closing" : "")}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}
    >
      <div
        className={"rui-modal" + (className ? " " + className : "") + (closing ? " is-closing" : "")}
        role="dialog"
        aria-modal="true"
        style={{ maxWidth: width }}
      >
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
  const { mounted, closing } = useAnimatedPresence(open, 190);
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      if (document.querySelector(".rui-select.is-open")) return;
      onClose?.();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!mounted) return null;
  return (
    <div
      className={"rui-drawer-backdrop rui-drawer-backdrop--right" + (closing ? " is-closing" : "")}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}
    >
      <div className={"rui-drawer" + (closing ? " is-closing" : "")} role="dialog" aria-modal="true">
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
