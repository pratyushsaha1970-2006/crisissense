import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const UnitSchema = z
  .object({
    unitId: z.string().min(1),
    label: z.string().min(1),
    capabilities: z.array(z.string().min(1)).min(1)
  })
  .strict();

const UnitsCatalogSchema = z
  .object({
    version: z.string().min(1),
    units: z.array(UnitSchema).min(1)
  })
  .strict();

export type CatalogUnit = z.infer<typeof UnitSchema>;

function resolveKnowledgePath(filename: string): string {
  const fromCwd = path.join(process.cwd(), "server", "src", "knowledge", filename);
  if (fs.existsSync(fromCwd)) {
    return fromCwd;
  }
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  return path.join(__dirname, filename);
}

let cachedCatalog: readonly CatalogUnit[] | null = null;

export function getUnitsCatalog(): readonly CatalogUnit[] {
  if (cachedCatalog !== null) {
    return cachedCatalog;
  }

  const filePath = resolveKnowledgePath("units.v1.json");
  const raw = fs.readFileSync(filePath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  const validated = UnitsCatalogSchema.parse(parsed);
  cachedCatalog = validated.units;
  return cachedCatalog;
}

export function getUnitMap(): ReadonlyMap<string, CatalogUnit> {
  return new Map(getUnitsCatalog().map((unit) => [unit.unitId, unit]));
}
