/**
 * Test preflight: refuse to let a DB-backed test file skip silently.
 *
 * Every DB-backed file in this suite starts with a "probe the database, and
 * `t.skip()` the whole file if it does not answer" guard, so the suite still
 * passes when no database is configured. The downside is that a *transient*
 * connection failure — a starved CPU during a build, a saturated pool — turns
 * into a silent coverage hole: the file's tests never run and nothing in the
 * output screams about it.
 *
 * This module runs before every test file (see the `test` script) and
 * distinguishes the two cases the file-level guards cannot:
 *
 *   - `DATABASE_URL` is unset  -> nothing to do, the guards skip as intended.
 *   - `DATABASE_URL` is set     -> the database must answer a TCP connect after
 *                                  a few retries, otherwise this throws and the
 *                                  file fails instead of skipping.
 *
 * It deliberately uses a bare socket instead of a driver: no connection pool,
 * no engine process, nothing left open for the test runner to wait on.
 */

import net from 'node:net';

const dsn = process.env.DATABASE_URL;

const ATTEMPTS = 4;
const RETRY_DELAY_MS = 2_000;
const CONNECT_TIMEOUT_MS = 5_000;

function target(url: string): { host: string; port: number } {
  const parsed = new URL(url);
  return {
    host: decodeURIComponent(parsed.hostname) || 'localhost',
    port: Number(parsed.port || 5432),
  };
}

function connectOnce(host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    const done = (err?: Error) => {
      socket.destroy();
      if (err) reject(err);
      else resolve();
    };
    socket.setTimeout(CONNECT_TIMEOUT_MS);
    socket.once('connect', () => done());
    socket.once('timeout', () => done(new Error(`timed out after ${CONNECT_TIMEOUT_MS}ms`)));
    socket.once('error', (err) => done(err));
    socket.connect(port, host);
  });
}

if (dsn) {
  const { host, port } = target(dsn);
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      await connectOnce(host, port);
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
      if (attempt < ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      }
    }
  }
  if (lastError) {
    throw new Error(
      `DATABASE_URL is set but ${host}:${port} did not answer after ${ATTEMPTS} attempts ` +
        `(${(lastError as Error).message}). Failing instead of silently skipping: a DB-backed ` +
        'test file that cannot reach the database must be loud, not a coverage hole.',
    );
  }
}
