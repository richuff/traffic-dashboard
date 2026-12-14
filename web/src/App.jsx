import React, { Suspense, lazy, memo, useCallback, useEffect, useRef, useState } from "react";
import { FilterBar, Rail, Ribbon, SideNav, Topbar } from "./components/Shell.jsx";
import { PanelSkeleton } from "./components/ui.jsx";
import ChainPage from "./pages/ChainPage.jsx";
import ProcsPage from "./pages/ProcsPage.jsx";
import HostsPage from "./pages/HostsPage.jsx";
import RoutesPage from "./pages/RoutesPage.jsx";
import RecordsPage from "./pages/RecordsPage.jsx";
import InspectDrawer from "./components/InspectDrawer.jsx";
import { loginApi } from "./api.js";
import { useTrafficStore, TABS } from "./store.js";

/* 重型低频页面按需懒加载，显著减小首屏 JS 体积 */
const StatsPage = lazy(() => import("./pages/StatsPage.jsx"));
const ClashPage = lazy(() => import("./pages/ClashPage.jsx"));
const CapturePage = lazy(() => import("./pages/CapturePage.jsx"));
const ManagePage = lazy(() => import("./pages/ManagePage.jsx"));

const LazyFallback = (
  <div className="rui-card panel">
    <PanelSkeleton lines={7} />
  </div>
);

/** 隐藏中的已访问标签跳过 2s 轮询重绘；激活瞬间立即同步最新 props */
const TabSlot = memo(
  function TabSlot({ children }) {
    return children;
  },
  (prev, next) => !prev.active && !next.active,
);

