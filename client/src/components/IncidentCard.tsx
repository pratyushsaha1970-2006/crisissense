import { useState, type FormEvent } from "react";
import type { ExtractedReport, TraceEntry, VulnerableGroup } from "../../../server/src/triage/schema.js";
import type { EditPatch, QueueItem } from "../state/queueReducer.js";

type UrgencyLevel = ExtractedReport["urgency"];
type ResourceType = ExtractedReport["resourcesNeeded"][number];
type LanguageType = ExtractedReport["language"];

const VULNERABLE_GROUP_LABELS: Record<VulnerableGroup, string> = {
  elderly: "Elderly",
  child: "Child",
  pregnant: "Pregnant",
  medical_dependency: "Medical dependency",
  disability: "Disability"
};

const URGENCY_OPTIONS: readonly UrgencyLevel[] = ["critical", "high", "medium", "low"];

const RESOURCE_LABELS: Record<ResourceType, string> = {
  rescue_boat: "Rescue boat",
  ambulance: "Ambulance",
  medical_team: "Medical team",
  fire_service: "Fire service",
  evacuation: "Evacuation",
  food: "Food",
  drinking_water: "Drinking water",
  shelter: "Shelter",
  power_restoration: "Power restoration",
  police: "Police",
  other: "Other"
};

const LANGUAGE_LABELS: Record<LanguageType, string> = {
  english: "English",
  hindi: "Hindi",
  bengali: "Bengali",
  code_mixed: "Code-mixed",
  other: "Other"
};

function formatTraceEntry(entry: TraceEntry): string {
  const sourceLabel =
    entry.source === "ai"
      ? entry.model
        ? `AI (${entry.model})`
        : "AI"
      : entry.source === "cache"
        ? "Cache"
        : "Rules";
  const parts = [`${entry.agent} ${entry.version}`, sourceLabel];
  if (entry.note) {
    parts.push(entry.note);
  }
  return parts.join(" · ");
}

const URGENCY_BADGE_STYLES: Record<
  UrgencyLevel,
  { label: string; classes: string; icon: "alert" | "warning" | "clock" | "info" }
> = {
  critical: {
    label: "CRITICAL",
    classes: "bg-red-700 text-white border-red-400",
    icon: "alert"
  },
  high: {
    label: "HIGH",
    classes: "bg-orange-200 text-orange-950 border-orange-500",
    icon: "warning"
  },
  medium: {
    label: "MEDIUM",
    classes: "bg-yellow-200 text-yellow-950 border-yellow-500",
    icon: "clock"
  },
  low: {
    label: "LOW",
    classes: "bg-slate-700 text-slate-100 border-slate-500",
    icon: "info"
  }
};

function UrgencyIcon({ type }: { type: "alert" | "warning" | "clock" | "info" }) {
  switch (type) {
    case "alert":
      return (
        <svg className="h-4 w-4 shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path
            fillRule="evenodd"
            d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l6.518 11.591c.75 1.334-.213 2.98-1.742 2.98H3.48c-1.53 0-2.492-1.646-1.743-2.98L8.257 3.1zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-7a1 1 0 00-1 1v3a1 1 0 002 0V7a1 1 0 00-1-1z"
            clipRule="evenodd"
          />
        </svg>
      );
    case "warning":
      return (
        <svg className="h-4 w-4 shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path
            fillRule="evenodd"
            d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-11a1 1 0 10-2 0v4a1 1 0 102 0V7zm-1 7a1 1 0 100-2 1 1 0 000 2z"
            clipRule="evenodd"
          />
        </svg>
      );
    case "clock":
      return (
        <svg className="h-4 w-4 shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path
            fillRule="evenodd"
            d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-12a1 1 0 10-2 0v4a1 1 0 00.293.707l2.5 2.5a1 1 0 001.414-1.414L11 9.586V6z"
            clipRule="evenodd"
          />
        </svg>
      );
    case "info":
      return (
        <svg className="h-4 w-4 shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path
            fillRule="evenodd"
            d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z"
            clipRule="evenodd"
          />
        </svg>
      );
  }
}

export interface IncidentCardProps {
  item: QueueItem;
  mergedReports?: readonly QueueItem[];
  onConfirm: (id: string) => void;
  onEdit: (id: string, patch: EditPatch) => void;
  onReject: (id: string) => void;
  onUndoReject: (id: string) => void;
  onSplit?: (id: string) => void;
  onRetry?: (id: string, text: string) => void | Promise<void>;
  isRetrying?: boolean;
}

