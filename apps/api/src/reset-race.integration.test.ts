import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import Fastify from 'fastify';
import { prisma } from './db';
import { registerPasswordResetRoutes, hashResetCode } from './password-reset';
import { hashPassword, createSession, generateApiKey } from './auth';

test('concurrent reset spends one token and revokes credentials atomically', async (t) => {
  if (!process.env.DATABASE_URL) return t.skip('requires isolated DATABASE_URL');
  const email = `reset-race-${crypto.randomUUID()}@example.test`;
  const user = await prisma.user.create({ data: { email, displayName: 'Reset race', passwordHash: await hashPassword('previous-fixture-password') } });
  const app = Fastify();
  await registerPasswordResetRoutes(app);
  try {
    await createSession(user.id);
    const key = generateApiKey();
    await prisma.apiKey.create({ data: { userId: user.id, name: 'fixture', prefix: key.prefix, keyHash: key.keyHash } });
    await prisma.passwordResetToken.create({ data: { userId: user.id, tokenHash: hashResetCode('12345678'), expiresAt: new Date(Date.now() + 60000) } });
    const results = await Promise.all(['new-fixture-password-a', 'new-fixture-password-b'].map((password) => app.inject({ method: 'POST', url: '/api/v1/auth/reset', payload: { email, password, code: '12345678' } })));
    assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 400]);
    assert.equal(await prisma.session.count({ where: { userId: user.id } }), 0);
    assert.equal(await prisma.apiKey.count({ where: { userId: user.id, revokedAt: null } }), 0);
    assert.equal(await prisma.passwordResetToken.count({ where: { userId: user.id } }), 0);
  } finally {
    await prisma.user.deleteMany({ where: { id: user.id } });
    await app.close();
    await prisma.$disconnect();
  }
});
