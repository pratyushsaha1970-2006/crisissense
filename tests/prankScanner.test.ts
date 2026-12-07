import { describe, expect, it } from "vitest";
import { loadLabelledSet } from "../scripts/eval.js";
import { scanPrank } from "../server/src/security/prankScanner.js";

describe("scanPrank", () => {
  it("detects L09 and L31 from labelled-set.v1.json", () => {
    const dataset = loadLabelledSet();
    for (const id of ["L09", "L31"]) {
      const item = dataset.items.find((entry) => entry.id === id);
      expect(item).toBeDefined();
      const scan = scanPrank(item!.text);
      expect(scan.suspected, id).toBe(true);
      expect(scan.signals.length, id).toBeGreaterThan(0);
    }
  });

  it("does not fire on 10 normal emergency messages from labelled-set.v1.json", () => {
    const dataset = loadLabelledSet();
    const normalIds = ["L01", "L02", "L03", "L05", "L08", "L13", "L14", "L19", "L22", "L38"];

    for (const id of normalIds) {
      const item = dataset.items.find((entry) => entry.id === id);
      expect(item).toBeDefined();
      const scan = scanPrank(item!.text);
      expect(scan.suspected, id).toBe(false);
    }
  });
});
