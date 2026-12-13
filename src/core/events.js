'use strict';

// In-process pub/sub event bus for the config server.
//
// Zero dependencies. Subscribers are Server-Sent-Events clients (see the
// ADMIN-GATED GET /api/events route in server.js) but nothing here knows about
// HTTP: a subscriber is a bounded queue plus an async iterator.
//
// Slow-client discipline: every subscriber has a fixed-size queue (MAX_QUEUE).
// When a client lags behind, the OLDEST unconsumed event is dropped so one
// stalled reader can never grow the process's memory without bound. Publishing
// to a subscriber NEVER throws - a broken client is just a no-op.

const MAX_SUBSCRIBERS = 20;
const MAX_QUEUE = 500;

let nextId = 1;
const subscribers = new Set();

function createSubscriber() {
  const queue = [];
  let closed = false;
  let waiter = null;

  function wake() {
    if (!waiter) return;
    const resolve = waiter;
    waiter = null;
    if (!queue.length) {
      resolve({ value: undefined, done: true });
      return;
    }
    resolve({ value: queue.shift(), done: false });
  }

  const subscriber = {
    id: nextId++,

    /** Bounded push. Returns false when the subscriber is already closed. */
    send(event, data) {
      if (closed) return false;
      if (queue.length >= MAX_QUEUE) queue.shift(); // drop-oldest
      queue.push({ event: String(event), data });
      wake();
      return true;
    },

    close() {
      if (closed) return;
      closed = true;
      subscribers.delete(subscriber);
      if (waiter) {
        const resolve = waiter;
        waiter = null;
        resolve({ value: undefined, done: true });
      }
    },

    get closed() {
      return closed;
    },

    get size() {
      return queue.length;
    },

    [Symbol.asyncIterator]() {
      return this;
    },

    next() {
      if (queue.length) return Promise.resolve({ value: queue.shift(), done: false });
      if (closed) return Promise.resolve({ value: undefined, done: true });
      return new Promise((resolve) => {
        waiter = resolve;
      });
    },

    return() {
      subscriber.close();
      return Promise.resolve({ value: undefined, done: true });
    },
  };

  subscribers.add(subscriber);
  return subscriber;
}

/** Returns a new subscriber, or null when the concurrent-client cap is hit. */
function subscribe() {
  if (subscribers.size >= MAX_SUBSCRIBERS) return null;
  return createSubscriber();
}

/** Fire-and-forget publish. Never throws. */
function emit(event, data) {
  for (const sub of Array.from(subscribers)) {
    try {
      sub.send(event, data);
    } catch {
      // A misbehaving subscriber must never take the emitter down.
      try {
        sub.close();
      } catch {}
    }
  }
}

function subscriberCount() {
  return subscribers.size;
}

function closeAll() {
  for (const sub of Array.from(subscribers)) {
    try {
      sub.close();
    } catch {}
  }
}

const bus = {
  MAX_SUBSCRIBERS,
  MAX_QUEUE,
  subscribe,
  emit,
  publish: emit,
  subscriberCount,
  closeAll,
};

// Express middleware: expose the bus on every request as req.bus so route
// handlers can `req.bus.emit(...)` without importing this module directly.
bus.middleware = () => (req, res, next) => {
  req.bus = bus;
  next();
};

module.exports = bus;
