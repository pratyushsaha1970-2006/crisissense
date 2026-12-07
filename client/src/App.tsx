import { useCallback, useEffect, useReducer, useRef, useState, type KeyboardEvent } from "react";
import type { TriageResult } from "../../server/src/triage/schema.js";
import { DashboardStrip } from "./components/DashboardStrip.tsx";
import { IntakePanel } from "./components/IntakePanel.tsx";
import { QueuePanel } from "./components/QueuePanel.tsx";
import { SimulateNightPanel } from "./components/SimulateNightPanel.tsx";
import { TrustPanel } from "./components/TrustPanel.tsx";
import { en, LanguageProvider, useT, type TranslationKey, type UiLanguage } from "./i18n/i18n.tsx";
import {
  initialQueueState,
  queueReducer,
  selectDashboardStats,
  type EditPatch,
  type TriageMeta
} from "./state/queueReducer.ts";

type ServerStatus = "checking" | "ok" | "unreachable";
type WorkspaceTab = "triage" | "simulate" | "trust";

interface HealthResponse {
  status?: string;
  service?: string;
}

const TABS: readonly WorkspaceTab[] = ["triage", "simulate", "trust"];

function AppContent() {
  const { lang, setLang, t } = useT();
  const [serverStatus, setServerStatus] = useState<ServerStatus>("checking");
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("triage");
  const [queueState, dispatch] = useReducer(queueReducer, initialQueueState);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const tabRefs = useRef<Partial<Record<WorkspaceTab, HTMLButtonElement | null>>>({});

  useEffect(() => {
    const controller = new AbortController();

    async function checkHealth() {
      try {
        const response = await fetch("/api/health", {
          signal: controller.signal
        });
        if (!response.ok) {
          setServerStatus("unreachable");
          return;
        }
        const data = (await response.json()) as HealthResponse;
        if (data.status === "ok") {
          setServerStatus("ok");
        } else {
          setServerStatus("unreachable");
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        setServerStatus("unreachable");
      }
    }

    void checkHealth();

    return () => {
      controller.abort();
    };
  }, []);

  const statusText =
    serverStatus === "ok"
      ? t("app.server.ok")
      : serverStatus === "unreachable"
        ? t("app.server.unreachable")
        : t("app.server.checking");

  const statusBadgeClasses =
    serverStatus === "ok"
      ? "border-emerald-400/50 bg-emerald-950/70 text-emerald-200"
      : serverStatus === "unreachable"
        ? "border-rose-400/50 bg-rose-950/70 text-rose-200"
        : "border-slate-600 bg-slate-900 text-slate-200";

  function handleTriageLoaded(results: readonly TriageResult[], meta: TriageMeta) {
    dispatch({ type: "loaded", results, meta });
  }

  const handleAppendWave = useCallback(
    (wave: number, results: readonly TriageResult[], meta: TriageMeta) => {
      dispatch({ type: "appended", wave, results, meta });
    },
    []
  );

  function handleConfirm(id: string) {
    dispatch({ type: "confirm", id });
  }

  function handleEdit(id: string, patch: EditPatch) {
    dispatch({ type: "edit", id, patch });
  }

  function handleReject(id: string) {
    dispatch({ type: "reject", id });
  }

  function handleUndoReject(id: string) {
    dispatch({ type: "undoReject", id });
  }

  function handleSplit(id: string) {
    dispatch({ type: "split", id });
  }

  async function handleRetryWithAi(id: string, text: string) {
    setRetryingId(id);
    try {
      const response = await fetch("/api/triage", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ messages: [text] })
      });

      if (!response.ok) {
        dispatch({ type: "announce", message: t("card.retryBusyAnnounce") });
        return;
      }

      const data = (await response.json()) as { results?: TriageResult[] };
      const retried = data.results?.[0];
      if (retried && retried.source === "ai") {
        dispatch({ type: "replaceItem", id, result: retried });
      } else {
        dispatch({ type: "announce", message: t("card.retryBusyAnnounce") });
      }
    } catch {
      dispatch({ type: "announce", message: t("card.retryBusyAnnounce") });
    } finally {
      setRetryingId((current) => (current === id ? null : current));
    }
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const currentIndex = TABS.indexOf(activeTab);
    if (currentIndex === -1) return;

    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % TABS.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + TABS.length) % TABS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = TABS.length - 1;
    }

    if (nextIndex !== null) {
      event.preventDefault();
      const targetTab = TABS[nextIndex]!;
      setActiveTab(targetTab);
      tabRefs.current[targetTab]?.focus();
    }
  }

  const dashboardStats = selectDashboardStats(queueState);
  const showQueueWorkspace = activeTab === "triage" || activeTab === "simulate";

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <div
        role="note"
        className="sticky top-0 z-50 w-full bg-amber-300 text-slate-950 border-b border-amber-500 px-4 py-2.5 text-sm sm:text-base font-semibold text-center"
      >
        <p>{t("disclaimer.banner")}</p>
        {lang !== "en" && (
          <p className="mt-0.5 text-xs sm:text-sm font-medium">{en["disclaimer.banner"]}</p>
        )}
      </div>

      <header className="relative z-10 border-b border-slate-800 bg-slate-900/90 px-4 pt-4 pb-0 sm:px-6">
        <div className="mx-auto max-w-7xl space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white leading-snug">
              {t("app.title")}
            </h1>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <label
                  htmlFor="ui-lang-select"
                  className="text-xs sm:text-sm font-medium text-slate-200 whitespace-nowrap"
                >
                  {t("app.languageLabel")}
                </label>
                <select
                  id="ui-lang-select"
                  value={lang}
                  onChange={(e) => setLang(e.target.value as UiLanguage)}
                  className="min-h-11 rounded-md border border-slate-600 bg-slate-900 px-3 text-sm font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
                >
                  <option value="en" lang="en">
                    English
                  </option>
                  <option value="hi" lang="hi">
                    हिन्दी
                  </option>
                  <option value="bn" lang="bn">
                    বাংলা
                  </option>
                </select>
              </div>
              <p
                aria-live="polite"
                className={`inline-flex items-center rounded-md border px-3 py-1.5 text-sm font-medium leading-snug ${statusBadgeClasses}`}
              >
                {statusText}
              </p>
            </div>
          </div>

          <div
            role="tablist"
            aria-label={t("nav.tablistLabel")}
            onKeyDown={handleTabKeyDown}
            className="flex max-w-full overflow-x-auto gap-1"
          >
            {TABS.map((tabId) => {
              const selected = activeTab === tabId;
              return (
                <button
                  key={tabId}
                  ref={(el) => {
                    tabRefs.current[tabId] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`tab-${tabId}`}
                  aria-selected={selected}
                  aria-controls={`panel-${tabId}`}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setActiveTab(tabId)}
                  className={`min-h-[44px] shrink-0 whitespace-nowrap rounded-t-lg border-b-2 px-4 py-2.5 text-sm font-semibold leading-snug focus:outline-none focus:ring-2 focus:ring-sky-300 motion-reduce:transition-none ${
                    selected
                      ? "border-sky-400 bg-slate-950 text-sky-200"
                      : "border-transparent text-slate-300 hover:bg-slate-800/70 hover:text-white"
                  }`}
                >
                  {t(`nav.tab.${tabId}` as TranslationKey)}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {queueState.announcement}
      </div>

      <main className="flex-1 mx-auto w-full max-w-7xl px-4 py-6 sm:px-6">
        <div
          hidden={!showQueueWorkspace}
          className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start"
        >
          <div className="md:col-span-5">
            <div
              id="panel-triage"
              role="tabpanel"
              aria-labelledby="tab-triage"
              hidden={activeTab !== "triage"}
            >
              <IntakePanel onTriageLoaded={handleTriageLoaded} />
            </div>
            <div
              id="panel-simulate"
              role="tabpanel"
              aria-labelledby="tab-simulate"
              hidden={activeTab !== "simulate"}
            >
              <SimulateNightPanel
                onAppendWave={handleAppendWave}
                existingItems={queueState.items}
              />
            </div>
          </div>
          <div className="md:col-span-7 space-y-5">
            <DashboardStrip stats={dashboardStats} />
            <QueuePanel
              items={queueState.items}
              meta={queueState.meta}
              onConfirm={handleConfirm}
              onEdit={handleEdit}
              onReject={handleReject}
              onUndoReject={handleUndoReject}
              onSplit={handleSplit}
              onRetry={handleRetryWithAi}
              retryingId={retryingId}
              emptyMessage={
                activeTab === "simulate" ? t("queue.emptySimulate") : undefined
              }
            />
          </div>
        </div>

        <div
          id="panel-trust"
          role="tabpanel"
          aria-labelledby="tab-trust"
          hidden={activeTab !== "trust"}
        >
          <TrustPanel />
        </div>
      </main>

      <footer className="border-t border-slate-800 bg-slate-900/80 px-4 py-4 sm:px-6 text-center text-xs sm:text-sm text-slate-300">
        {t("app.footer")}
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <LanguageProvider>
      <AppContent />
    </LanguageProvider>
  );
}
