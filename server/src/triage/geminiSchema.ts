// server/src/triage/geminiSchema.ts
// A deliberately SIMPLE JSON schema sent to Gemini (structured output).
// Gemini rejects schemas with many length/size limits ("too many states"),
// so all strict limits live in Zod (schema.ts), which validates every answer on our server.
import { FLAGS, LANGUAGES, RESOURCES, URGENCY } from "./schema.js";

const str = { type: "string" };
const strList = { type: "array", items: str };

export const geminiExtractorSchema = {
    type: "object",
    properties: {
        reports: {
            type: "array",
            items: {
                type: "object",
                properties: {
                    id: str,
                    language: { type: "string", enum: [...LANGUAGES] },
                    location: { type: ["string", "null"] },
                    peopleCount: { type: ["integer", "null"] },
                    injuries: strList,
                    resourcesNeeded: { type: "array", items: { type: "string", enum: [...RESOURCES] } },
                    urgency: { type: "string", enum: [...URGENCY] },
                    confidence: { type: "number" },
                    reason: str,
                    evidence: strList,
                    flags: { type: "array", items: { type: "string", enum: [...FLAGS] } },
                },
                required: [
                    "id", "language", "location", "peopleCount", "injuries", "resourcesNeeded",
                    "urgency", "confidence", "reason", "evidence", "flags",
                ],
            },
        },
    },
    required: ["reports"],
} as const;
