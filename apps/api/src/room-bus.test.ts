import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { parseRoomEvent, publishRoomEvent, roomBusRetryDelay, roomEventOrigin, startRoomBus, closeRoomBus } from './room-bus';

test('room bus parses every event kind with the fields it needs', () => {
  assert.deepEqual(parseRoomEvent(JSON.stringify({ kind: 'room', roomId: 'r1' })), { kind: 'room', roomId: 'r1' });
  assert.deepEqual(parseRoomEvent(JSON.stringify({ kind: 'message', roomId: 'r1', message: { id: 'm1' } })), {
    kind: 'message', roomId: 'r1', message: { id: 'm1' },
  });
  assert.deepEqual(parseRoomEvent(JSON.stringify({ kind: 'mute', roomId: 'r1', userId: 'u1', muted: true })), {
    kind: 'mute', roomId: 'r1', userId: 'u1', muted: true,
  });
  assert.deepEqual(parseRoomEvent(JSON.stringify({ kind: 'kick', userId: 'u1', code: 4403, reason: 'bye' })), {
    kind: 'kick', userId: 'u1', code: 4403, reason: 'bye',
  });
  assert.deepEqual(parseRoomEvent(JSON.stringify({ kind: 'presence', roomId: 'r1', userId: 'u1', online: true })), {
    kind: 'presence', roomId: 'r1', userId: 'u1', online: true,
  });
});

test('LISTEN retry backoff grows and remains bounded', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 20].map(roomBusRetryDelay), [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
});

test('a transient LISTEN connection failure is retried without another start call', async () => {
  const previousDsn = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgresql://room-bus-test.invalid/kanzhe';
  const prototype = Client.prototype as unknown as {
    connect: () => Promise<void>;
    query: () => Promise<unknown>;
    end: () => Promise<void>;
  };
  const originals = {
    connect: prototype.connect,
    query: prototype.query,
    end: prototype.end,
  };
  let attempts = 0;
  Object.assign(prototype, {
    connect: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('transient test outage');
    },
    query: async () => undefined,
    end: async () => undefined,
  });
  let stop = () => {};
  try {
    stop = await startRoomBus();
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    assert.equal(attempts, 2, 'the supervisor connected again after the first failure');
  } finally {
    stop();
    Object.assign(prototype, originals);
    if (previousDsn === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDsn;
  }
});

test('a failed publish client does not permanently disable later publishes', async () => {
  const previousDsn = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgresql://room-bus-test.invalid/kanzhe';
  const prototype = Client.prototype as unknown as {
    connect: () => Promise<void>;
    query: () => Promise<unknown>;
    end: () => Promise<void>;
  };
  const originals = {
    connect: prototype.connect,
    query: prototype.query,
    end: prototype.end,
  };
  let attempts = 0;
  let notifications = 0;
  Object.assign(prototype, {
    connect: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('transient publish outage');
    },
    query: async () => { notifications += 1; },
    end: async () => undefined,
  });
  try {
    await publishRoomEvent({ kind: 'room', roomId: 'r1' });
    await publishRoomEvent({ kind: 'room', roomId: 'r1' });
    assert.equal(attempts, 2);
    assert.equal(notifications, 1);
  } finally {
    Object.assign(prototype, originals);
    if (previousDsn === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDsn;
  }
});

