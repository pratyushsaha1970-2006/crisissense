import type { DashboardStats } from "../state/queueReducer.js";

export interface DashboardStripProps {
  stats: DashboardStats;
}

export function DashboardStrip({ stats }: DashboardStripProps) {
  const { open, needsVerification, confirmed, rejected, mergedDuplicates, latestBatch } = stats;
  const batchText =
    latestBatch.total === 0
      ? "No batch yet"
      : `${latestBatch.aiResults} AI (${latestBatch.aiPercent}%) · ${latestBatch.fallbackResults} Backup (${latestBatch.backupPercent}%)`;

  return (
    <section
      aria-label="Live queue summary"
      className="rounded-xl border border-slate-800 bg-slate-900 p-4"
    >
      <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="rounded-lg border border-red-400/50 bg-red-950/50 px-3 py-2">
          <dt className="text-xs font-medium text-red-200">Critical (open)</dt>
          <dd className="text-lg font-bold text-red-50 tabular-nums">{open.critical}</dd>
        </div>

        <div className="rounded-lg border border-orange-400/50 bg-orange-950/50 px-3 py-2">
          <dt className="text-xs font-medium text-orange-200">High (open)</dt>
          <dd className="text-lg font-bold text-orange-50 tabular-nums">{open.high}</dd>
        </div>

        <div className="rounded-lg border border-yellow-400/50 bg-yellow-950/50 px-3 py-2">
          <dt className="text-xs font-medium text-yellow-200">Medium (open)</dt>
          <dd className="text-lg font-bold text-yellow-50 tabular-nums">{open.medium}</dd>
        </div>

        <div className="rounded-lg border border-slate-700 bg-slate-800/70 px-3 py-2">
          <dt className="text-xs font-medium text-slate-300">Low (open)</dt>
          <dd className="text-lg font-bold text-slate-100 tabular-nums">{open.low}</dd>
        </div>

        <div className="rounded-lg border border-amber-400/50 bg-amber-950/50 px-3 py-2">
          <dt className="text-xs font-medium text-amber-200">Needs verification</dt>
          <dd className="text-lg font-bold text-amber-50 tabular-nums">{needsVerification}</dd>
        </div>

        <div className="rounded-lg border border-emerald-400/40 bg-emerald-950/40 px-3 py-2">
          <dt className="text-xs font-medium text-emerald-200">Confirmed</dt>
          <dd className="text-lg font-bold text-emerald-50 tabular-nums">{confirmed}</dd>
        </div>

        <div className="rounded-lg border border-slate-700 bg-slate-800/70 px-3 py-2">
          <dt className="text-xs font-medium text-slate-300">Rejected</dt>
          <dd className="text-lg font-bold text-slate-100 tabular-nums">{rejected}</dd>
        </div>

        <div className="rounded-lg border border-slate-700 bg-slate-800/70 px-3 py-2">
          <dt className="text-xs font-medium text-slate-300">Merged duplicates</dt>
          <dd className="text-lg font-bold text-slate-100 tabular-nums">{mergedDuplicates}</dd>
        </div>

        <div className="col-span-2 lg:col-span-2 rounded-lg border border-slate-700 bg-slate-800/70 px-3 py-2">
          <dt className="text-xs font-medium text-slate-300">Latest batch (AI vs Backup)</dt>
          <dd className="text-sm font-semibold text-slate-100 mt-0.5">{batchText}</dd>
        </div>
      </dl>
    </section>
  );
}
