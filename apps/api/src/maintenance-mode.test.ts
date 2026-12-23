import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maintenanceBlocksRequest, maintenanceExempt, maintenanceState } from './maintenance-mode';

const NOW = Date.parse('2026-12-19T12:00:00Z');
const env = {
  MAINTENANCE_FROM: '2026-12-19T11:00:00Z',
  MAINTENANCE_UNTIL: '2026-12-19T13:00:00Z',
};

test('maintenanceState is inactive without a window or outside it', () => {
  assert.equal(maintenanceState(NOW, {}).active, false);
  assert.equal(maintenanceState(Date.parse('2026-12-19T10:00:00Z'), env).active, false);
  assert.equal(maintenanceState(Date.parse('2026-12-19T13:00:00Z'), env).active, false);
});

test('maintenanceState reports active window, mode and Retry-After', () => {
  const state = maintenanceState(NOW, env);
  assert.equal(state.active, true);
  assert.equal(state.mode, 'readonly');
  assert.equal(state.retryAfterSeconds, 3600);
  assert.equal(state.until, '2026-12-19T13:00:00.000Z');
  assert.equal(state.message.length > 0, true);
});

test('read-only maintenance blocks mutations but allows safe reads and exempt routes', () => {
  const state = maintenanceState(NOW, env);
  assert.equal(maintenanceBlocksRequest('GET', '/api/v1/tracks', state), false);
  assert.equal(maintenanceBlocksRequest('HEAD', '/api/v1/tracks', state), false);
  assert.equal(maintenanceBlocksRequest('POST', '/api/v1/me/export', state), true);
  assert.equal(maintenanceBlocksRequest('DELETE', '/api/v1/me/account', state), true);
  assert.equal(maintenanceBlocksRequest('POST', '/api/v1/admin/jobs', state), false);
  assert.equal(maintenanceBlocksRequest('POST', '/api/v1/auth/login', state), false);
  assert.equal(maintenanceBlocksRequest('GET', '/api/v1/health', state), false);
  assert.equal(maintenanceExempt('/api/v1/health'), true);
  assert.equal(maintenanceExempt('/api/v1/tracks'), false);
});

test('full maintenance blocks reads too but keeps health/admin/auth reachable', () => {
  const state = maintenanceState(NOW, { ...env, MAINTENANCE_MODE: 'full' });
  assert.equal(maintenanceBlocksRequest('GET', '/api/v1/tracks', state), true);
  assert.equal(maintenanceBlocksRequest('GET', '/api/v1/health', state), false);
  assert.equal(maintenanceBlocksRequest('POST', '/api/v1/admin/operations', state), false);
  assert.equal(maintenanceBlocksRequest('POST', '/api/v1/auth/login', state), false);
});

test('custom message is passed through and default is Persian', () => {
  assert.equal(maintenanceState(NOW, { ...env, MAINTENANCE_MESSAGE: 'به‌زودی برمی‌گردیم' }).message, 'به‌زودی برمی‌گردیم');
  assert.match(maintenanceState(NOW, env).message, /[\u0600-\u06FF]/);
});
