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

const BENGALI_CHAR_RE = /[\u0980-\u09FF]/;
const LATIN_WORD_RE = /^[a-z\s]+$/i;
// Keep glued romanized case endings (-e, -te, -er, -r) restricted to aliases strictly longer
// than 5 letters so 5-letter aliases like "moyna" do not false-match words like "Moynar".
const MIN_LATIN_GLUED_SUFFIX_LENGTH = 6;
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildAliasPattern(alias: string): RegExp {
  const escaped = escapeRegExp(alias);
  let suffixGroup = "";
  if (BENGALI_CHAR_RE.test(alias)) {
    suffixGroup = "(?:তে|ের|এর|ে|র|এ)?";
  } else if (LATIN_WORD_RE.test(alias) && alias.length >= MIN_LATIN_GLUED_SUFFIX_LENGTH) {
    suffixGroup = "(?:te|er|e|r)?";
  }
  return new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}])(${escaped})${suffixGroup}(?![\\p{L}\\p{M}\\p{N}])`,
    "iu"
  );
}

function resolveKnowledgePath(filename: string): string {
  const fromCwd = path.join(process.cwd(), "server", "src", "knowledge", filename);
  if (fs.existsSync(fromCwd)) {
    return fromCwd;
  }
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  return path.join(__dirname, filename);
}

export interface PlacesCatalog {
  version: string;
  places: PlaceMatch[];
}

let cachedCompiledAliases: CompiledAlias[] | null = null;
let cachedCatalog: PlacesCatalog | null = null;

function loadGazetteerData(): { aliases: readonly CompiledAlias[]; catalog: PlacesCatalog } {
  if (cachedCompiledAliases !== null && cachedCatalog !== null) {
    return { aliases: cachedCompiledAliases, catalog: cachedCatalog };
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
      const pattern = buildAliasPattern(alias);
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
  cachedCatalog = {
    version: validated.version,
    places: validated.places.map((p) => ({
      key: p.key,
      name: p.name,
      lat: p.lat,
      lng: p.lng
    }))
  };
  return { aliases: cachedCompiledAliases, catalog: cachedCatalog };
}

function getCompiledAliases(): readonly CompiledAlias[] {
  return loadGazetteerData().aliases;
}

export function getPlacesCatalog(): PlacesCatalog {
  return loadGazetteerData().catalog;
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

/**
 * Finds the best-matching gazetteer alias in free text using the same whole-word,
 * longest-alias-wins rules as `matchPlace`, returning the substring exactly as written
 * (original case and script) or `null`.
 */
export function findPlaceInText(text: string): string | null {
  const nfcText = text.normalize("NFC");
  if (nfcText.trim().length === 0) {
    return null;
  }

  const aliases = getCompiledAliases();
  for (const entry of aliases) {
    const match = entry.pattern.exec(nfcText);
    if (match?.[1]) {
      return match[1];
    }
  }

  return null;
}
