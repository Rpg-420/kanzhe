import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeRequestOrigin } from './origin';

const ENV_KEYS = ['PUBLIC_ORIGIN', 'NEXT_PUBLIC_WEB_URL', 'CORS_ORIGINS', 'NODE_ENV'] as const;

async function withEnv<T>(
  values: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>,
  fn: () => T,
): Promise<T> {
  const saved = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
  try {
    for (const key of ENV_KEYS) {
      const value = values[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('development keeps trusting a valid local Host header', async () => {
  await withEnv({ NODE_ENV: 'development' }, () => {
    assert.equal(safeRequestOrigin({ protocol: 'http', host: 'localhost:4001' }), 'http://localhost:4001');
    assert.equal(safeRequestOrigin({ protocol: 'http', host: 'evil.test' }), 'http://evil.test');
    assert.equal(safeRequestOrigin({ protocol: 'http', host: 'bad host' }), 'http://localhost:3000');
  });
});

test('production without configured origins never trusts the Host header', async () => {
  await withEnv({ NODE_ENV: 'production' }, () => {
    assert.equal(safeRequestOrigin({ protocol: 'https', host: 'evil.test' }), 'https://kanzhe.ir');
    assert.equal(safeRequestOrigin({ protocol: 'https', host: 'localhost:3100' }), 'https://kanzhe.ir');
    assert.equal(
      safeRequestOrigin({ protocol: 'https', host: 'evil.test', forwardedHost: 'evil.test' }),
      'https://kanzhe.ir',
    );
  });
});

test('production uses PUBLIC_ORIGIN when present', async () => {
  await withEnv({ NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://music.example.test/' }, () => {
    assert.equal(safeRequestOrigin({ protocol: 'https', host: 'evil.test' }), 'https://music.example.test');
  });
});

test('production accepts Host only when it matches CORS_ORIGINS', async () => {
  await withEnv({ NODE_ENV: 'production', CORS_ORIGINS: 'https://app.example.test' }, () => {
    assert.equal(
      safeRequestOrigin({ protocol: 'https', host: 'app.example.test' }),
      'https://app.example.test',
    );
    assert.equal(safeRequestOrigin({ protocol: 'https', host: 'evil.test' }), 'https://kanzhe.ir');
  });
});
