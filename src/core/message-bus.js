/**
 * MessageBus is the in-process event spine. M0-A uses it to publish run and
 * step lifecycle events; M0-B will persist them transactionally (outbox) and
 * M2 will carry agent-to-agent messages over the same contract.
 */
export class MessageBus {
  constructor({ maxEvents = 500 } = {}) {
    this.subscribers = new Set();
    this.events = [];
    this.maxEvents = maxEvents;
  }

  subscribe(handler) {
    this.subscribers.add(handler);
    return () => this.subscribers.delete(handler);
  }

  publish(type, payload = {}) {
    const event = {
      type,
      ...payload,
      at: Date.now(),
    };
    this.events.push(event);
    if (this.events.length > this.maxEvents) this.events.shift();
    for (const handler of this.subscribers) {
      try {
        handler(event);
      } catch {
        // A broken subscriber must not break the run.
      }
    }
    return event;
  }

  history() {
    return [...this.events];
  }
}

export function createMessageBus(options = {}) {
  return new MessageBus(options);
}