test('stopping during LISTEN connect closes the late connection', async () => {
  await closeRoomBus();
  const previousDsn = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgresql://room-bus-test.invalid/kanzhe';
  const prototype = Client.prototype as unknown as {
    connect: () => Promise<void>;
    query: () => Promise<unknown>;
    end: () => Promise<void>;
  };
  const originals = { connect: prototype.connect, query: prototype.query, end: prototype.end };
  let releaseConnect: (() => void) | null = null;
  let ends = 0;
  Object.assign(prototype, {
    connect: () => new Promise<void>((resolve) => { releaseConnect = resolve; }),
    query: async () => undefined,
    end: async () => { ends += 1; },
  });
  try {
    const stop = await startRoomBus();
    stop();
    releaseConnect!();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(ends, 1, 'the client that connected after stop was closed');
  } finally {
    await closeRoomBus();
    Object.assign(prototype, originals);
    if (previousDsn === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDsn;
  }
});

test('room bus ignores malformed, incomplete and foreign notifications', () => {
  assert.equal(parseRoomEvent(null), null);
  assert.equal(parseRoomEvent('not json'), null);
  assert.equal(parseRoomEvent('{}'), null);
  assert.equal(parseRoomEvent(JSON.stringify({ kind: 'room' })), null);
  assert.equal(parseRoomEvent(JSON.stringify({ kind: 'mute', roomId: 'r1', userId: 'u1', muted: 'yes' })), null);
  assert.equal(parseRoomEvent(JSON.stringify({ kind: 'unknown', roomId: 'r1' })), null);
});

test('a payload carries the publisher tag so the sender can skip its own echo', () => {
  assert.equal(roomEventOrigin(JSON.stringify({ kind: 'room', roomId: 'r1', origin: 'replica-a' })), 'replica-a');
  assert.equal(roomEventOrigin(JSON.stringify({ kind: 'room', roomId: 'r1' })), null, 'an older replica sends no tag');
  assert.equal(roomEventOrigin('{not json'), null);
  assert.equal(roomEventOrigin(undefined), null);
  // The tag rides along without changing how the event itself is read.
  assert.deepEqual(parseRoomEvent(JSON.stringify({ kind: 'message', roomId: 'r1', message: { id: 'm1' }, origin: 'replica-a' })), {
    kind: 'message', roomId: 'r1', message: { id: 'm1' },
  });
});

test('publishing tags the event, and one replica always sees the same tag', async () => {
  const previousDsn = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgresql://room-bus-test.invalid/kanzhe';
  const prototype = Client.prototype as unknown as { connect: () => Promise<void>; query: (...a: unknown[]) => Promise<unknown>; end: () => Promise<void> };
  const originals = { connect: prototype.connect, query: prototype.query, end: prototype.end };
  const payloads: string[] = [];
  Object.assign(prototype, {
    connect: async () => undefined,
    query: async (...args: unknown[]) => { const params = args[1] as unknown[]; payloads.push(String(params[1])); },
    end: async () => undefined,
  });
  try {
    await publishRoomEvent({ kind: 'room', roomId: 'r1' });
    await publishRoomEvent({ kind: 'kick', userId: 'u1' });
    assert.equal(payloads.length, 2);
    const first = roomEventOrigin(payloads[0]);
    const second = roomEventOrigin(payloads[1]);
    assert.ok(first && first.length > 0, 'the event is tagged with this replica');
    assert.equal(second, first, 'the tag is stable across publishes');
    assert.equal(roomEventOrigin(JSON.stringify({ kind: 'room', roomId: 'r1' })) === first, false, 'another replica would not match');
  } finally {
    Object.assign(prototype, originals);
    if (previousDsn === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDsn;
  }
});


test('vote and seek events parse with their payloads and reject bad shapes', () => {
  assert.deepEqual(parseRoomEvent(JSON.stringify({ kind: 'votes', roomId: 'r1', queueItemId: 'q1', voters: ['u1', 'u2'] })), {
    kind: 'votes', roomId: 'r1', queueItemId: 'q1', voters: ['u1', 'u2'],
  });
  assert.deepEqual(parseRoomEvent(JSON.stringify({ kind: 'seek', roomId: 'r1', position: 1250, at: 42 })), {
    kind: 'seek', roomId: 'r1', position: 1250, at: 42,
  });
  assert.equal(parseRoomEvent(JSON.stringify({ kind: 'votes', roomId: 'r1', queueItemId: 'q1', voters: [1] })), null);
  assert.equal(parseRoomEvent(JSON.stringify({ kind: 'seek', roomId: 'r1', position: -1, at: 1 })), null);
});
