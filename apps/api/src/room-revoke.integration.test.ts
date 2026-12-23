import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import WebSocket from 'ws';
import crypto from 'node:crypto';
import { prisma } from './db';
import { closeRoomBus } from './room-bus';
import { createSession, revokeSession } from './auth';
import { registerRoomRoutes } from './rooms';
import { registerRoomWs, broadcastRoomMessage } from './rooms-ws';

test('silent sockets lose old room and revoked session subscriptions', async (t) => {
  if (!process.env.DATABASE_URL) return t.skip('requires isolated DATABASE_URL');
  const tag = crypto.randomUUID();
  const user = await prisma.user.create({ data: { email: `${tag}@example.test`, displayName: 'Socket fixture', passwordHash: 'not-a-password' } });
  const app = Fastify();
  await registerRoomRoutes(app);
  await registerRoomWs(app);
  const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
  const wsUrl = `${baseUrl.replace(/^http/, 'ws')}/api/v1/rooms/ws`;
  const connect = () => new Promise<WebSocket>((resolve, reject) => {
    const client = new WebSocket(wsUrl);
    client.once('open', () => resolve(client));
    client.once('error', reject);
  });
  const { token } = await createSession(user.id);
  const headers = { authorization: `Bearer ${token}` };
  let socket: WebSocket | undefined;
  try {
    const first = await app.inject({ method: 'POST', url: '/api/v1/rooms', headers, payload: { title: 'first' } });
    assert.equal(first.statusCode, 200);
    const room = first.json().room;
    socket = await connect();
    const snapshot = new Promise<void>((resolve) => socket!.once('message', () => resolve()));
    socket.send(JSON.stringify({ type: 'auth', token }));
    await snapshot;
    const closed = new Promise<void>((resolve) => socket!.once('close', () => resolve()));
    const next = await app.inject({ method: 'POST', url: '/api/v1/rooms', headers, payload: { title: 'second' } });
    assert.equal(next.statusCode, 200);
    await broadcastRoomMessage(room.id, { id: 'm', body: 'old private room', createdAt: new Date().toISOString(), user: { id: user.id, displayName: 'fixture' } }, false);
    await Promise.race([closed, new Promise((_, reject) => setTimeout(() => reject(new Error('silent old socket remains open')), 1000))]);
    socket = await connect();
    const secondSnapshot = new Promise<void>((resolve) => socket!.once('message', () => resolve()));
    socket.send(JSON.stringify({ type: 'auth', token }));
    await secondSnapshot;
    await revokeSession(token);
    const revokedClosed = new Promise<void>((resolve) => socket!.once('close', () => resolve()));
    socket.send(JSON.stringify({ type: 'ping' }));
    await Promise.race([revokedClosed, new Promise((_, reject) => setTimeout(() => reject(new Error('revoked socket remains open')), 1000))]);
  } finally {
    socket?.terminate();
    for (const client of app.websocketServer.clients) client.terminate();
    await closeRoomBus();
    await app.close();
    await prisma.user.deleteMany({ where: { id: user.id } });
    await prisma.$disconnect();
    await closeRoomBus();
  }
});
