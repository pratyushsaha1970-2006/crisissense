// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { VoiceInput } from "../client/src/components/VoiceInput.js";
import { IntakePanel } from "../client/src/components/IntakePanel.js";
import { LanguageProvider, LANGUAGE_STORAGE_KEY, useT } from "../client/src/i18n/i18n.js";
import { en } from "../client/src/i18n/strings.en.js";
import { hi } from "../client/src/i18n/strings.hi.js";
import { bn } from "../client/src/i18n/strings.bn.js";

interface MockSpeechResultEvent {
  resultIndex: number;
  results: {
    length: number;
    [idx: number]: {
      isFinal: boolean;
      length: number;
      0: { transcript: string };
    };
  };
}

class MockSpeechRecognition {
  static instances: MockSpeechRecognition[] = [];

  lang = "";
  continuous = false;
  interimResults = false;
  onresult: ((event: MockSpeechResultEvent) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn();

  constructor() {
    MockSpeechRecognition.instances.push(this);
  }
}

function setMockSpeechRecognition(ctor: typeof MockSpeechRecognition | undefined) {
  const win = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  win.SpeechRecognition = ctor;
  win.webkitSpeechRecognition = undefined;
}

describe("VoiceInput component", () => {
  beforeEach(() => {
    MockSpeechRecognition.instances = [];
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    setMockSpeechRecognition(undefined);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("shows an unsupported note when SpeechRecognition is unavailable", () => {
    setMockSpeechRecognition(undefined);
    render(<VoiceInput onTranscript={vi.fn()} />);

    expect(screen.getByText(en["voice.unsupported"])).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("initializes speech locale to bn-IN when UI language is Bengali", () => {
    setMockSpeechRecognition(MockSpeechRecognition);
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, "bn");

    render(
      <LanguageProvider>
        <VoiceInput onTranscript={vi.fn()} />
      </LanguageProvider>
    );

    const button = screen.getByRole("button", { name: bn["voice.startButton"] });
    fireEvent.click(button);

    expect(MockSpeechRecognition.instances).toHaveLength(1);
    expect(MockSpeechRecognition.instances[0]!.lang).toBe("bn-IN");
    expect(MockSpeechRecognition.instances[0]!.start).toHaveBeenCalledTimes(1);
  });

  it("shows interim transcript in a live region and appends final text without submitting or calling fetch", () => {
    setMockSpeechRecognition(MockSpeechRecognition);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    render(<IntakePanel onTriageLoaded={vi.fn()} />);

    const textarea = screen.getByLabelText(en["intake.label"]) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Existing report" } });

    const micButton = screen.getByRole("button", { name: en["voice.startButton"] });
    fireEvent.click(micButton);

    const rec = MockSpeechRecognition.instances[0]!;
    expect(rec.interimResults).toBe(true);
    expect(micButton.getAttribute("aria-pressed")).toBe("true");

    act(() => {
      rec.onresult?.({
        resultIndex: 0,
        results: {
          length: 1,
          0: { isFinal: false, length: 1, 0: { transcript: "water rising" } }
        }
      });
    });

    expect(screen.getByText(/Hearing:\s*water rising/i)).toBeTruthy();

    act(() => {
      rec.onresult?.({
        resultIndex: 0,
        results: {
          length: 1,
          0: { isFinal: true, length: 1, 0: { transcript: "Water rising near Contai" } }
        }
      });
    });

    expect(textarea.value).toBe("Existing report\nWater rising near Contai");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("stops recognition when Escape is pressed, on not-allowed error, and on unmount", () => {
    setMockSpeechRecognition(MockSpeechRecognition);
    const { unmount } = render(<VoiceInput onTranscript={vi.fn()} />);

    const startBtn = screen.getByRole("button", { name: en["voice.startButton"] });
    fireEvent.click(startBtn);
    const first = MockSpeechRecognition.instances[0]!;
    expect(startBtn.getAttribute("aria-pressed")).toBe("true");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(first.stop).toHaveBeenCalledTimes(1);
    expect(startBtn.getAttribute("aria-pressed")).toBe("false");

    // Trigger not-allowed error
    fireEvent.click(startBtn);
    const second = MockSpeechRecognition.instances[1]!;
    act(() => {
      second.onerror?.({ error: "not-allowed" });
    });
    expect(screen.getByRole("alert").textContent).toContain(en["voice.error.notAllowed"]);
    expect(second.stop).toHaveBeenCalledTimes(1);
    expect(startBtn.getAttribute("aria-pressed")).toBe("false");

    // Unmount while listening calls stop()
    fireEvent.click(startBtn);
    const third = MockSpeechRecognition.instances[2]!;
    expect(startBtn.getAttribute("aria-pressed")).toBe("true");

    unmount();
    expect(third.stop).toHaveBeenCalledTimes(1);
  });

  it("shows blocked speech service message on network error or two quick empty ends in a row", () => {
    setMockSpeechRecognition(MockSpeechRecognition);
    render(<VoiceInput onTranscript={vi.fn()} />);

    const startBtn = screen.getByRole("button", { name: en["voice.startButton"] });

    // Network error
    fireEvent.click(startBtn);
    act(() => {
      MockSpeechRecognition.instances[0]!.onerror?.({ error: "network" });
    });
    expect(screen.getByRole("alert").textContent).toContain(
      "This browser blocks its speech service (Brave does this). Please use Chrome or Edge for voice input."
    );

    // Clear previous error by starting attempt 1 (quick empty end #1 -> no error yet)
    fireEvent.click(startBtn);
    act(() => {
      MockSpeechRecognition.instances[1]!.onend?.();
    });
    expect(screen.queryByRole("alert")).toBeNull();

    // Attempt 2 (quick empty end #2 -> shows blocked service message)
    fireEvent.click(startBtn);
    act(() => {
      MockSpeechRecognition.instances[2]!.onend?.();
    });
    expect(screen.getByRole("alert").textContent).toContain(
      "This browser blocks its speech service (Brave does this). Please use Chrome or Edge for voice input."
    );
  });

  it("syncs voice language select with UI language changes until operator overrides by hand", () => {
    setMockSpeechRecognition(MockSpeechRecognition);

    function Harness() {
      const { setLang } = useT();
      return (
        <div>
          <button type="button" onClick={() => setLang("hi")}>
            ui-hi
          </button>
          <button type="button" onClick={() => setLang("bn")}>
            ui-bn
          </button>
          <button type="button" onClick={() => setLang("en")}>
            ui-en
          </button>
          <VoiceInput onTranscript={vi.fn()} />
        </div>
      );
    }

    render(
      <LanguageProvider>
        <Harness />
      </LanguageProvider>
    );

    const getSelect = (label: string) => screen.getByLabelText(label) as HTMLSelectElement;
    expect(getSelect(en["voice.langLabel"]).value).toBe("en-IN");

    // Follows UI language changes: en -> hi -> bn
    fireEvent.click(screen.getByText("ui-hi"));
    expect(getSelect(hi["voice.langLabel"]).value).toBe("hi-IN");

    fireEvent.click(screen.getByText("ui-bn"));
    expect(getSelect(bn["voice.langLabel"]).value).toBe("bn-IN");

    // Operator picks hi-IN by hand
    fireEvent.change(getSelect(bn["voice.langLabel"]), { target: { value: "hi-IN" } });
    expect(getSelect(bn["voice.langLabel"]).value).toBe("hi-IN");

    // Switching UI language afterwards preserves the operator's manual choice
    fireEvent.click(screen.getByText("ui-en"));
    expect(getSelect(en["voice.langLabel"]).value).toBe("hi-IN");
  });
});
