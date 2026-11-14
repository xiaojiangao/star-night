const DEFAULT_SLOTS = {
  index: 1,
  batch: 2,
  interaction: Infinity,
};

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

/**
 * CONC-01/02: background lanes have bounded slots (index 1, batch 2) while
 * interaction work never queues behind them. Index admission also pauses while
 * an interaction is active: new index work waits for the conversation to finish
 * rather than competing for the user's attention.
 *
 * This scheduler grants slots only; callers own the actual work and must call
 * release when done.
 */
export class LaneScheduler {
  constructor({
    slots = DEFAULT_SLOTS,
    now = () => Date.now(),
    maxQueue = 1000,
    sampleLimit = 256,
  } = {}) {
    this.slots = { ...DEFAULT_SLOTS, ...slots };
    this.now = now;
    this.maxQueue = maxQueue;
    this.sampleLimit = sampleLimit;
    this.active = { index: 0, batch: 0, interaction: 0 };
    this.queues = { index: [], batch: [] };
    this.granted = { index: 0, batch: 0, interaction: 0 };
    this.wait = { index: [], batch: [], interaction: [] };
    this.runSamples = { index: [], batch: [], interaction: [] };
    this.closed = false;
  }

  acquire(lane) {
    if (!(lane in this.active)) throw new Error(`未知任务通道：${lane}`);
    if (this.closed) return Promise.reject(new Error('通道调度器已关闭。'));
    const enqueuedAt = this.now();

    if (lane === 'interaction') {
      this._recordWait(lane, 0);
      return Promise.resolve(this._grant(lane, enqueuedAt));
    }

    if (this._canStart(lane)) return Promise.resolve(this._grant(lane, enqueuedAt));
    if (this.queues[lane].length >= this.maxQueue) {
      // DBW-04: explicit backpressure instead of unbounded queue growth.
      return Promise.reject(new Error(`通道 ${lane} 队列已满（${this.maxQueue}）。`));
    }
    return new Promise((resolve, reject) => {
      this.queues[lane].push({ enqueuedAt, resolve, reject });
    });
  }

  async run(lane, fn) {
    const release = await this.acquire(lane);
    const startedAt = this.now();
    try {
      return await fn();
    } finally {
      this._recordRun(lane, Math.max(0, this.now() - startedAt));
      release();
    }
  }

  metrics() {
    const now = this.now();
    return {
      closed: this.closed,
      lanes: Object.fromEntries(['interaction', 'index', 'batch'].map((lane) => [
        lane,
        {
          active: this.active[lane],
          queued: this.queues[lane]?.length ?? 0,
          slots: this.slots[lane],
          granted: this.granted[lane],
          waitP95Ms: percentile(this.wait[lane], 95),
          runP95Ms: percentile(this.runSamples[lane], 95),
        },
      ])),
      oldestWaitMs: Object.fromEntries(['index', 'batch'].map((lane) => {
        const head = this.queues[lane][0];
        return [lane, head ? Math.max(0, now - head.enqueuedAt) : 0];
      })),
    };
  }

  close() {
    this.closed = true;
    const error = new Error('通道调度器已关闭。');
    for (const lane of ['index', 'batch']) {
      for (const waiter of this.queues[lane].splice(0)) waiter.reject(error);
    }
  }

  _canStart(lane) {
    if (this.active[lane] >= this.slots[lane]) return false;
    // CONC-02: do not admit new index work while the user is interacting.
    if (lane === 'index' && this.active.interaction > 0) return false;
    return true;
  }

  _grant(lane, enqueuedAt) {
    this.active[lane] += 1;
    this.granted[lane] += 1;
    if (lane !== 'interaction') {
      this._recordWait(lane, Math.max(0, this.now() - enqueuedAt));
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active[lane] = Math.max(0, this.active[lane] - 1);
      this._drain();
    };
  }

  _drain() {
    // DBW-04: grant the oldest eligible waiter across lanes instead of always
    // preferring batch, so a continuous batch stream cannot starve index work.
    for (;;) {
      const candidates = ['batch', 'index'].filter(
        (lane) => this.queues[lane].length && this._canStart(lane),
      );
      if (!candidates.length) break;
      candidates.sort(
        (a, b) => this.queues[a][0].enqueuedAt - this.queues[b][0].enqueuedAt,
      );
      const lane = candidates[0];
      const waiter = this.queues[lane].shift();
      waiter.resolve(this._grant(lane, waiter.enqueuedAt));
    }
  }

  _recordWait(lane, value) {
    this.wait[lane].push(value);
    if (this.wait[lane].length > this.sampleLimit) this.wait[lane].shift();
  }

  _recordRun(lane, value) {
    this.runSamples[lane].push(value);
    if (this.runSamples[lane].length > this.sampleLimit) this.runSamples[lane].shift();
  }
}

export function createLaneScheduler(options) {
  return new LaneScheduler(options);
}
