import React, { useEffect, useRef, useState } from "react";
import { FilterBar, Rail, Ribbon, SideNav, Topbar } from "./components/Shell.jsx";
import ChainPage from "./pages/ChainPage.jsx";
import ProcsPage from "./pages/ProcsPage.jsx";
import HostsPage from "./pages/HostsPage.jsx";
import RoutesPage from "./pages/RoutesPage.jsx";
import StatsPage from "./pages/StatsPage.jsx";
import RecordsPage from "./pages/RecordsPage.jsx";
import ClashPage from "./pages/ClashPage.jsx";
import CapturePage from "./pages/CapturePage.jsx";
import ManagePage from "./pages/ManagePage.jsx";
import InspectDrawer from "./components/InspectDrawer.jsx";
import { useTrafficStore, TABS } from "./store.js";

export default function App() {
  const store = useTrafficStore();
  const [inspect, setInspect] = useState(null);
  const storeRef = useRef(store);
  storeRef.current = store;

  const { tab, theme, data, offline } = store;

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

  return (
    <>
      <Topbar theme={theme} applyTheme={store.applyTheme} data={data} offline={offline} />
      <div className="app-shell">
        <SideNav data={data} offline={offline} tab={tab} navigate={store.navigate} />
        <main className="main-col">
          <Ribbon data={data} offline={offline} />
          <FilterBar store={store} />
          <ChainPage active={tab === "chain"} data={data} store={store} />
          <ProcsPage active={tab === "procs"} data={data} store={store} />
          <HostsPage active={tab === "hosts"} data={data} store={store} />
          <RoutesPage active={tab === "routes"} data={data} store={store} />
          <StatsPage active={tab === "stats"} store={store} />
          <ClashPage active={tab === "clash"} store={store} />
          <CapturePage active={tab === "capture"} store={store} />
          <ManagePage active={tab === "manage"} store={store} />
          <RecordsPage active={tab === "records"} store={store} onInspect={(proc, host, day) => setInspect({ proc, host, day })} />
        </main>
        <Rail data={data} theme={theme} offline={offline} />
      </div>
      <InspectDrawer target={inspect} onClose={() => setInspect(null)} />
    </>
  );
}
