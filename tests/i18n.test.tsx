// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { en, type TranslationKey } from "../client/src/i18n/strings.en.js";
import { hi } from "../client/src/i18n/strings.hi.js";
import { bn } from "../client/src/i18n/strings.bn.js";
import { LANGUAGE_STORAGE_KEY, LanguageProvider, useT } from "../client/src/i18n/i18n.js";

function extractPlaceholders(text: string): string[] {
  const matches = text.match(/\{([a-zA-Z0-9_]+)\}/g) ?? [];
  return [...new Set(matches)].sort();
}

function Probe() {
  const { lang, setLang, t } = useT();
  return (
    <div>
      <span data-testid="lang">{lang}</span>
      <span data-testid="tab">{t("nav.tab.triage")}</span>
      <span data-testid="count">{t("intake.count", { count: 4 })}</span>
      <button type="button" onClick={() => setLang("bn")}>
        switch-bn
      </button>
      <button type="button" onClick={() => setLang("hi")}>
        switch-hi
      </button>
      <button type="button" onClick={() => setLang("en")}>
        switch-en
      </button>
    </div>
  );
}

describe("i18n dictionaries and LanguageProvider", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.lang = "en";
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("keeps identical key sets across en, hi, and bn", () => {
    const enKeys = Object.keys(en).sort();
    const hiKeys = Object.keys(hi).sort();
    const bnKeys = Object.keys(bn).sort();

    expect(hiKeys).toEqual(enKeys);
    expect(bnKeys).toEqual(enKeys);
  });

  it("has non-empty translations and matching {placeholders} across all languages", () => {
    const keys = Object.keys(en) as TranslationKey[];
    for (const key of keys) {
      const enVal = en[key];
      const hiVal = hi[key];
      const bnVal = bn[key];

      expect(typeof enVal).toBe("string");
      expect(enVal.trim().length, `en["${key}"] should be non-empty`).toBeGreaterThan(0);
      expect(hiVal.trim().length, `hi["${key}"] should be non-empty`).toBeGreaterThan(0);
      expect(bnVal.trim().length, `bn["${key}"] should be non-empty`).toBeGreaterThan(0);

      const expectedVars = extractPlaceholders(enVal);
      expect(extractPlaceholders(hiVal), `hi placeholders for "${key}"`).toEqual(expectedVars);
      expect(extractPlaceholders(bnVal), `bn placeholders for "${key}"`).toEqual(expectedVars);
    }
  });

  it("falls back to en when localStorage holds an unknown language code", () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, "fr");
    render(
      <LanguageProvider>
        <Probe />
      </LanguageProvider>
    );

    expect(screen.getByTestId("lang").textContent).toBe("en");
    expect(document.documentElement.lang).toBe("en");
    expect(screen.getByTestId("tab").textContent).toBe(en["nav.tab.triage"]);
  });

  it("restores saved language, updates document.documentElement.lang, and interpolates vars", () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, "hi");
    render(
      <LanguageProvider>
        <Probe />
      </LanguageProvider>
    );

    expect(screen.getByTestId("lang").textContent).toBe("hi");
    expect(document.documentElement.lang).toBe("hi");
    expect(screen.getByTestId("tab").textContent).toBe(hi["nav.tab.triage"]);

    fireEvent.click(screen.getByText("switch-bn"));
    expect(screen.getByTestId("lang").textContent).toBe("bn");
    expect(document.documentElement.lang).toBe("bn");
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("bn");
    expect(screen.getByTestId("tab").textContent).toBe(bn["nav.tab.triage"]);
    expect(screen.getByTestId("count").textContent).toContain("4");
  });
});
