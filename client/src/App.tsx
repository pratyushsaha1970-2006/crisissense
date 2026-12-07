import { useEffect, useReducer, useState } from "react";
import type { TriageResult } from "../../server/src/triage/schema.js";
import { IntakePanel } from "./components/IntakePanel.tsx";
import { QueuePanel } from "./components/QueuePanel.tsx";
import {
  initialQueueState,
  queueReducer,
  type EditPatch,
  type TriageMeta
} from "./state/queueReducer.ts";

type ServerStatus = "checking" | "ok" | "unreachable";

interface HealthResponse {
  status?: string;
  service?: string;
}

export default function App() {
  const [serverStatus, setServerStatus] = useState<ServerStatus>("checking");
  const [queueState, dispatch] = useReducer(queueReducer, initialQueueState);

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
      ? "Server: ok"
      : serverStatus === "unreachable"
        ? "Server: unreachable"
        : "Server: checking...";

  const statusBadgeClasses =
    serverStatus === "ok"
      ? "border-emerald-400/50 bg-emerald-950/70 text-emerald-200"
      : serverStatus === "unreachable"
        ? "border-rose-400/50 bg-rose-950/70 text-rose-200"
        : "border-slate-600 bg-slate-900 text-slate-200";

  function handleTriageLoaded(results: readonly TriageResult[], meta: TriageMeta) {
    dispatch({ type: "loaded", results, meta });
  }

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

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <div
        role="note"
        className="w-full bg-amber-300 text-slate-950 border-b border-amber-500 px-4 py-2.5 text-sm sm:text-base font-semibold text-center"
      >
        Decision-support prototype, not a real emergency service. In an emergency call 112.
      </div>

      <header className="border-b border-slate-800 bg-slate-900/90 px-4 py-4 sm:px-6">
        <div className="mx-auto max-w-7xl flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
            CrisisSense: AI Emergency Triage Command Center
          </h1>
          <p
            aria-live="polite"
            className={`inline-flex items-center self-start sm:self-auto rounded-md border px-3 py-1.5 text-sm font-medium ${statusBadgeClasses}`}
          >
            {statusText}
          </p>
        </div>
      </header>

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {queueState.announcement}
      </div>

      <main className="flex-1 mx-auto w-full max-w-7xl px-4 py-6 sm:px-6">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
          <div className="md:col-span-5">
            <IntakePanel onTriageLoaded={handleTriageLoaded} />
          </div>
          <div className="md:col-span-7">
            <QueuePanel
              items={queueState.items}
              meta={queueState.meta}
              onConfirm={handleConfirm}
              onEdit={handleEdit}
              onReject={handleReject}
              onUndoReject={handleUndoReject}
            />
          </div>
        </div>
      </main>

      <footer className="border-t border-slate-800 bg-slate-900/80 px-4 py-4 sm:px-6 text-center text-xs sm:text-sm text-slate-300">
        CrisisSense · decision-support prototype · suggestions are never dispatched automatically.
      </footer>
    </div>
  );
}
