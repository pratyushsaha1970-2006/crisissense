import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const PlaceSchema = z
  .object({
    key: z.string().min(1),
    name: z.string().min(1),
    lat: z.number(),
    lng: z.number(),
    aliases: z.array(z.string().min(1)).min(1)
  })
  .strict();

const GazetteerFileSchema = z
  .object({
    version: z.string().min(1),
    notes: z.string().optional(),
    places: z.array(PlaceSchema).min(1)
  })
  .strict();

export type GazetteerPlace = z.infer<typeof PlaceSchema>;

export interface PlaceMatch {
  key: string;
  name: string;
  lat: number;
  lng: number;
}

interface CompiledAlias {
  place: GazetteerPlace;
  aliasLength: number;
  pattern: RegExp;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function resolveKnowledgePath(filename: string): string {
  const fromCwd = path.join(process.cwd(), "server", "src", "knowledge", filename);
  if (fs.existsSync(fromCwd)) {
    return fromCwd;
  }
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  return path.join(__dirname, filename);
}

let cachedCompiledAliases: CompiledAlias[] | null = null;

function getCompiledAliases(): readonly CompiledAlias[] {
  if (cachedCompiledAliases !== null) {
    return cachedCompiledAliases;
  }

  const filePath = resolveKnowledgePath("gazetteer.v1.json");
  const raw = fs.readFileSync(filePath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  const validated = GazetteerFileSchema.parse(parsed);

  const aliases: CompiledAlias[] = [];
  for (const place of validated.places) {
    for (const rawAlias of place.aliases) {
      const alias = rawAlias.normalize("NFC").trim().toLowerCase();
      if (alias.length === 0) continue;
      const pattern = new RegExp(
        `(?<![\\p{L}\\p{M}\\p{N}])${escapeRegExp(alias)}(?![\\p{L}\\p{M}\\p{N}])`,
        "iu"
      );
      aliases.push({
        place,
        aliasLength: alias.length,
        pattern
      });
    }
  }

  // Longer/more specific aliases win; tie-break by longer canonical place name.
  aliases.sort((a, b) => {
    if (b.aliasLength !== a.aliasLength) {
      return b.aliasLength - a.aliasLength;
    }
    return b.place.name.length - a.place.name.length;
  });

  cachedCompiledAliases = aliases;
  return cachedCompiledAliases;
}

export function matchPlace(locationText: string | null): PlaceMatch | null {
  if (locationText === null) {
    return null;
  }
  const normalized = locationText.normalize("NFC").trim().toLowerCase();
  if (normalized.length === 0) {
    return null;
  }

  const aliases = getCompiledAliases();
  for (const entry of aliases) {
    if (entry.pattern.test(normalized)) {
      return {
        key: entry.place.key,
        name: entry.place.name,
        lat: entry.place.lat,
        lng: entry.place.lng
      };
    }
  }

  return null;
}
