import { useEffect, useReducer, useRef } from "react";
import type { KnownIncident, TriageResult } from "../../../server/src/triage/schema.js";
import { NIGHT_SHIFT, formatSimTime, type NightShiftWave } from "../data/nightShift.js";
import type { QueueItem, TriageMeta } from "../state/queueReducer.js";
import {
  INITIAL_SIM_STATE,
  getDueWave,
  simReducer,
  type SimSpeed
} from "../state/simReducer.js";

const TICK_INTERVAL_MS = 250;
const RETRY_DELAY_MS = 10_000;
const SPEED_OPTIONS: readonly SimSpeed[] = [1, 5, 20];

interface TriageApiResponse {
  results: TriageResult[];
  meta: TriageMeta;
}

export interface SimulateNightPanelProps {
  onAppendWave: (wave: number, results: readonly TriageResult[], meta: TriageMeta) => void;
  existingItems?: readonly QueueItem[];
}

function selectKnownIncidents(items: readonly QueueItem[]): KnownIncident[] {
  return items
    .filter((item) => item.operatorStatus !== "Rejected" && item.duplicateOf === null)
    .slice(-20)
    .map((item) => ({
      id: item.id,
      text: item.originalText
    }));
}

async function fetchWaveTriage(
  wave: NightShiftWave,
  knownIncidents: readonly KnownIncident[]
): Promise<TriageApiResponse> {
  const response = await fetch("/api/triage", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      messages: wave.events.map((ev) => ev.text),
      ...(knownIncidents.length > 0 ? { knownIncidents } : {})
    })
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  return (await response.json()) as TriageApiResponse;
}

