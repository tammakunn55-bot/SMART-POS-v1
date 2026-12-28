import test from 'node:test';
import assert from 'node:assert/strict';
import { describeSyncError, isRetryableSyncError } from '../src/services/sync-policy.js';

test('network and timeout errors remain pending for retry', () => {
  assert.equal(isRetryableSyncError(new Error('Failed to fetch')), true);
  assert.equal(isRetryableSyncError(new Error('request timeout')), true);
});

test('HTTP throttling and server failures are retryable', () => {
  for (const status of [408, 425, 429, 500, 502, 503, 504]) {
    assert.equal(isRetryableSyncError({ status, message:'request failed' }), true, `status ${status}`);
  }
});

test('database connection and transaction rollback SQLSTATEs are retryable', () => {
  for (const code of ['08006', '40001', '40P01', '53300', '57P01']) {
    assert.equal(isRetryableSyncError({ code, message:'database error' }), true, code);
  }
});

test('duplicate operation conflicts are retried only a limited number of times', () => {
  assert.equal(isRetryableSyncError({ code:'23505' }, 1), true);
  assert.equal(isRetryableSyncError({ status:409 }, 2), true);
  assert.equal(isRetryableSyncError({ code:'23505' }, 3), false);
  assert.equal(isRetryableSyncError({ status:409 }, 3), false);
});

test('business validation and permission errors are marked for manual review', () => {
  assert.equal(isRetryableSyncError({ status:400, code:'22023', message:'invalid quantity' }), false);
  assert.equal(isRetryableSyncError({ status:401, code:'42501', message:'not owner' }), false);
});

test('sync error description retains HTTP status and database code', () => {
  assert.equal(describeSyncError({ message:'duplicate key', status:409, code:'23505' }), 'duplicate key (HTTP 409, code 23505)');
});


test('expired authentication is surfaced for owner action, not retried as a network fault', () => {
  assert.equal(isRetryableSyncError(new Error('JWT expired')), false);
});

test('SQL has unique idempotency keys for queued purchase and cash operations', async () => {
  const { readFile } = await import('node:fs/promises');
  const sql = await readFile(new URL('../SMART-POS-setup 2.sql', import.meta.url), 'utf8');
  assert.match(sql, /op_ref text primary key/i);
  assert.match(sql, /op_ref text not null unique/i);
  assert.match(sql, /client_ref text not null unique/i);
});

import { getSyncRetryDelay } from '../src/services/sync-policy.js';
test('sync retry delay grows exponentially and is capped', () => {
  assert.equal(getSyncRetryDelay(1), 1200);
  assert.equal(getSyncRetryDelay(2), 2400);
  assert.equal(getSyncRetryDelay(3), 4800);
  assert.equal(getSyncRetryDelay(20), 180000);
});
