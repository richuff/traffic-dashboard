import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchRecordsApi,
  fetchSnapshotApi,
  fetchStatsApi,
} from "./api.js";
import { isAbortError } from "./format.js";
import { toast } from "./vendor/richuff-ui/vanilla/index.js";

export const TABS = ["chain", "procs", "hosts", "routes", "stats", "clash", "records", "capture", "manage"];
export const CLASH_VIEWS = ["status", "proxies", "rules", "files", "quota"];
export const THEME_KEY = "traffic-ledger-theme";

function parseHash() {
  const raw = String(location.hash || "").replace(/^#/, "");
  const amp = raw.indexOf("&");
  const tab = amp >= 0 ? raw.slice(0, amp) : raw;
  const qs = amp >= 0 ? raw.slice(amp + 1) : "";
  const p = new URLSearchParams(qs);
  const view = p.get("view") || "";
  return {
    tab: TABS.includes(tab) ? tab : "chain",
    q: p.get("q") || "",
    exit: p.get("exit") || "",
    rule: p.get("rule") || "",
    day: p.get("day") || "",
    clashView: CLASH_VIEWS.includes(view) ? view : "status",
  };
}

function buildQuery(s) {
  const p = new URLSearchParams();
  if (s.day) p.set("day", s.day);
  if (s.q) p.set("q", s.q);
  if (s.exit) p.set("exit", s.exit);
  if (s.rule) p.set("rule", s.rule);
  return p.toString();
}

function buildHash(s) {
  const p = new URLSearchParams();
  if (s.q) p.set("q", s.q);
  if (s.exit) p.set("exit", s.exit);
  if (s.rule) p.set("rule", s.rule);
  if (s.day) p.set("day", s.day);
  if (s.tab === "clash" && s.clashView !== "status") p.set("view", s.clashView);
  const qs = p.toString();
  return "#" + s.tab + (qs ? "&" + qs : "");
}

function syncHash(s) {
  const url = buildHash(s);
  if (location.hash !== url) history.replaceState(null, "", url);
}

function initialTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "dark" || saved === "light") return saved;
    if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) return "dark";
  } catch { /* ignore */ }
  return "light";
}

const initial = parseHash();

