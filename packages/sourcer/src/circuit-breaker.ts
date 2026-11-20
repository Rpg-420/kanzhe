/**
 * Per-source circuit breaker — framework-free, database-free and deterministic.
 *
 * The circuit has three states:
 *
 *   CLOSED    normal operation; every call is allowed. Consecutive failures are
 *             counted; reaching `failureThreshold` trips the circuit OPEN.
 *   OPEN      calls are refused immediately, so a source that is down (or
 *             throttling us) is not hammered. After `cooldownMs` the circuit
 *             moves to HALF-OPEN on the next observation.
 *   HALF-OPEN exactly one probe call is admitted. A success closes the circuit
 *             (full recovery); a failure reopens it with a fresh cooldown.
 *
 * Time is injected (`now`) rather than read from a global clock, and nothing
 * here schedules timers, performs I/O or touches the network — the app decides
 * when to call `tryAcquire` / `recordSuccess` / `recordFailure`. That keeps the
 * state machine unit-testable with a controllable clock and reusable by a
 * worker, a CLI or the API.
 */

export type CircuitState = 'closed' | 'open' | 'half-open';

export interface CircuitBreakerOptions {
  /** Consecutive failures before the circuit trips. Default 3. */
  failureThreshold?: number;
  /** Minimum time (ms) to stay OPEN before a probe is allowed. Default 60_000. */
  cooldownMs?: number;
  /** Injectable clock (ms). Default `Date.now`. */
  now?: () => number;
  /** Optional source key, attached to `CircuitOpenError` for diagnostics. */
  key?: string;
}

export interface CircuitSnapshot {
  state: CircuitState;
  failures: number;
}

/** Thrown by `execute` (and available to callers of `tryAcquire`) when blocked. */
export class CircuitOpenError extends Error {
  readonly key?: string;
  /** Milliseconds until a half-open probe becomes possible (0 if already due). */
  readonly retryAfterMs: number;

  constructor(message: string, key?: string, retryAfterMs = 0) {
    super(message);
    this.name = 'CircuitOpenError';
    this.key = key;
    this.retryAfterMs = retryAfterMs;
  }
}

const positiveInt = (n: number | undefined, fallback: number): number =>
  typeof n === 'number' && Number.isFinite(n) ? Math.max(1, Math.floor(n)) : fallback;

export class CircuitBreaker {
  readonly key?: string;
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;

  private current: CircuitState = 'closed';
  private failures = 0;
  private openedAt = 0;
  /** True while the single HALF-OPEN probe is in flight. */
  private probeInFlight = false;

  constructor(options: CircuitBreakerOptions = {}) {
    this.key = options.key;
    this.failureThreshold = positiveInt(options.failureThreshold, 3);
    this.cooldownMs =
      typeof options.cooldownMs === 'number' && Number.isFinite(options.cooldownMs)
        ? Math.max(0, options.cooldownMs)
        : 60_000;
    this.now = options.now ?? Date.now;
  }

  /** Materialize the time-based OPEN → HALF-OPEN transition. */
  private refresh(at: number): void {
    if (this.current === 'open' && at - this.openedAt >= this.cooldownMs) {
      this.current = 'half-open';
      this.probeInFlight = false;
    }
  }

  /** Effective state at `at` (defaults to the injected clock's current value). */
  state(at: number = this.now()): CircuitState {
    this.refresh(at);
    return this.current;
  }

  get failureCount(): number {
    return this.failures;
  }

  /**
   * Whether a call may proceed. In HALF-OPEN this reserves the single probe
   * slot, so concurrent callers cannot all "sneak through" as probes.
   */
  tryAcquire(at: number = this.now()): boolean {
    this.refresh(at);
    if (this.current === 'closed') return true;
    if (this.current === 'open') return false;
    // half-open: exactly one probe at a time.
    if (this.probeInFlight) return false;
    this.probeInFlight = true;
    return true;
  }

  /** Record a successful call: a good probe closes the circuit. */
  recordSuccess(at: number = this.now()): void {
    this.refresh(at);
    if (this.current === 'half-open') {
      this.current = 'closed';
      this.failures = 0;
      this.probeInFlight = false;
    } else if (this.current === 'closed') {
      this.failures = 0;
    }
    // A success reported while OPEN is stale (a call admitted before the trip)
    // and must not close the circuit.
  }

  /** Record a failed call: trip at the threshold, or reopen a failed probe. */
  recordFailure(at: number = this.now()): void {
    this.refresh(at);
    if (this.current === 'half-open') {
      // Probe failed — reopen with a fresh cooldown window.
      this.current = 'open';
      this.openedAt = at;
      this.probeInFlight = false;
      this.failures = this.failureThreshold;
      return;
    }
    if (this.current === 'closed') {
      this.failures += 1;
      if (this.failures >= this.failureThreshold) {
        this.current = 'open';
        this.openedAt = at;
      }
    }
    // Additional failures while OPEN are ignored; the cooldown already started.
  }

  /** Manual, immediate recovery to a pristine CLOSED state. */
  reset(): void {
    this.current = 'closed';
    this.failures = 0;
    this.openedAt = 0;
    this.probeInFlight = false;
  }

  /** Milliseconds until the next probe is allowed (0 when not OPEN). */
  retryAfterMs(at: number = this.now()): number {
    this.refresh(at);
    if (this.current !== 'open') return 0;
    return Math.max(0, this.cooldownMs - (at - this.openedAt));
  }

  /** Snapshot for logs / admin boards. */
  snapshot(at: number = this.now()): CircuitSnapshot {
    return { state: this.state(at), failures: this.failures };
  }

  /**
   * Run `fn` under the circuit: refuse immediately when OPEN, otherwise record
   * the outcome. A thrown operation error is recorded as a failure and
   * rethrown unchanged; a blocked call throws `CircuitOpenError`.
   */
  async execute<T>(fn: () => T | Promise<T>, at: number = this.now()): Promise<T> {
    if (!this.tryAcquire(at)) {
      throw new CircuitOpenError(
        this.key ? `circuit open for ${this.key}` : 'circuit open',
        this.key,
        this.retryAfterMs(at),
      );
    }
    try {
      const result = await fn();
      this.recordSuccess();
      return result;
    } catch (err) {
      this.recordFailure();
      throw err;
    }
  }
}

/**
 * One breaker per source key. `for(key)` is stable: repeated calls for the same
 * key return the same instance so failure state is shared across call sites.
 */
export class CircuitBreakerRegistry {
  private readonly options: CircuitBreakerOptions;
  private readonly breakers = new Map<string, CircuitBreaker>();

  constructor(options: CircuitBreakerOptions = {}) {
    this.options = options;
  }

  for(key: string): CircuitBreaker {
    let breaker = this.breakers.get(key);
    if (!breaker) {
      breaker = new CircuitBreaker({ ...this.options, key });
      this.breakers.set(key, breaker);
    }
    return breaker;
  }

  get(key: string): CircuitBreaker | undefined {
    return this.breakers.get(key);
  }

  /** Reset one source (when a key is given) or every source. */
  reset(key?: string): void {
    if (key === undefined) {
      for (const breaker of this.breakers.values()) breaker.reset();
      return;
    }
    this.get(key)?.reset();
  }

  snapshot(at: number = this.options.now?.() ?? Date.now()): Record<string, CircuitSnapshot> {
    const out: Record<string, CircuitSnapshot> = {};
    for (const [key, breaker] of this.breakers) out[key] = breaker.snapshot(at);
    return out;
  }
}
