export function fmtBytesParts(n) {
  n = Number(n) || 0;
  if (n <= 0) return { num: "0", unit: "B" };
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  const num = v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
  return { num, unit: u[i] };
}

export function fmtBytes(n) {
  const { num, unit } = fmtBytesParts(n);
  return num + " " + unit;
}

export function splitNodeLabel(name) {
  const raw = String(name || "").trim();
  if (!raw) return { main: "—", sub: "" };
  const parts = raw.split(/\s*\|\s*/).filter(Boolean);
  if (parts.length <= 1) return { main: raw, sub: "" };
  return { main: parts[0], sub: parts.slice(1).join(" · ") };
}

export function fmtDur(sec) {
  if (!sec || sec < 0) return "—";
  if (sec < 60) return sec + "s";
  if (sec < 3600) return Math.floor(sec / 60) + "m";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h + "h" + (m ? m + "m" : "");
}

export function fmtTime(ts) {
  const d = new Date(ts);
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

export function fmtDate(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function isDirect(proxy) {
  return !proxy || proxy === "DIRECT" || proxy === "REJECT";
}

export function isAbortError(e) {
  return Boolean(e && (e.name === "AbortError" || /aborted/i.test(String(e.message || ""))));
}

export function scopeDayLabel(d) {
  if (!d) return "今日";
  if (d.day === "all") return "全部日期";
  if (d.today && d.day !== d.today) return d.day;
  return "今日";
}

export function fmtRate(n) {
  return fmtBytes(n) + "/s";
}

export function sortRows(rows, mode) {
  const key = mode === "down" ? "down" : mode === "up" ? "up" : mode === "hits" ? "hits" : "total";
  return rows.slice().sort((a, b) => {
    if (key === "total") return ((b.up || 0) + (b.down || 0)) - ((a.up || 0) + (a.down || 0));
    return (b[key] || 0) - (a[key] || 0);
  });
}

const REGION_RULES = [
  { key: "HK", order: 1, label: "香港", flag: "🇭🇰", re: /🇭🇰|香港|Hong\s*Kong|\bHK\b/i },
  { key: "TW", order: 2, label: "台湾", flag: "🇹🇼", re: /🇹🇼|台湾|台灣|Taiwan|\bTW\b/i },
  { key: "JP", order: 3, label: "日本", flag: "🇯🇵", re: /🇯🇵|日本|东京|大阪|Tokyo|Osaka|Japan|\bJP\b/i },
  { key: "SG", order: 4, label: "新加坡", flag: "🇸🇬", re: /🇸🇬|新加坡|狮城|Singapore|\bSG\b/i },
  { key: "US", order: 5, label: "美国", flag: "🇺🇸", re: /🇺🇸|🇺🇲|美国|美國|洛杉矶|硅谷|圣何塞|西雅图|United\s*States|\bUS\b|\bUSA\b/i },
  { key: "KR", order: 6, label: "韩国", flag: "🇰🇷", re: /🇰🇷|韩国|韓國|首尔|Korea|Seoul|\bKR\b/i },
  { key: "EU", order: 7, label: "欧洲", flag: "🇪🇺", re: /🇬🇧|🇩🇪|🇫🇷|🇳🇱|🇪🇺|英国|德国|法国|荷兰|瑞士|瑞典|法兰克福|伦敦|Europe|\bUK\b|\bDE\b|\bFR\b|\bNL\b/i },
  { key: "OTHER", order: 99, label: "其他地区", flag: "🌐", re: /.*/ },
];

export function detectRegion(name) {
  const s = String(name || "");
  for (const r of REGION_RULES) {
    if (r.re.test(s)) return r;
  }
  return REGION_RULES[REGION_RULES.length - 1];
}

export function lastDelay(node) {
  const h = node && Array.isArray(node.history) ? node.history : [];
  if (!h.length) return null;
  const d = Number(h[h.length - 1].delay);
  return d > 0 ? d : null;
}

export function delayLevel(ms) {
  if (ms == null) return "is-none";
  if (ms < 150) return "is-good";
  if (ms < 350) return "is-warn";
  return "is-bad";
}
