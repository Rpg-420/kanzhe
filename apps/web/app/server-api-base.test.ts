import test from 'node:test';
import assert from 'node:assert/strict';
import { serverApiBase } from './server-api-base';

test('serverApiBase prefers API_INTERNAL_URL and strips trailing slashes', () => {
  assert.equal(
    serverApiBase({ NODE_ENV: 'production', API_INTERNAL_URL: 'http://api:4001/', NEXT_PUBLIC_API_URL: 'https://api.kanzhe.ir' } as NodeJS.ProcessEnv),
    'http://api:4001',
  );
  assert.equal(
    serverApiBase({ NODE_ENV: 'production', NEXT_PUBLIC_API_URL: 'https://api.kanzhe.ir/' } as NodeJS.ProcessEnv),
    'https://api.kanzhe.ir',
  );
});

test('serverApiBase keeps localhost only for development', () => {
  assert.equal(serverApiBase({ NODE_ENV: 'development' } as NodeJS.ProcessEnv), 'http://localhost:4001');
  assert.equal(serverApiBase({ NODE_ENV: 'test' } as NodeJS.ProcessEnv), 'http://localhost:4001');
});

test('serverApiBase fails loudly in production when no API URL is configured', () => {
  assert.throws(
    () => serverApiBase({ NODE_ENV: 'production' } as NodeJS.ProcessEnv),
    /API_INTERNAL_URL.*must be set/,
  );
  assert.throws(
    () => serverApiBase({ NODE_ENV: 'production', API_INTERNAL_URL: 'not-a-url' } as NodeJS.ProcessEnv),
    /must be set/,
  );
});