export function useTrafficStore() {
  const [theme, setThemeState] = useState(initialTheme);
  const [tab, setTabState] = useState(initial.tab);
  const [q, setQ] = useState(initial.q);
  const [exit, setExit] = useState(initial.exit);
  const [rule, setRule] = useState(initial.rule);
  const [day, setDay] = useState(initial.day);
  const [filter, setFilter] = useState("all");
  const [sortProcs, setSortProcs] = useState("total");
  const [sortHosts, setSortHosts] = useState("total");
  const [statsRange, setStatsRangeState] = useState(7);
  const [clashView, setClashViewState] = useState(initial.clashView);

  const [data, setData] = useState(null);
  const [offline, setOffline] = useState(false);
  const [stats, setStats] = useState(null);
  const [statsStatus, setStatsStatus] = useState({ loading: false, error: "" });
  const [records, setRecords] = useState([]);
  const [recordsStatus, setRecordsStatus] = useState({ loading: false, error: "" });

  const ref = useRef({});
  ref.current = { tab, q, exit, rule, day, filter, clashView, statsRange };

  const syncUrl = useCallback(() => syncHash(ref.current), []);

  const applyTheme = useCallback((next, persist = false) => {
    const val = next === "dark" ? "dark" : "light";
    setThemeState(val);
    document.documentElement.dataset.theme = val;
    if (persist) {
      try { localStorage.setItem(THEME_KEY, val); } catch { /* ignore */ }
    }
  }, []);

  useEffect(() => { applyTheme(theme, false); }, [theme, applyTheme]);

  const fetchSnapshot = useCallback(async (priority = false) => {
    try {
      const res = await fetchSnapshotApi(buildQuery(ref.current), { priority });
      if (res.skipped || res.aborted) return;
      const d = res.data;
      if (d && d.today && ref.current.day === d.today) {
        ref.current.day = "";
        setDay("");
      }
      setData(d);
      setOffline(false);
    } catch (e) {
      if (isAbortError(e)) return;
      setOffline(true);
    }
  }, []);

  const fetchRecords = useCallback(async ({ priority = false, silent = false } = {}) => {
    if (!silent) setRecordsStatus((s) => ({ ...s, loading: true, error: "" }));
    try {
      const res = await fetchRecordsApi(buildQuery(ref.current), { priority });
      if (res.skipped || res.aborted) { setRecordsStatus((s) => ({ ...s, loading: false })); return; }
      setRecords((res.data && res.data.rows) || []);
      setRecordsStatus({ loading: false, error: "" });
    } catch (e) {
      if (isAbortError(e)) { setRecordsStatus((s) => ({ ...s, loading: false })); return; }
      if (!silent) setRecordsStatus({ loading: false, error: "加载台账失败：" + e.message });
    }
  }, []);

  const fetchStats = useCallback(async ({ priority = false, silent = false } = {}) => {
    if (!silent) setStatsStatus((s) => ({ ...s, loading: true, error: "" }));
    try {
      const res = await fetchStatsApi(buildQuery(ref.current), ref.current.statsRange, { priority });
      if (res.skipped || res.aborted) { setStatsStatus((s) => ({ ...s, loading: false })); return; }
      setStats(res.data);
      setStatsStatus({ loading: false, error: "" });
    } catch (e) {
      if (isAbortError(e)) { setStatsStatus((s) => ({ ...s, loading: false })); return; }
      if (!silent) setStatsStatus({ loading: false, error: "加载统计数据失败：" + e.message });
    }
  }, []);

  const refresh = useCallback(({ priority = true } = {}) => {
    fetchSnapshot(priority);
    const t = ref.current.tab;
    if (t === "records") fetchRecords({ priority });
    if (t === "stats") fetchStats({ priority });
  }, [fetchSnapshot, fetchRecords, fetchStats]);

  const navigate = useCallback((nextTab, { updateHash = true, skipFetch = false } = {}) => {
    const name = TABS.includes(nextTab) ? nextTab : "chain";
    ref.current.tab = name;
    setTabState(name);
    if (updateHash) {
      ref.current = { ...ref.current, tab: name };
      syncHash(ref.current);
    }
    if (skipFetch) return;
    if (name === "stats") fetchStats({ priority: true, silent: !!stats });
    else if (name === "records") fetchRecords({ priority: true });
  }, [fetchStats, fetchRecords, stats]);

  const setFilters = useCallback((patch, { refreshNow = true } = {}) => {
    Object.assign(ref.current, patch);
    if ("q" in patch) setQ(patch.q);
    if ("exit" in patch) setExit(patch.exit);
    if ("rule" in patch) setRule(patch.rule);
    if ("day" in patch) setDay(patch.day);
    if ("filter" in patch) setFilter(patch.filter);
    syncHash(ref.current);
    if (refreshNow) refresh({ priority: true });
  }, [refresh]);

  const resetFilters = useCallback(() => {
    Object.assign(ref.current, { q: "", exit: "", rule: "", day: "", filter: "all" });
    setQ(""); setExit(""); setRule(""); setDay(""); setFilter("all");
    syncHash(ref.current);
    refresh({ priority: true });
    toast.info("已重置全部筛选");
  }, [refresh]);

  const toggleRule = useCallback((name) => {
    setFilters({ rule: ref.current.rule === name ? "" : name });
  }, [setFilters]);

  const changeStatsRange = useCallback((range) => {
    ref.current.statsRange = range;
    setStatsRangeState(range);
    if (ref.current.day !== "all") {
      ref.current.day = "all";
      setDay("all");
      syncHash(ref.current);
      fetchSnapshot(true);
    }
    fetchStats({ priority: true });
  }, [fetchSnapshot, fetchStats]);

  const changeClashView = useCallback((view) => {
    ref.current.clashView = view;
    setClashViewState(view);
    syncHash(ref.current);
  }, []);

  /* ── 轮询：与原版 2 秒节拍一致 ── */
  const tickRef = useRef(0);
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      tickRef.current++;
      const tick = tickRef.current;
      fetchSnapshot(false);
      const t = ref.current.tab;
      if (t === "records" && tick % 2 === 0) fetchRecords({ silent: true });
      else if (t === "stats" && tick % 3 === 0) fetchStats({ silent: true });
    }, 2000);
    return () => clearInterval(timer);
  }, [fetchSnapshot, fetchRecords, fetchStats]);

  /* ── 初始加载 & 浏览器前进后退 ── */
  useEffect(() => {
    fetchSnapshot(true);
    if (initial.tab === "stats") fetchStats({ priority: true });
    if (initial.tab === "records") fetchRecords({ priority: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onHash = () => {
      const next = parseHash();
      Object.assign(ref.current, next);
      setTabState(next.tab);
      setQ(next.q);
      setExit(next.exit);
      setRule(next.rule);
      setDay(next.day);
      setClashViewState(next.clashView);
      fetchSnapshot(true);
      if (next.tab === "stats") fetchStats({ priority: true });
      if (next.tab === "records") fetchRecords({ priority: true });
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [fetchSnapshot, fetchStats, fetchRecords]);

  return {
    theme, tab, q, exit, rule, day, filter,
    sortProcs, sortHosts, statsRange, clashView,
    data, offline, stats, statsStatus, records, recordsStatus,
    applyTheme,
    navigate,
    setFilters,
    resetFilters,
    toggleRule,
    setSortProcs,
    setSortHosts,
    changeStatsRange,
    changeClashView,
    fetchSnapshot,
    fetchRecords,
    fetchStats,
    refresh,
    syncUrl,
  };
}
