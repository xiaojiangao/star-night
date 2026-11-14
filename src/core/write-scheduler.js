const LANES = ['interaction', 'index'];

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

/**
 * DBW-02: one writer per project, with interaction writes ahead of background
 * index/batch writes. Background tasks yield to the event loop between items so
 * HTTP/SSE interactions are not stuck behind a burst of index writes.
 *
 * A task is a synchronous unit of database work. The scheduler never runs two
 * tasks at once, preserving the single-writer invariant.
 */
export class WriteScheduler {
  constructor({
    now = () => Date.now(),
    yieldToEventLoop = () => new Promise((resolve) => setImmediate(resolve)),
    sampleLimit = 256,
    maxQueue = 1000,
  } = {}) {
    this.now = now;
    this.yieldToEventLoop = yieldToEventLoop;
    this.sampleLimit = sampleLimit;
    this.maxQueue = maxQueue;
    this.queues = { interaction: [], index: [] };
    this.capacityWaiters = [];
    this.running = false;
    this.closed = false;
    this.completed = 0;
    this.latency = {
      interaction: { wait: [], run: [] },
      index: { wait: [], run: [] },
    };
    this.counts = { interaction: 0, index: 0 };
    this.idleWaiters = [];
  }

  submit(lane, fn, { waitForCapacity = false } = {}) {
    if (!LANES.includes(lane)) throw new Error(`未知写入通道：${lane}`);
    if (typeof fn !== 'function') throw new Error('写入任务必须是函数。');
    if (this.closed) return Promise.reject(new Error('写入调度器已关闭。'));
    if (this.queues.interaction.length + this.queues.index.length >= this.maxQueue) {
      if (!waitForCapacity) {
        return Promise.reject(new Error(`写入队列已满（${this.maxQueue}）。`));
      }
      return new Promise((resolve, reject) => {
        this.capacityWaiters.push({ lane, fn, resolve, reject });
      });
    }
    return new Promise((resolve, reject) => {
      this.queues[lane].push({
        lane,
        fn,
        resolve,
        reject,
        enqueuedAt: this.now(),
      });
      this._pump();
    });
  }

  /** Interaction writes go ahead of queued background writes. */
  interactive(fn) {
    return this.submit('interaction', fn);
  }

  /**
   * Background index/batch writes. Backpressure is mandatory here: dropping a
   * file write would silently lose indexed files and can also drop the final
   * `done` marker, leaving the job "running" forever.
   */
  background(fn) {
    return this.submit('index', fn, { waitForCapacity: true });
  }

  idle() {
    if (!this.running && !this._queued()) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  metrics() {
    const now = this.now();
    const oldest = Math.min(
      ...LANES.flatMap((lane) => this.queues[lane].map((task) => task.enqueuedAt)),
      now,
    );
    return {
      maxQueue: this.maxQueue,
      queued: this.queues.interaction.length + this.queues.index.length,
      queuedByLane: {
        interaction: this.queues.interaction.length,
        index: this.queues.index.length,
      },
      running: this.running,
      completed: this.completed,
      oldestWaitMs: this._queued() ? Math.max(0, now - oldest) : 0,
      lanes: Object.fromEntries(LANES.map((lane) => ([
        lane,
        {
          completed: this.counts[lane],
          waitP95Ms: percentile(this.latency[lane].wait, 95),
          runP95Ms: percentile(this.latency[lane].run, 95),
          maxWaitMs: this.latency[lane].wait.length
            ? Math.max(...this.latency[lane].wait)
            : 0,
        },
      ]))),
    };
  }

  close() {
    this.closed = true;
    const error = new Error('写入调度器已关闭。');
    for (const lane of LANES) {
      for (const task of this.queues[lane].splice(0)) task.reject(error);
    }
    for (const waiter of this.capacityWaiters.splice(0)) waiter.reject(error);
    this._resolveIdle();
  }

  _queued() {
    return this.queues.interaction.length + this.queues.index.length
      + this.capacityWaiters.length > 0;
  }

  _admitCapacityWaiters() {
    while (
      this.capacityWaiters.length
      && this.queues.interaction.length + this.queues.index.length < this.maxQueue
    ) {
      const waiter = this.capacityWaiters.shift();
      this.queues[waiter.lane].push({
        lane: waiter.lane,
        fn: waiter.fn,
        resolve: waiter.resolve,
        reject: waiter.reject,
        enqueuedAt: this.now(),
      });
    }
  }

  _pump() {
    if (this.running || this.closed) return;
    const task = this.queues.interaction.shift() || this.queues.index.shift();
    if (!task) {
      this._resolveIdle();
      return;
    }

    this.running = true;
    const lane = this._laneOf(task);
    const startedAt = this.now();
    this._sample(lane, 'wait', Math.max(0, startedAt - task.enqueuedAt));

    Promise.resolve()
      .then(() => task.fn())
      .then(
        (value) => task.resolve(value),
        (error) => task.reject(error),
      )
      .finally(() => {
        this._sample(lane, 'run', Math.max(0, this.now() - startedAt));
        this.counts[lane] += 1;
        this.completed += 1;
        this.running = false;
        if (this.closed) {
          this._resolveIdle();
          return;
        }
        this._admitCapacityWaiters();
        if (this.queues.interaction.length) {
          queueMicrotask(() => this._pump());
        } else if (this.queues.index.length) {
          this.yieldToEventLoop().then(() => this._pump());
        } else {
          this._resolveIdle();
        }
      });
  }

  _laneOf(task) {
    return task.lane;
  }

  _sample(lane, kind, value) {
    const samples = this.latency[lane][kind];
    samples.push(value);
    if (samples.length > this.sampleLimit) samples.shift();
  }

  _resolveIdle() {
    if (this.running || this._queued()) return;
    const waiters = this.idleWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }
}

export function createWriteScheduler(options) {
  return new WriteScheduler(options);
}
