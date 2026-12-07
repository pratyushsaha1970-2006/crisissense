import { describe, expect, it } from "vitest";
import { CircuitBreaker } from "../server/src/triage/circuitBreaker.js";

describe("CircuitBreaker", () => {
  it("opens after 3 consecutive failed batches, skips AI for 60s, half-opens, and closes on success", () => {
    let nowMs = 1_000;
    const breaker = new CircuitBreaker({
      failureThreshold: 3,
      cooldownMs: 60_000,
      now: () => nowMs
    });

    expect(breaker.getState()).toBe("closed");
    expect(breaker.isOpen()).toBe(false);

    breaker.recordFailure();
    breaker.recordFailure();
    expect(breaker.getState()).toBe("closed");
    expect(breaker.isOpen()).toBe(false);

    breaker.recordFailure();
    expect(breaker.getState()).toBe("open");
    expect(breaker.isOpen()).toBe(true);

    nowMs += 59_999;
    expect(breaker.getState()).toBe("open");
    expect(breaker.isOpen()).toBe(true);

    nowMs += 1;
    expect(breaker.getState()).toBe("half-open");
    expect(breaker.isOpen()).toBe(false);

    // Failed probe re-opens immediately
    breaker.recordFailure();
    expect(breaker.getState()).toBe("open");
    expect(breaker.isOpen()).toBe(true);

    nowMs += 60_000;
    expect(breaker.getState()).toBe("half-open");
    breaker.recordSuccess();
    expect(breaker.getState()).toBe("closed");
    expect(breaker.isOpen()).toBe(false);
  });
});
