import { describe, expect, it } from "vitest";
import { CircuitBreaker } from "../server/src/triage/circuitBreaker.js";

describe("CircuitBreaker", () => {
  it("opens after 3 consecutive failures, skips AI for 30s default cooldown, exposes failure count and retryAfterSeconds, half-opens, and closes on success", () => {
    let nowMs = 1_000;
    const breaker = new CircuitBreaker({
      failureThreshold: 3,
      now: () => nowMs
    });

    expect(breaker.getState()).toBe("closed");
    expect(breaker.isOpen()).toBe(false);
    expect(breaker.getFailureCount()).toBe(0);

    breaker.recordFailure();
    breaker.recordFailure();
    expect(breaker.getState()).toBe("closed");
    expect(breaker.isOpen()).toBe(false);
    expect(breaker.getFailureCount()).toBe(2);

    breaker.recordFailure();
    expect(breaker.getState()).toBe("open");
    expect(breaker.isOpen()).toBe(true);
    expect(breaker.getFailureCount()).toBe(3);
    expect(breaker.getRetryAfterSeconds()).toBe(30);

    nowMs += 12_000;
    expect(breaker.getRetryAfterSeconds()).toBe(18);

    nowMs += 17_999;
    expect(breaker.getState()).toBe("open");
    expect(breaker.isOpen()).toBe(true);

    nowMs += 1;
    expect(breaker.getState()).toBe("half-open");
    expect(breaker.isOpen()).toBe(false);
    expect(breaker.getRetryAfterSeconds()).toBe(0);

    // Failed probe re-opens immediately
    breaker.recordFailure();
    expect(breaker.getState()).toBe("open");
    expect(breaker.isOpen()).toBe(true);

    nowMs += 30_000;
    expect(breaker.getState()).toBe("half-open");
    breaker.recordSuccess();
    expect(breaker.getState()).toBe("closed");
    expect(breaker.isOpen()).toBe(false);
    expect(breaker.getFailureCount()).toBe(0);
  });
});
