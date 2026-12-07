// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import App from "../client/src/App.js";
import { en } from "../client/src/i18n/strings.en.js";
import { bn } from "../client/src/i18n/strings.bn.js";
import { LANGUAGE_STORAGE_KEY } from "../client/src/i18n/i18n.js";

describe("LanguageSwitch integration", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.lang = "en";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ status: "ok", service: "crisissense" })
      }))
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("switches UI strings to Bengali while keeping the English disclaimer line, and restores English", async () => {
    render(<App />);

    const select = screen.getByLabelText(en["app.languageLabel"]) as HTMLSelectElement;
    expect(select.value).toBe("en");

    fireEvent.change(select, { target: { value: "bn" } });

    expect(document.documentElement.lang).toBe("bn");
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("bn");

    expect(screen.getByRole("tab", { name: bn["nav.tab.triage"] })).toBeTruthy();
    expect(screen.getByRole("tab", { name: bn["nav.tab.simulate"] })).toBeTruthy();
    expect(screen.getByRole("tab", { name: bn["nav.tab.trust"] })).toBeTruthy();

    const disclaimer = screen.getByRole("note");
    expect(disclaimer.className).toContain("sticky");
    expect(disclaimer.className).toContain("top-0");
    expect(disclaimer.className).toContain("z-50");
    expect(disclaimer.textContent).toContain(bn["disclaimer.banner"]);
    expect(disclaimer.textContent).toContain(en["disclaimer.banner"]);

    // Disclaimer remains sticky and visible with both lines across all tabs
    fireEvent.click(screen.getByRole("tab", { name: bn["nav.tab.trust"] }));
    const disclaimerOnTrust = screen.getByRole("note");
    expect(disclaimerOnTrust.textContent).toContain(bn["disclaimer.banner"]);
    expect(disclaimerOnTrust.textContent).toContain(en["disclaimer.banner"]);

    fireEvent.change(select, { target: { value: "en" } });

    expect(document.documentElement.lang).toBe("en");
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");
    expect(screen.getByRole("tab", { name: en["nav.tab.triage"] })).toBeTruthy();
    expect(screen.getByRole("tab", { name: en["nav.tab.simulate"] })).toBeTruthy();
    expect(screen.getByRole("tab", { name: en["nav.tab.trust"] })).toBeTruthy();
  });
});