export default function App() {
  const store = useTrafficStore();
  const [inspect, setInspect] = useState(null);
  const storeRef = useRef(store);
  storeRef.current = store;

  const { tab, theme, data, offline, authRequired } = store;
  const isServer = data?.mode === "server";
  const [visited, setVisited] = useState(() => new Set([tab]));
  const [loginPwd, setLoginPwd] = useState("");
  const [loginRemember, setLoginRemember] = useState(true);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginErr, setLoginErr] = useState("");

  useEffect(() => {
    if (isServer && tab === "capture") {
      store.navigate("chain", { updateHash: true });
    }
  }, [isServer, tab, store]);

  const handleLogin = async (e) => {
    e.preventDefault();
    setLoginBusy(true);
    setLoginErr("");
    try {
      await loginApi(loginPwd, loginRemember);
      setLoginPwd("");
      store.setAuthRequired(false);
      store.refresh({ priority: true });
    } catch (err) {
      setLoginErr(err.message || "登录失败");
    } finally {
      setLoginBusy(false);
    }
  };

  useEffect(() => {
    setVisited((prev) => {
      if (prev.has(tab)) return prev;
      const next = new Set(prev);
      next.add(tab);
      return next;
    });
  }, [tab]);

  const handleInspect = useCallback((proc, host, day) => {
    setInspect({ proc, host, day });
  }, []);
  const handleCloseInspect = useCallback(() => setInspect(null), []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const s = storeRef.current;
      const searchEl = document.querySelector(".filter-search");
      const inField = e.target.matches && e.target.matches("input, textarea, select, [contenteditable]");

      if (inField) {
        if (e.key === "Escape" && e.target === searchEl) {
          s.setFilters({ q: "" });
        }
        return;
      }

      if (e.key === "Enter" || e.key === " ") {
        if (e.target.matches && e.target.matches("tr.is-clickable, .rui-tag.is-clickable")) {
          e.preventDefault();
          e.target.click();
          return;
        }
      }

      const idx = ["1", "2", "3", "4", "5", "6", "7", "8", "9"].indexOf(e.key);
      if (idx >= 0) {
        s.navigate(TABS[idx], { updateHash: true });
        return;
      }
      if (e.key === "/" && searchEl) {
        e.preventDefault();
        e.stopPropagation();
        requestAnimationFrame(() => { searchEl.focus(); searchEl.select(); });
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  if (authRequired) {
    return (
      <>
        <Topbar theme={theme} applyTheme={store.applyTheme} data={data} offline={false} />
        <main className="main-col" style={{ maxWidth: 420, margin: "72px auto", padding: "0 16px" }}>
          <form className="rui-card panel" onSubmit={handleLogin}>
            <div className="rui-card__header panel-head">
              <div>
                <h2 className="rui-card__title">Traffic Server 登录</h2>
                <p className="panel-desc">请输入管理密码以查看流量台账与执行管理操作。</p>
              </div>
            </div>
            <div className="rui-card__body panel-body" style={{ display: "grid", gap: 12 }}>
              <input
                type="password"
                className="rui-input"
                placeholder="输入管理密码"
                value={loginPwd}
                onChange={(e) => setLoginPwd(e.target.value)}
                autoFocus
              />
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                <input type="checkbox" checked={loginRemember} onChange={(e) => setLoginRemember(e.target.checked)} />
                记住登录状态（30 天）
              </label>
              {loginErr ? <div style={{ color: "var(--rui-danger, #dc2626)", fontSize: 13 }}>{loginErr}</div> : null}
              <button type="submit" className="rui-btn rui-btn--primary" disabled={loginBusy || !loginPwd}>
                {loginBusy ? "登录中…" : "登录"}
              </button>
            </div>
          </form>
        </main>
      </>
    );
  }

  return (
    <>
      <Topbar theme={theme} applyTheme={store.applyTheme} data={data} offline={offline} />
      <div className="app-shell">
        <SideNav data={data} offline={offline} tab={tab} navigate={store.navigate} />
        <main className="main-col">
          <Ribbon data={data} offline={offline} />
          <FilterBar store={store} />
          {visited.has("chain") ? (
            <TabSlot active={tab === "chain"}>
              <ChainPage active={tab === "chain"} data={data} store={store} onInspect={handleInspect} />
            </TabSlot>
          ) : null}
          {visited.has("procs") ? (
            <TabSlot active={tab === "procs"}>
              <ProcsPage active={tab === "procs"} data={data} store={store} />
            </TabSlot>
          ) : null}
          {visited.has("hosts") ? (
            <TabSlot active={tab === "hosts"}>
              <HostsPage active={tab === "hosts"} data={data} store={store} />
            </TabSlot>
          ) : null}
          {visited.has("routes") ? (
            <TabSlot active={tab === "routes"}>
              <RoutesPage active={tab === "routes"} data={data} store={store} />
            </TabSlot>
          ) : null}
          {visited.has("stats") ? (
            <TabSlot active={tab === "stats"}>
              <Suspense fallback={LazyFallback}>
                <StatsPage active={tab === "stats"} store={store} />
              </Suspense>
            </TabSlot>
          ) : null}
          {visited.has("clash") ? (
            <TabSlot active={tab === "clash"}>
              <Suspense fallback={LazyFallback}>
                <ClashPage active={tab === "clash"} store={store} />
              </Suspense>
            </TabSlot>
          ) : null}
          {!isServer && visited.has("capture") ? (
            <TabSlot active={tab === "capture"}>
              <Suspense fallback={LazyFallback}>
                <CapturePage active={tab === "capture"} store={store} />
              </Suspense>
            </TabSlot>
          ) : null}
          {visited.has("manage") ? (
            <TabSlot active={tab === "manage"}>
              <Suspense fallback={LazyFallback}>
                <ManagePage active={tab === "manage"} store={store} />
              </Suspense>
            </TabSlot>
          ) : null}
          {visited.has("records") ? (
            <TabSlot active={tab === "records"}>
              <RecordsPage active={tab === "records"} store={store} onInspect={handleInspect} />
            </TabSlot>
          ) : null}
        </main>
        <Rail data={data} theme={theme} offline={offline} />
      </div>
      <InspectDrawer target={inspect} onClose={handleCloseInspect} />
    </>
  );
}
