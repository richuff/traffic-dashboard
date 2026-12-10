"use strict";

import {
  createBadge, createButton, createIcon, createInput, createSelect,
} from "/vendor/richuff-ui/vanilla/index.js";
import { $, esc, fmtBytes, scopeDayLabel, splitNodeLabel } from "../utils/format.js";
import { bus, hasFilter, invalidateSig, setState, state, THEME_KEY } from "../state.js";

const ui = {};
let searchTimer = null;

const SUN_SVG = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>`;
const MOON_SVG = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>`;

/* 按任务分组的侧栏导航（保持 URL 锚点与快捷键 1-7 不变） */
const NAV_GROUPS = [
  {
    title: "实时观测",
    items: [
      { value: "chain", label: "转发链路", icon: "network", key: "1" },
      { value: "procs", label: "进程", icon: "cpu", key: "2" },
      { value: "hosts", label: "域名", icon: "link", key: "3" },
      { value: "routes", label: "规则", icon: "route", key: "4" },
    ],
  },
  {
    title: "分析",
    items: [
      { value: "stats", label: "统计概览", icon: "pie-chart", key: "5" },
      { value: "records", label: "原始台账", icon: "table", key: "7" },
    ],
  },
  {
    title: "管理",
    items: [
      { value: "clash", label: "Clash 管理", icon: "settings", key: "6", badgeId: "nav-clash-badge" },
      { value: "capture", label: "抓包", icon: "radar", key: "8" },
    ],
  },
];

function updateThemeButtons() {
  const dark = state.theme === "dark";
  if (ui.btnLight) ui.btnLight.setAttribute("aria-pressed", String(!dark));
  if (ui.btnDark) ui.btnDark.setAttribute("aria-pressed", String(dark));
}

export function applyTheme(theme, persist = false) {
  const next = theme === "dark" ? "dark" : "light";
  setState({ theme: next });
  document.documentElement.dataset.theme = next;
  if (persist) {
    try { localStorage.setItem(THEME_KEY, next); } catch { /* ignore */ }
  }
  updateThemeButtons();
  invalidateSig("spark");
  bus.emit("theme:change", next);
}

export function initTheme() {
  let saved = "";
  try { saved = localStorage.getItem(THEME_KEY) || ""; } catch { /* ignore */ }
  const initial = saved === "dark" || saved === "light"
    ? saved
    : (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  applyTheme(initial, false);
}

export function initTopbar() {
  const host = $("topbar-meta");
  host.innerHTML = "";

  ui.status = createBadge({ label: "连接中", variant: "neutral", dotStatus: "muted" });
  ui.version = createBadge({ label: "—", variant: "neutral" });
  ui.poll = createBadge({ label: "—", variant: "neutral" });

  const verWrap = document.createElement("span");
  verWrap.className = "badge-with-icon";
  verWrap.appendChild(createIcon("cpu", { size: 12 }));
  verWrap.appendChild(ui.version.el);

  const themeSwitch = document.createElement("div");
  themeSwitch.className = "theme-switch";
  themeSwitch.id = "theme-toggle";
  themeSwitch.setAttribute("role", "group");
  themeSwitch.setAttribute("aria-label", "切换浅色或深色主题");

  ui.btnLight = document.createElement("button");
  ui.btnLight.type = "button";
  ui.btnLight.id = "btn-theme-light";
  ui.btnLight.className = "theme-switch-btn";
  ui.btnLight.innerHTML = `${SUN_SVG}<span>浅色</span>`;
  ui.btnLight.addEventListener("click", () => applyTheme("light", true));

  ui.btnDark = document.createElement("button");
  ui.btnDark.type = "button";
  ui.btnDark.id = "btn-theme-dark";
  ui.btnDark.className = "theme-switch-btn";
  ui.btnDark.innerHTML = `${MOON_SVG}<span>深色</span>`;
  ui.btnDark.addEventListener("click", () => applyTheme("dark", true));

  themeSwitch.append(ui.btnLight, ui.btnDark);
  updateThemeButtons();

  host.append(ui.status.el, verWrap, ui.poll.el, themeSwitch);
}

export function initTabs() {
  const host = $("tabs-host");
  host.innerHTML = "";
  ui.navButtons = new Map();

  for (const grp of NAV_GROUPS) {
    const sec = document.createElement("div");
    sec.className = "nav-group";

    const title = document.createElement("div");
    title.className = "nav-group-title";
    title.textContent = grp.title;
    sec.appendChild(title);

    for (const item of grp.items) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "nav-item" + (item.value === state.tab ? " is-active" : "");
      btn.dataset.tab = item.value;
      if (item.value === state.tab) btn.setAttribute("aria-current", "page");

      const ic = createIcon(item.icon, { size: 14, className: "nav-icon" });
      const lbl = document.createElement("span");
      lbl.className = "nav-label";
      lbl.textContent = item.label;

      const tail = document.createElement("span");
      tail.className = "nav-tail";
      if (item.badgeId) {
        const badge = document.createElement("span");
        badge.className = "nav-badge";
        badge.id = item.badgeId;
        badge.hidden = true;
        tail.appendChild(badge);
      }
      const kbd = document.createElement("kbd");
      kbd.className = "nav-key";
      kbd.textContent = item.key;
      tail.appendChild(kbd);

      btn.append(ic, lbl, tail);
      btn.addEventListener("click", () => {
        if (state.tab === item.value) return;
        bus.emit("tab:request", { tab: item.value, updateHash: true });
      });

      ui.navButtons.set(item.value, btn);
      sec.appendChild(btn);
    }
    host.appendChild(sec);
  }
}

