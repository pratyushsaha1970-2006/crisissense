import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function collectFiles(dir: string): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(fullPath));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }

  return files;
}

describe("client security scan", () => {
  it("never uses dangerouslySetInnerHTML, .innerHTML, or eval in client/src", () => {
    const clientSrcDir = path.resolve(process.cwd(), "client/src");
    const files = collectFiles(clientSrcDir);
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      expect(content, `${file} contains dangerouslySetInnerHTML`).not.toContain(
        "dangerouslySetInnerHTML"
      );
      expect(content, `${file} contains .innerHTML`).not.toContain(".innerHTML");
      expect(content, `${file} contains eval(`).not.toMatch(/\beval\s*\(/);
    }
  });
});
