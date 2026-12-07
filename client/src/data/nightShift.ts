import { z } from "zod";
import rawNightShift from "./night-shift.v1.json" with { type: "json" };

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * Converts a night-shift clock string (`"HH:MM"`) into elapsed simulation minutes
 * starting from `21:00` (`0`), treating `00:00`..`20:59` as the next calendar day.
 */
export function toSimMinutes(at: string): number {
  const match = TIME_RE.exec(at);
  if (!match) {
    throw new Error(`Invalid night-shift time format: "${at}" (expected HH:MM)`);
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours >= 21) {
    return (hours - 21) * 60 + minutes;
  }
  return (hours + 3) * 60 + minutes;
}

/** Formats elapsed simulation minutes (`0` = `21:00`) back to `"HH:MM"`. */
export function formatSimTime(simMinute: number): string {
  const clamped = Math.max(0, Math.floor(simMinute));
  const totalMinutes = (21 * 60 + clamped) % (24 * 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export const NightShiftEventSchema = z.object({
  id: z.string().min(1),
  at: z.string().regex(TIME_RE, "Expected HH:MM 24-hour clock string"),
  text: z.string().min(1).max(1000)
});

export const NightShiftWaveSchema = z.object({
  wave: z.number().int().min(1).max(6),
  label: z.string().min(1),
  events: z.array(NightShiftEventSchema).min(1).max(10)
});

export const NightShiftDatasetSchema = z
  .object({
    version: z.literal("night-shift.v1"),
    title: z.string().min(1),
    note: z.string().min(1),
    waves: z.array(NightShiftWaveSchema).length(6),
    expectedHighlights: z.object({
      duplicatePairs: z.array(z.tuple([z.string().min(1), z.string().min(1)])),
      crossWaveRelated: z.array(z.tuple([z.string().min(1), z.string().min(1)])),
      injection: z.array(z.string().min(1)),
      prank: z.array(z.string().min(1)),
      unknownLocation: z.array(z.string().min(1)),
      vulnerable: z.array(z.string().min(1))
    })
  })
  .superRefine((data, ctx) => {
    const seenIds = new Set<string>();
    let prevMinute = -1;

    data.waves.forEach((wave, waveIndex) => {
      if (wave.wave !== waveIndex + 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Expected wave ${waveIndex + 1} at index ${waveIndex}, got ${wave.wave}`,
          path: ["waves", waveIndex, "wave"]
        });
      }

      wave.events.forEach((event, eventIndex) => {
        if (seenIds.has(event.id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Duplicate event id "${event.id}"`,
            path: ["waves", waveIndex, "events", eventIndex, "id"]
          });
        }
        seenIds.add(event.id);

        const simMinute = toSimMinutes(event.at);
        if (simMinute <= prevMinute) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Event "${event.id}" at ${event.at} (${simMinute}m) is not strictly after previous (${prevMinute}m)`,
            path: ["waves", waveIndex, "events", eventIndex, "at"]
          });
        }
        prevMinute = simMinute;
      });
    });
  });

export type NightShiftEvent = z.infer<typeof NightShiftEventSchema>;
export type NightShiftWave = z.infer<typeof NightShiftWaveSchema>;
export type NightShiftDataset = z.infer<typeof NightShiftDatasetSchema>;

/** Validated Purba Medinipur fictional night-shift replay dataset. */
export const NIGHT_SHIFT: NightShiftDataset = NightShiftDatasetSchema.parse(rawNightShift);
