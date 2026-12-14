'use strict';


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

    send(event, data) {
      if (closed) return false;
      if (queue.length >= MAX_QUEUE) queue.shift();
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

function subscribe() {
  if (subscribers.size >= MAX_SUBSCRIBERS) return null;
  return createSubscriber();
}

function emit(event, data) {
  for (const sub of Array.from(subscribers)) {
    try {
      sub.send(event, data);
    } catch {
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

bus.middleware = () => (req, res, next) => {
  req.bus = bus;
  next();
};

module.exports = bus;
