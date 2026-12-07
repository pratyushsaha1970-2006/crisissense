export interface CircuitBreakerOptions {
  failureThreshold?: number;
  cooldownMs?: number;
  now?: () => number;
}

export type CircuitState = "closed" | "open" | "half-open";

const DEFAULT_FAILURE_THRESHOLD = 3;
const DEFAULT_COOLDOWN_MS = 30_000;

export class CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private consecutiveFailures = 0;
  private openedAt: number | null = null;

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
    this.cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.now = options.now ?? (() => Date.now());
  }

  getState(): CircuitState {
    if (this.openedAt === null) {
      return "closed";
    }
    if (this.now() - this.openedAt < this.cooldownMs) {
      return "open";
    }
    return "half-open";
  }

  isOpen(): boolean {
    return this.getState() === "open";
  }

  getFailureCount(): number {
    return this.consecutiveFailures;
  }

  getRetryAfterSeconds(): number {
    if (this.openedAt === null) {
      return 0;
    }
    const remainingMs = this.cooldownMs - (this.now() - this.openedAt);
    if (remainingMs <= 0) {
      return 0;
    }
    return Math.ceil(remainingMs / 1000);
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.openedAt = null;
  }

  recordFailure(): void {
    const state = this.getState();
    if (state === "half-open") {
      this.consecutiveFailures = this.failureThreshold;
      this.openedAt = this.now();
      return;
    }

    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.openedAt = this.now();
    }
  }
}
