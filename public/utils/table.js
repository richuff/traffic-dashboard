"use strict";

import { createProgress, createTag } from "/vendor/richuff-ui/vanilla/index.js";
import { isDirect } from "./format.js";

export function progressCell(value, max) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return createProgress({ percent: pct, showText: false, className: "bar-mini" }).el;
}

export function sortRows(rows, mode) {
  const key = mode === "down" ? "down" : mode === "up" ? "up" : mode === "hits" ? "hits" : "total";
  return rows.slice().sort((a, b) => {
    if (key === "total") return ((b.up || 0) + (b.down || 0)) - ((a.up || 0) + (a.down || 0));
    return (b[key] || 0) - (a[key] || 0);
  });
}

export function makeProxyTag(proxy, variant = "success") {
  const direct = isDirect(proxy);
  const tag = createTag({
    label: direct ? "直连" : proxy,
    variant: direct ? "neutral" : variant,
  }).el;
  tag.title = direct ? "直连" : String(proxy);
  return tag;
}

/**
 * 全站唯一表格实现（基于 richuff-ui .rui-table）：
 * - 默认纯文本走 textContent（结构化防 XSS），显式 { html } 或 DOM Node 才插入 HTML/节点
 * - 重建时自动保留 .table-scroll 横向滚动位置
 * - 支持列 titleOf、行点击与键盘可达性（tabIndex + Enter/Space）、截断提示条
 */
export function renderTable(host, { columns, rows, compact = false, limitNote = "" }) {
  if (!host) return;
  const prevScroll = host.querySelector(".table-scroll");
  const savedLeft = prevScroll ? prevScroll.scrollLeft : 0;

  const table = document.createElement("table");
  table.className = "rui-table" + (compact ? " is-compact" : "");

  const thead = document.createElement("thead");
  const htr = document.createElement("tr");
  for (const col of columns) {
    const th = document.createElement("th");
    th.textContent = col.title;
    if (col.align === "right") th.className = "is-num";
    if (col.width) th.style.width = col.width;
    htr.appendChild(th);
  }
  thead.appendChild(htr);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    const tr = document.createElement("tr");
    if (row.__click) {
      tr.className = "is-clickable";
      tr.tabIndex = 0;
      tr.dataset[row.__click.key] = row.__click.value;
      tr.title = row.__click.title;
    }
    for (const col of columns) {
      const td = document.createElement("td");
      if (col.align === "right") td.className = "is-num";
      if (col.titleOf) {
        const t = col.titleOf(row, idx);
        if (t) td.title = String(t);
      }
      const content = col.render(row, idx);
      if (content instanceof Node) {
        td.appendChild(content);
      } else if (content && typeof content === "object" && "html" in content) {
        td.innerHTML = content.html;
      } else {
        td.textContent = content == null ? "—" : String(content);
      }
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);

  const wrap = document.createElement("div");
  wrap.className = "table-scroll";
  wrap.appendChild(table);

  host.innerHTML = "";
  host.appendChild(wrap);
  if (limitNote) {
    const note = document.createElement("div");
    note.className = "table-limit-note";
    note.textContent = limitNote;
    host.appendChild(note);
  }
  if (savedLeft) wrap.scrollLeft = savedLeft;
}