export function SimulateNightPanel({
  onAppendWave,
  existingItems = []
}: SimulateNightPanelProps) {
  const [state, dispatch] = useReducer(simReducer, INITIAL_SIM_STATE);
  const runEpochRef = useRef(0);
  const retryTimerRef = useRef<number | null>(null);
  const onAppendWaveRef = useRef(onAppendWave);
  onAppendWaveRef.current = onAppendWave;
  const knownIncidentsRef = useRef<KnownIncident[]>([]);
  knownIncidentsRef.current = selectKnownIncidents(existingItems);

  // Clean up timers on unmount
  useEffect(() => {
    return () => {
      runEpochRef.current += 1;
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, []);

  // Single 250 ms simulation clock interval while playing
  useEffect(() => {
    if (state.status !== "playing") {
      return;
    }
    const timerId = window.setInterval(() => {
      dispatch({ type: "tick", elapsedRealMs: TICK_INTERVAL_MS });
    }, TICK_INTERVAL_MS);
    return () => {
      window.clearInterval(timerId);
    };
  }, [state.status]);

  // Trigger at most one due wave at a time; retry once after 10 s on failure
  const dueWave = getDueWave(state);
  useEffect(() => {
    if (!dueWave) {
      return;
    }

    const wave = dueWave;
    const epoch = runEpochRef.current;
    const knownForWave = knownIncidentsRef.current;
    dispatch({ type: "waveSent", wave: wave.wave });

    async function runWave() {
      try {
        const data = await fetchWaveTriage(wave, knownForWave);
        if (runEpochRef.current !== epoch) return;
        onAppendWaveRef.current(wave.wave, data.results, data.meta);
        dispatch({ type: "waveDone", wave: wave.wave, ok: true, mode: data.meta.mode });
      } catch {
        if (runEpochRef.current !== epoch) return;
        dispatch({ type: "waveRetry", wave: wave.wave });

        await new Promise<void>((resolve) => {
          retryTimerRef.current = window.setTimeout(() => {
            retryTimerRef.current = null;
            resolve();
          }, RETRY_DELAY_MS);
        });

        if (runEpochRef.current !== epoch) return;
        try {
          const retryData = await fetchWaveTriage(wave, knownForWave);
          if (runEpochRef.current !== epoch) return;
          onAppendWaveRef.current(wave.wave, retryData.results, retryData.meta);
          dispatch({
            type: "waveDone",
            wave: wave.wave,
            ok: true,
            mode: retryData.meta.mode
          });
        } catch {
          if (runEpochRef.current !== epoch) return;
          dispatch({ type: "waveDone", wave: wave.wave, ok: false, mode: "error" });
        }
      }
    }

    void runWave();
  }, [dueWave]);

  function handleReset() {
    runEpochRef.current += 1;
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    dispatch({ type: "reset" });
  }

  const clockDisplay = formatSimTime(state.simMinute);
  const completedWaves =
    state.inFlight !== null ? state.nextWave - 2 : state.nextWave - 1;
  const latestLog = state.log[state.log.length - 1];
  const waveAnnouncement = latestLog
    ? `${latestLog.at} — ${latestLog.text}`
    : state.status === "done"
      ? `Night shift replay complete at ${clockDisplay}.`
      : "Ready to start night shift replay.";

  return (
    <div className="space-y-4">
      <section
        aria-label="Night shift simulation controls"
        className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-5 space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-white">{NIGHT_SHIFT.title}</h2>
            <p className="text-xs sm:text-sm text-slate-300 mt-1">
              6 waves · {Math.max(0, completedWaves)} / {NIGHT_SHIFT.waves.length} waves completed
            </p>
          </div>
          <div className="rounded-lg border border-sky-400/50 bg-sky-950/60 px-3 py-2 text-right">
            <p className="text-sm sm:text-base font-bold text-sky-100 tabular-nums">
              Simulated time {clockDisplay}
            </p>
            <p className="text-xs text-sky-200 capitalize">{state.status}</p>
          </div>
        </div>

        <p aria-live="polite" aria-atomic="true" className="text-xs text-slate-300">
          {waveAnnouncement}
        </p>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={state.status === "playing" || state.status === "done"}
            onClick={() => dispatch({ type: "play" })}
            className="min-h-[44px] rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-sky-300 motion-reduce:transition-none"
          >
            Play
          </button>

          <button
            type="button"
            disabled={state.status !== "playing"}
            onClick={() => dispatch({ type: "pause" })}
            className="min-h-[44px] rounded-lg border border-slate-600 bg-slate-800 px-4 py-2 text-sm font-semibold text-slate-100 hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-sky-300 motion-reduce:transition-none"
          >
            Pause
          </button>

          <button
            type="button"
            disabled={state.status === "idle" && state.simMinute === 0 && state.log.length === 0}
            onClick={handleReset}
            className="min-h-[44px] rounded-lg border border-slate-600 bg-slate-800 px-4 py-2 text-sm font-semibold text-slate-100 hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-sky-300 motion-reduce:transition-none"
          >
            Reset
          </button>
        </div>

        <div className="space-y-1.5">
          <span className="block text-xs font-medium text-slate-300">Playback speed</span>
          <div role="radiogroup" aria-label="Playback speed" className="flex flex-wrap gap-2">
            {SPEED_OPTIONS.map((speedOption) => {
              const checked = state.speed === speedOption;
              return (
                <button
                  key={speedOption}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  onClick={() => dispatch({ type: "setSpeed", speed: speedOption })}
                  className={`min-h-[44px] min-w-[52px] rounded-lg border px-3 py-2 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-sky-300 motion-reduce:transition-none ${
                    checked
                      ? "border-sky-400 bg-sky-500/20 text-sky-100"
                      : "border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700"
                  }`}
                >
                  {speedOption}x
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-slate-200">Wave event log</h3>
          {state.log.length === 0 ? (
            <p className="text-xs text-slate-400">
              Press Play to stream waves 1 through 6 into the live queue.
            </p>
          ) : (
            <ol className="space-y-1.5 text-xs sm:text-sm text-slate-200 max-h-64 overflow-y-auto pr-1">
              {state.log.map((entry, idx) => (
                <li
                  key={`${entry.at}-${idx}`}
                  className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2"
                >
                  <span className="font-mono text-sky-300 mr-2">{entry.at}</span>
                  <span>{entry.text}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>

      <p className="text-xs text-slate-300 px-1">{NIGHT_SHIFT.note}</p>
    </div>
  );
}
