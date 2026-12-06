import { useEffect, useState } from "react";

type ServerStatus = "checking" | "ok" | "unreachable";

interface HealthResponse {
  status?: string;
  service?: string;
}

export default function App() {
  const [serverStatus, setServerStatus] = useState<ServerStatus>("checking");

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

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <div
        role="note"
        className="w-full bg-amber-300 text-slate-950 border-b border-amber-500 px-4 py-2.5 text-sm sm:text-base font-semibold text-center"
      >
        Decision-support prototype, not a real emergency service. In an emergency call 112.
      </div>

      <header className="border-b border-slate-800 bg-slate-900/90 px-4 py-5 sm:px-6">
        <div className="mx-auto max-w-4xl flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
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

      <main className="flex-1 mx-auto w-full max-w-4xl px-4 py-8 sm:px-6">
        <section
          aria-label="System status"
          className="rounded-lg border border-slate-800 bg-slate-900 p-5 sm:p-6"
        >
          <p className="text-base text-slate-200 leading-relaxed">
            System scaffold ready. Waiting for triage modules.
          </p>
        </section>
      </main>
    </div>
  );
}