export function initFilters() {
  const host = $("filters-host");
  host.innerHTML = "";

  ui.search = createInput({
    value: state.q,
    placeholder: "搜索进程 / 域名 / 出口 / 规则… (按 / 聚焦)",
    className: "filter-search",
    onInput: (v) => {
      setState({ q: v.trim() });
      syncFilterControls();
      bus.emit("url:sync");
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => bus.emit("data:refresh", { priority: true }), 240);
    },
  });
  ui.search.el.setAttribute("spellcheck", "false");
  ui.search.el.setAttribute("autocomplete", "off");

  const searchWrap = document.createElement("div");
  searchWrap.className = "search-field";
  searchWrap.appendChild(createIcon("search", { size: 14, className: "search-icon" }));
  searchWrap.appendChild(ui.search.el);

  ui.exit = createSelect({
    options: [
      { value: "", label: "全部出口" },
      { value: "proxied", label: "仅已代理" },
      { value: "direct", label: "仅直连" },
    ],
    value: state.exit,
    placeholder: "全部出口",
    className: "filter-select",
    onChange: (v) => {
      setState({ exit: v });
      syncFilterControls();
      bus.emit("url:sync");
      bus.emit("data:refresh", { priority: true });
    },
  });

  ui.rule = createSelect({
    options: [{ value: "", label: "全部规则" }],
    value: state.rule,
    placeholder: "全部规则",
    className: "filter-select",
    onChange: (v) => {
      setState({ rule: v });
      syncFilterControls();
      bus.emit("url:sync");
      bus.emit("data:refresh", { priority: true });
    },
  });

  ui.day = createSelect({
    options: [{ value: "", label: "今天" }, { value: "all", label: "全部日期" }],
    value: state.day,
    placeholder: "今天",
    className: "filter-select",
    onChange: (v) => {
      setState({ day: v });
      syncFilterControls();
      bus.emit("url:sync");
      bus.emit("data:refresh", { priority: true });
    },
  });

  ui.reset = createButton({
    label: "重置",
    variant: "ghost",
    size: "sm",
    icon: "rotate-ccw",
    onClick: () => bus.emit("filters:reset"),
  });

  host.append(searchWrap, ui.exit.el, ui.rule.el, ui.day.el, ui.reset.el);
}

export function getSearchInput() {
  return ui.search ? ui.search.el : null;
}

export function syncTabUi(tab) {
  if (!ui.navButtons) return;
  for (const [val, btn] of ui.navButtons.entries()) {
    const active = val === tab;
    btn.classList.toggle("is-active", active);
    if (active) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  }
}

export function syncFilterInputs() {
  if (ui.search && ui.search.getValue() !== state.q) ui.search.setValue(state.q);
  if (ui.exit && ui.exit.getValue() !== state.exit) ui.exit.setValue(state.exit);
  if (ui.rule && ui.rule.getValue() !== state.rule) ui.rule.setValue(state.rule);
  if (ui.day && ui.day.getValue() !== state.day) ui.day.setValue(state.day);
}

export function syncFilterControls() {
  if (ui.search) ui.search.el.classList.toggle("is-set", !!state.q);
  if (ui.exit) ui.exit.el.classList.toggle("is-set", !!state.exit);
  if (ui.rule) ui.rule.el.classList.toggle("is-set", !!state.rule);
  if (ui.day) ui.day.el.classList.toggle("is-set", !!state.day);
}

