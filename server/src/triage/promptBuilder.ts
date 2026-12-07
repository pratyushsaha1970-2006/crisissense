import fs from "node:fs";
import path from "node:path";
import { FLAGS, LANGUAGES, RESOURCES, URGENCY } from "./schema.js";

const promptCache = new Map<string, string>();

export interface PromptMessageItem {
  id: string;
  text: string;
}

function buildExtractorAllowedValuesSection(): string {
  const exampleReport = {
    reports: [
      {
        id: "m1",
        language: "code_mixed",
        location: "near Haldia dock",
        peopleCount: 3,
        injuries: ["breathing problem"],
        resourcesNeeded: ["rescue_boat", "medical_team"],
        urgency: "critical",
        confidence: 0.9,
        reason: "Three people are trapped near Haldia dock with breathing difficulties.",
        evidence: ["near Haldia dock", "3 jon", "breathing problem"],
        flags: []
      }
    ]
  };

  return [
    "## Allowed values",
    `- language: ${LANGUAGES.join(", ")}`,
    `- urgency: ${URGENCY.join(", ")}`,
    `- resourcesNeeded: ${RESOURCES.join(", ")}`,
    `- flags: ${FLAGS.join(", ")}`,
    "",
    "Example response:",
    "```json",
    JSON.stringify(exampleReport, null, 2),
    "```"
  ].join("\n");
}

export function loadPrompt(name: string, version: number | string): string {
  const filename = `${name}.v${version}.md`;
  const cached = promptCache.get(filename);
  if (cached !== undefined) {
    return cached;
  }

  const promptPath = path.join(process.cwd(), "prompts", filename);
  const rawContent = fs.readFileSync(promptPath, "utf8");
  const content =
    name === "extractor"
      ? `${rawContent.trimEnd()}\n\n${buildExtractorAllowedValuesSection()}\n`
      : rawContent;
  promptCache.set(filename, content);
  return content;
}

function sanitizeTagText(text: string): string {
  return text.replace(/</g, "＜").replace(/>/g, "＞");
}

function sanitizeId(id: string): string {
  return id.replace(/[<>"&]/g, "");
}

export function buildUserContent(items: readonly PromptMessageItem[]): string {
  return items
    .map((item) => `<message id="${sanitizeId(item.id)}">${sanitizeTagText(item.text)}</message>`)
    .join("\n");
}
