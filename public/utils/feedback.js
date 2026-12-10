"use strict";

import { createButton, createEmpty, createIcon, createSkeleton } from "/vendor/richuff-ui/vanilla/index.js";

export function showEmpty(host, description, icon = "inbox") {
  if (!host) return;
  host.innerHTML = "";
  host.appendChild(createEmpty({ description, icon }).el);
}

export function showLoading(host, lines = 4) {
  if (!host) return;
  host.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = "panel-skeleton";
  const widths = ["38%", "100%", "92%", "85%", "76%", "96%"];
  for (let i = 0; i < lines; i++) {
    wrap.appendChild(createSkeleton({
      width: widths[i % widths.length],
      height: i === 0 ? "18px" : "14px",
      rounded: "6px",
    }).el);
  }
  host.appendChild(wrap);
}

export function showError(host, message, onRetry) {
  if (!host) return;
  host.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = "panel-error";
  const icon = createIcon("circle-alert", { size: 22 });
  icon.style.color = "var(--rui-danger)";
  const msg = document.createElement("div");
  msg.className = "panel-error__msg";
  msg.textContent = message || "加载失败";
  wrap.append(icon, msg);
  if (onRetry) {
    wrap.appendChild(createButton({
      label: "重试",
      variant: "secondary",
      size: "sm",
      icon: "refresh-cw",
      onClick: onRetry,
    }).el);
  }
  host.appendChild(wrap);
}