export function IncidentCard({
  item,
  mergedReports = [],
  onConfirm,
  onEdit,
  onReject,
  onUndoReject,
  onSplit,
  onRetry,
  isRetrying = false
}: IncidentCardProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [urgencyDraft, setUrgencyDraft] = useState<UrgencyLevel>(item.report.urgency);
  const [locationDraft, setLocationDraft] = useState(item.report.location ?? "");
  const [peopleDraft, setPeopleDraft] = useState(
    item.report.peopleCount !== null ? String(item.report.peopleCount) : ""
  );
  const [editError, setEditError] = useState<string | null>(null);

  const headingId = `incident-heading-${item.id}`;
  const urgencyBadge = URGENCY_BADGE_STYLES[item.report.urgency];
  const confidencePercent = Math.round(item.report.confidence * 100);
  const isRejected = item.operatorStatus === "Rejected";
  const evidenceQuotes = item.report.evidence
    .map((quote) => quote.trim())
    .filter((quote) => quote.length > 0);

  function openEditForm() {
    setUrgencyDraft(item.report.urgency);
    setLocationDraft(item.report.location ?? "");
    setPeopleDraft(item.report.peopleCount !== null ? String(item.report.peopleCount) : "");
    setEditError(null);
    setIsEditing(true);
  }

  function handleEditSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setEditError(null);

    const trimmedLocation = locationDraft.trim();
    if (trimmedLocation.length > 120) {
      setEditError("Location must be 120 characters or fewer.");
      return;
    }

    const trimmedPeople = peopleDraft.trim();
    let parsedPeople: number | null = null;
    if (trimmedPeople !== "") {
      if (!/^\d+$/.test(trimmedPeople)) {
        setEditError("People must be a whole number 0 or greater.");
        return;
      }
      const num = Number(trimmedPeople);
      if (!Number.isSafeInteger(num) || num < 0 || num > 100000) {
        setEditError("People must be a whole number between 0 and 100000.");
        return;
      }
      parsedPeople = num;
    }

    onEdit(item.id, {
      urgency: urgencyDraft,
      location: trimmedLocation === "" ? null : trimmedLocation,
      peopleCount: parsedPeople
    });
    setIsEditing(false);
  }

  return (
    <article
      aria-labelledby={headingId}
      className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-bold tracking-wide ${urgencyBadge.classes}`}
          >
            <UrgencyIcon type={urgencyBadge.icon} />
            <span>{urgencyBadge.label}</span>
          </span>

          <h3 id={headingId} className="text-sm font-semibold text-slate-100">
            Report {item.id}
          </h3>

          {item.needsVerification && (
            <span className="inline-flex items-center rounded-md border border-amber-400 bg-amber-300 px-2.5 py-1 text-xs font-bold text-slate-950">
              Needs human verification
            </span>
          )}

          {item.duplicates.length > 0 && (
            <span className="inline-flex items-center rounded-md border border-indigo-400/60 bg-indigo-950/70 px-2.5 py-1 text-xs font-bold text-indigo-100">
              {1 + item.duplicates.length} reports
            </span>
          )}
        </div>

        <span className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs font-medium text-slate-200">
          {item.operatorStatus}
        </span>
      </div>

      <p className="text-sm font-bold text-white leading-snug">
        Why: {item.report.reason}
      </p>

      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
        <div className="flex gap-1.5">
          <dt className="text-slate-400">Location:</dt>
          <dd className="text-slate-100">
            {item.report.location ? (
              <span>
                {item.report.location}
                {item.place ? ` (${item.place.name}${item.placeVerified ? ", verified" : ""})` : ""}
              </span>
            ) : (
              <span className="italic text-slate-300">Unknown</span>
            )}
          </dd>
        </div>

        <div className="flex gap-1.5">
          <dt className="text-slate-400">People:</dt>
          <dd className="text-slate-100">
            {item.report.peopleCount !== null ? item.report.peopleCount : "Unknown"}
          </dd>
        </div>

        <div className="flex gap-1.5 sm:col-span-2">
          <dt className="text-slate-400">Injuries:</dt>
          <dd className="text-slate-100">
            {item.report.injuries.length > 0 ? item.report.injuries.join(", ") : "None reported"}
          </dd>
        </div>

        <div className="flex gap-1.5">
          <dt className="text-slate-400">Language:</dt>
          <dd className="text-slate-100">{LANGUAGE_LABELS[item.report.language]}</dd>
        </div>

        <div className="flex gap-1.5">
          <dt className="text-slate-400">Confidence:</dt>
          <dd className="text-slate-100">{confidencePercent}%</dd>
        </div>

        <div className="flex gap-1.5">
          <dt className="text-slate-400">Priority score:</dt>
          <dd className="text-slate-100">{item.priorityScore}/100</dd>
        </div>

        <div className="flex gap-1.5">
          <dt className="text-slate-400">Respond within:</dt>
          <dd className="text-slate-100">{item.responseTarget}</dd>
        </div>
      </dl>

      <div className="space-y-1.5">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-300">
          Suggested resources (not dispatched)
        </p>
        {item.report.resourcesNeeded.length > 0 ? (
          <ul className="flex flex-wrap gap-1.5">
            {item.report.resourcesNeeded.map((resource) => (
              <li
                key={resource}
                className="rounded-md border border-sky-500/40 bg-sky-950/70 px-2.5 py-1 text-xs font-medium text-sky-100"
              >
                {RESOURCE_LABELS[resource]}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-slate-400">None suggested</p>
        )}
      </div>

      {item.suggestions.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-300">
            Suggested teams (not dispatched)
          </p>
          <ul className="space-y-1.5">
            {item.suggestions.map((suggestion) => (
              <li
                key={suggestion.unitId}
                className="rounded-lg border border-teal-500/40 bg-teal-950/40 px-3 py-2 text-xs"
              >
                <span className="font-semibold text-teal-100">{suggestion.label}</span>
                <span className="text-slate-300"> — {suggestion.rationale}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {item.duplicates.length > 0 && (
        <details className="rounded-lg border border-indigo-500/40 bg-indigo-950/30 px-3 py-2 text-sm">
          <summary className="cursor-pointer font-medium text-indigo-100 py-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400">
            Merged reports ({1 + item.duplicates.length} reports)
          </summary>
          <div className="mt-2 space-y-2 border-t border-indigo-500/30 pt-2 text-xs text-slate-200">
            {item.mergeReason && (
              <p className="font-semibold text-indigo-200">Merge reason: {item.mergeReason}</p>
            )}
            <ul className="list-disc pl-5 space-y-1">
              {mergedReports.map((merged) => (
                <li key={merged.id}>
                  <span className="font-semibold">{merged.id}:</span> {merged.originalText}
                </li>
              ))}
            </ul>
            {onSplit && (
              <button
                type="button"
                aria-label={`Split merged reports from ${item.id}`}
                onClick={() => onSplit(item.id)}
                className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-md border border-indigo-400/60 bg-indigo-900/70 px-3 py-1.5 text-xs font-semibold text-indigo-100 hover:bg-indigo-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
              >
                Split
              </button>
            )}
          </div>
        </details>
      )}

      {item.vulnerableGroups.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-300">
            Vulnerable groups
          </p>
          <ul className="flex flex-wrap gap-1.5">
            {item.vulnerableGroups.map((group) => (
              <li
                key={group}
                className="rounded-md border border-purple-400/50 bg-purple-950/70 px-2.5 py-1 text-xs font-medium text-purple-100"
              >
                {VULNERABLE_GROUP_LABELS[group]}
              </li>
            ))}
          </ul>
        </div>
      )}

      {item.relatedTo && item.relatedTo.length > 0 && (
        <div className="rounded-lg border border-indigo-400/50 bg-indigo-950/50 px-3 py-2 text-xs text-indigo-100">
          Possibly related to {item.relatedTo.join(", ")}, not merged
          {item.relatedReason ? `: ${item.relatedReason}` : ""}
        </div>
      )}

      {item.needsVerification && item.verificationReasons.length > 0 && (
        <div className="rounded-lg border border-amber-500/50 bg-amber-950/40 p-3 space-y-1">
          <p className="text-xs font-semibold text-amber-200">Verification reasons:</p>
          <ul className="list-disc pl-5 text-xs text-amber-100 space-y-0.5">
            {item.verificationReasons.map((reason, index) => (
              <li key={`${item.id}-reason-${index}`}>{reason}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300 pt-1">
        <span>
          {item.source === "ai"
            ? "AI · extractor.v1"
            : "Rule-based estimate · AI unavailable"}
        </span>
      </div>

      {item.trace.length > 0 && (
        <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 space-y-1">
          <p className="text-xs font-semibold text-slate-300">Decision trail</p>
          <ul className="space-y-0.5 text-xs text-slate-300">
            {item.trace.map((entry, index) => (
              <li key={`${item.id}-trace-${index}`}>{formatTraceEntry(entry)}</li>
            ))}
          </ul>
        </div>
      )}

      <details className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-sm">
        <summary className="cursor-pointer font-medium text-slate-200 py-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400">
          Original message
        </summary>
        <div className="mt-2 space-y-2 border-t border-slate-800 pt-2 text-xs text-slate-200">
          <p className="whitespace-pre-wrap break-words">{item.originalText}</p>
          <div>
            <p className="font-semibold text-slate-300 mb-1">Evidence quotes:</p>
            {evidenceQuotes.length > 0 ? (
              <ul className="list-disc pl-5 space-y-0.5 text-slate-300">
                {evidenceQuotes.map((quote, idx) => (
                  <li key={`${item.id}-ev-${idx}`}>{quote}</li>
                ))}
              </ul>
            ) : (
              <p className="text-slate-400">None</p>
            )}
          </div>
        </div>
      </details>

      {isEditing && (
        <form
          onSubmit={handleEditSubmit}
          noValidate
          className="rounded-lg border border-sky-500/50 bg-slate-950 p-3 space-y-3"
        >
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label
                htmlFor={`edit-urgency-${item.id}`}
                className="block text-xs font-medium text-slate-200 mb-1"
              >
                Urgency
              </label>
              <select
                id={`edit-urgency-${item.id}`}
                value={urgencyDraft}
                onChange={(e) => setUrgencyDraft(e.target.value as UrgencyLevel)}
                className="min-h-11 w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 text-sm text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
              >
                {URGENCY_OPTIONS.map((level) => (
                  <option key={level} value={level}>
                    {level}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor={`edit-location-${item.id}`}
                className="block text-xs font-medium text-slate-200 mb-1"
              >
                Location (empty = Unknown)
              </label>
              <input
                id={`edit-location-${item.id}`}
                type="text"
                value={locationDraft}
                onChange={(e) => setLocationDraft(e.target.value)}
                className="min-h-11 w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 text-sm text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
              />
            </div>

            <div>
              <label
                htmlFor={`edit-people-${item.id}`}
                className="block text-xs font-medium text-slate-200 mb-1"
              >
                People (empty = Unknown)
              </label>
              <input
                id={`edit-people-${item.id}`}
                type="number"
                min={0}
                step={1}
                value={peopleDraft}
                onChange={(e) => setPeopleDraft(e.target.value)}
                className="min-h-11 w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 text-sm text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
              />
            </div>
          </div>

          {editError && (
            <p role="alert" className="text-xs font-medium text-rose-300">
              {editError}
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-md bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300"
            >
              Save
            </button>
            <button
              type="button"
              onClick={() => {
                setIsEditing(false);
                setEditError(null);
              }}
              className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-md border border-slate-600 bg-slate-800 px-4 py-2 text-sm font-medium text-slate-100 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="flex flex-wrap gap-2 pt-1">
        {!isRejected ? (
          <>
            <button
              type="button"
              aria-label={`Confirm report ${item.id}`}
              onClick={() => onConfirm(item.id)}
              className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg border border-emerald-500/60 bg-emerald-900/70 px-3.5 py-2 text-sm font-semibold text-emerald-100 hover:bg-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-300"
            >
              Confirm
            </button>
            <button
              type="button"
              aria-label={`Edit report ${item.id}`}
              onClick={openEditForm}
              className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg border border-slate-600 bg-slate-800 px-3.5 py-2 text-sm font-semibold text-slate-100 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
            >
              Edit
            </button>
            <button
              type="button"
              aria-label={`Reject report ${item.id}`}
              onClick={() => onReject(item.id)}
              className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg border border-rose-500/60 bg-rose-950/70 px-3.5 py-2 text-sm font-semibold text-rose-100 hover:bg-rose-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-300"
            >
              Reject
            </button>
            {item.source === "fallback" && (
              <button
                type="button"
                aria-label={`Retry report ${item.id} with AI`}
                disabled={isRetrying}
                onClick={() => {
                  if (onRetry) {
                    void onRetry(item.id, item.originalText);
                  }
                }}
                className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg border border-amber-500/60 bg-amber-950/70 px-3.5 py-2 text-sm font-semibold text-amber-100 hover:bg-amber-900 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300"
              >
                {isRetrying ? "Retrying…" : "Retry with AI"}
              </button>
            )}
          </>
        ) : (
          <button
            type="button"
            aria-label={`Undo reject report ${item.id}`}
            onClick={() => onUndoReject(item.id)}
            className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg border border-slate-600 bg-slate-800 px-3.5 py-2 text-sm font-semibold text-slate-100 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
          >
            Undo reject
          </button>
        )}
      </div>
    </article>
  );
}