export function renderStatus(d) {
  const s = d.status;
  ui.status.el.className = `rui-badge rui-badge--${s.online ? "success" : s.error ? "danger" : "neutral"}`;
  ui.status.el.querySelector(".rui-status-dot").className =
    `rui-status-dot rui-status-dot--${s.online ? "live" : s.error ? "err" : "warn"}`;
  ui.status.setLabel(s.online ? "采集正常" : (s.error ? "内核断开" : "连接中"));
  ui.status.el.title = s.error || (s.lastPoll ? "上次采集 " + new Date(s.lastPoll).toLocaleTimeString() : "");

  ui.version.setLabel(s.version ? "mihomo " + s.version : "—");
  ui.poll.setLabel("×" + (s.pollCount || 0));

  const pulse = $("ribbon-pulse");
  if (pulse) pulse.classList.toggle("is-offline", !s.online);

  const nodeEl = $("ribbon-node");
  const nodeSub = $("ribbon-node-sub");
  if (nodeEl) {
    const split = splitNodeLabel(s.node);
    nodeEl.textContent = split.main || "—";
    nodeEl.title = s.node || "";
    if (nodeSub) {
      const groupCount = (s.groups || []).length;
      const parts = [];
      if (split.sub) parts.push(split.sub);
      if (groupCount) parts.push(`${groupCount} 代理组`);
      if (!parts.length) parts.push(s.online ? "管道已连接" : (s.error || "等待内核"));
      nodeSub.textContent = parts.join(" · ");
      nodeSub.title = s.error || s.node || "";
    }
  }

  const clashBadge = $("nav-clash-badge");
  if (clashBadge) {
    clashBadge.hidden = s.online;
    clashBadge.textContent = "!";
    clashBadge.title = s.error || "内核离线";
  }
}

export function renderOfflineStatus() {
  if (!ui.status) return;
  ui.status.el.className = "rui-badge rui-badge--danger";
  ui.status.el.querySelector(".rui-status-dot").className = "rui-status-dot rui-status-dot--err";
  ui.status.setLabel("服务未响应");
  const pulse = $("ribbon-pulse");
  if (pulse) pulse.classList.add("is-offline");
}

function fillSelect(sel, options, current) {
  if (!sel) return;
  const sig = JSON.stringify(options);
  if (sel._sig !== sig) {
    sel._sig = sig;
    sel.setOptions(options);
  }
  const target = current || "";
  if (sel.getValue() !== target) sel.setValue(target);
}

export function renderFilterOptions(d) {
  const rules = [
    { value: "", label: "全部规则" },
    ...(d.ruleTypes || []).map((r) => ({
      value: r.rule,
      label: `${r.rule} · ${r.n}`,
    })),
  ];
  fillSelect(ui.rule, rules, state.rule);

  const today = d.today || (d.day && d.day !== "all" ? d.day : "");
  const allDays = d.days || [];
  const todayRow = allDays.find((x) => x.day === today);
  const todayBytes = todayRow ? (todayRow.up || 0) + (todayRow.down || 0) : 0;
  const todayLabel = today
    ? `今天（${today}）` + (todayBytes ? ` · ${fmtBytes(todayBytes)}` : "")
    : "今天";

  const dayOptions = [
    { value: "", label: todayLabel },
    { value: "all", label: "全部日期" },
    ...allDays
      .filter((x) => x.day !== today)
      .map((x) => ({
        value: x.day,
        label: `${x.day} · ${fmtBytes((x.up || 0) + (x.down || 0))}`,
      })),
  ];
  fillSelect(ui.day, dayOptions, state.day);
}

export function renderFilterNote(d) {
  const note = $("filter-note");
  if (!hasFilter() || !d) {
    note.hidden = true;
    return;
  }
  const f = d.filtered || { up: 0, down: 0, hits: 0, rows: 0 };
  const parts = [];
  if (state.q) parts.push(`“${esc(state.q)}”`);
  if (state.exit) parts.push(state.exit === "proxied" ? "仅已代理" : "仅直连");
  if (state.rule) parts.push(`规则 ${esc(state.rule)}`);

  const scope = scopeDayLabel(d);
  note.hidden = false;
  note.innerHTML = `
    筛选 <b>${parts.join(" · ")}</b>
    —— 命中 <b>${f.rows}</b> 条记录，共 <b>${fmtBytes((f.up || 0) + (f.down || 0))}</b>
    <span class="note-hint">${esc(scope)}合计 ${fmtBytes((d.kpi.up || 0) + (d.kpi.down || 0))}</span>
  `;
}
