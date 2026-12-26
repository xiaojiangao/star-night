export class RateLimitError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RateLimitError';
    this.code = code;
  }
}

class Semaphore {
  constructor(limit) {
    this.limit = Math.max(1, Number(limit) || 1);
    this.active = 0;
    this.waiters = [];
  }

  acquire(signal = null) {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    if (this.active < this.limit) {
      this.active += 1;
      return Promise.resolve(() => this.release());
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        active: true,
        grant: () => {
          if (!waiter.active) return;
          waiter.active = false;
          signal?.removeEventListener('abort', waiter.abort);
          this.active += 1;
          resolve(() => this.release());
        },
        abort: () => {
          if (!waiter.active) return;
          waiter.active = false;
          this.waiters = this.waiters.filter((item) => item !== waiter);
          signal?.removeEventListener('abort', waiter.abort);
          reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        },
      };
      this.waiters.push(waiter);
      signal?.addEventListener('abort', waiter.abort, { once: true });
      if (signal?.aborted) waiter.abort();
    });
  }

  release() {
    this.active = Math.max(0, this.active - 1);
    while (this.waiters.length) {
      const next = this.waiters.shift();
      if (next.active) {
        next.grant();
        break;
      }
    }
  }
}

function waitForSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', abort);
    const abort = () => {
      cleanup();
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
    if (signal.aborted) abort();
  });
}

function retryable(err) {
  const status = Number(err?.status ?? err?.statusCode ?? 0);
  if (status === 429 || (status >= 500 && status <= 599)) return true;
  return /429|rate limit|too many requests|overloaded|ECONNRESET|ETIMEDOUT/i.test(
    String(err?.message ?? ''),
  );
}

/**
 * CONC-04: every Agent shares one Provider limiter. Retries use exponential
 * backoff with jitter; a circuit breaker opens after repeated failures and
 * recovers after a cooldown instead of hammering the provider.
 */
export class ResilientProvider {
  constructor(provider, {
    maxConcurrency = 1,
    maxRetries = 3,
    baseDelayMs = 100,
    circuitThreshold = 3,
    cooldownMs = 1000,
    now = () => Date.now(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    jitter = () => Math.random(),
  } = {}) {
    if (!provider) throw new Error('ResilientProvider 需要底层 Provider。');
    this.provider = provider;
    this.name = provider.name ?? 'provider';
    this.toolProtocol = provider.toolProtocol;
    this.model = provider.model;
    // Preserve capability detection: providers without native tool calling
    // must remain unsupported instead of appearing tool-capable through this wrapper.
    if (typeof provider.generateToolTurn === 'function') {
      this.generateToolTurn = (options = {}) => (
        this._run(() => this.provider.generateToolTurn(options), options.signal)
      );
    }
    this.semaphore = new Semaphore(maxConcurrency);
    this.maxRetries = maxRetries;
    this.baseDelayMs = baseDelayMs;
    this.circuitThreshold = circuitThreshold;
    this.cooldownMs = cooldownMs;
    this.now = now;
    this.sleep = sleep;
    this.jitter = jitter;
    this.failures = 0;
    this.openedUntil = 0;
    this.stats = { calls: 0, retries: 0, failures: 0, opened: 0 };
  }

  async generate(options = {}) {
    return this._run(() => this.provider.generate(options), options.signal);
  }

  async *generateStream(options = {}) {
    const release = await this.semaphore.acquire(options.signal);
    try {
      if (this._circuitOpen()) {
        throw new RateLimitError('CIRCUIT_OPEN', 'Provider 熔断中，稍后重试。');
      }
      yield* this.provider.generateStream(options);
    } finally {
      release();
    }
  }

  async _run(fn, signal = null) {
    this.stats.calls += 1;
    if (this._circuitOpen()) {
      throw new RateLimitError('CIRCUIT_OPEN', 'Provider 熔断中，稍后重试。');
    }
    const release = await this.semaphore.acquire(signal);
    try {
      let attempt = 0;
      for (;;) {
        if (signal?.aborted) {
          throw signal.reason ?? new DOMException('Aborted', 'AbortError');
        }
        try {
          const result = await fn();
          this.failures = 0;
          return result;
        } catch (err) {
          if (!retryable(err) || attempt >= this.maxRetries) {
            this._recordFailure();
            throw err;
          }
          const delay = this.baseDelayMs * (2 ** attempt);
          const jittered = delay + Math.floor(this.jitter() * this.baseDelayMs);
          this.stats.retries += 1;
          attempt += 1;
          await waitForSignal(this.sleep(jittered), signal);
        }
      }
    } finally {
      release();
    }
  }

  _recordFailure() {
    this.stats.failures += 1;
    this.failures += 1;
    if (this.failures >= this.circuitThreshold) {
      this.openedUntil = this.now() + this.cooldownMs;
      this.failures = 0;
      this.stats.opened += 1;
    }
  }

  _circuitOpen() {
    if (this.openedUntil && this.now() < this.openedUntil) return true;
    if (this.openedUntil && this.now() >= this.openedUntil) this.openedUntil = 0;
    return false;
  }
}

export function createResilientProvider(provider, options) {
  return new ResilientProvider(provider, options);
}
