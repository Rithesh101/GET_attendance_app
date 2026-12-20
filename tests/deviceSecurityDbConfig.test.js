import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertAttendanceExecutorSession,
  connectWithTimeout,
  createAttendanceDatabaseUrl,
  withAttendanceExecutor,
} from '../supabase/functions/device-security/dbSecurity.js';

const validRemote = {
  databaseUrl: 'postgresql://placeholder@db.project-ref.supabase.co:5432/postgres',
  databaseUser: 'attendance_executor',
  databasePassword: 'synthetic-test-only-value',
  supabaseUrl: 'https://project-ref.supabase.co',
};

test('remote database config pins executor, project endpoint, verify-full TLS and server timeouts', () => {
  const url = new URL(createAttendanceDatabaseUrl(validRemote));
  assert.equal(url.username, 'attendance_executor');
  assert.equal(url.hostname, 'db.project-ref.supabase.co');
  assert.equal(url.port, '5432');
  assert.equal(url.searchParams.get('sslmode'), 'verify-full');
  assert.equal(url.searchParams.get('options'), '-c statement_timeout=8000 -c lock_timeout=3000');
});

test('unexpected or missing attendance executor usernames fail closed', () => {
  assert.throws(() => createAttendanceDatabaseUrl({ ...validRemote, databaseUser: 'postgres' }));
  assert.throws(() => createAttendanceDatabaseUrl({ ...validRemote, databaseUser: '' }));
});

test('missing connection settings fail closed without echoing their values', () => {
  assert.throws(() => createAttendanceDatabaseUrl({ ...validRemote, databasePassword: '' }));
  assert.throws(() => createAttendanceDatabaseUrl({ ...validRemote, databaseUrl: 'not a URL' }), /configuration is invalid/);
});

test('remote connection upgrades a weaker supplied TLS preference to verify-full', () => {
  const url = new URL(createAttendanceDatabaseUrl({
    ...validRemote,
    databaseUrl: `${validRemote.databaseUrl}?sslmode=require`,
  }));
  assert.equal(url.searchParams.get('sslmode'), 'verify-full');
});

test('remote database hostname must match the configured Supabase project', () => {
  assert.throws(() => createAttendanceDatabaseUrl({
    ...validRemote,
    databaseUrl: 'postgresql://placeholder@db.other-project.supabase.co:5432/postgres',
  }));
});

test('invalid database ports are rejected', () => {
  assert.throws(() => createAttendanceDatabaseUrl({
    ...validRemote,
    databaseUrl: 'postgresql://placeholder@db.project-ref.supabase.co:6543/postgres',
  }));
});

test('approved local loopback configuration uses plaintext only for loopback', () => {
  const url = new URL(createAttendanceDatabaseUrl({
    databaseUrl: 'postgresql://placeholder@127.0.0.1:54322/postgres',
    databaseUser: 'attendance_executor',
    databasePassword: 'synthetic-test-only-value',
    supabaseUrl: 'http://127.0.0.1:54321',
  }));
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.port, '54322');
  assert.equal(url.searchParams.get('sslmode'), 'disable');
});

test('local Supabase gateway alias is accepted only with loopback database routing', () => {
  const url = new URL(createAttendanceDatabaseUrl({
    databaseUrl: 'postgresql://placeholder@127.0.0.1:54322/postgres',
    databaseUser: 'attendance_executor',
    databasePassword: 'synthetic-test-only-value',
    supabaseUrl: 'http://kong:8000',
  }));
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.searchParams.get('sslmode'), 'disable');
});

test('local Supabase Docker database alias is accepted only with a local API origin', () => {
  const url = new URL(createAttendanceDatabaseUrl({
    databaseUrl: 'postgresql://placeholder@db:5432/postgres',
    databaseUser: 'attendance_executor',
    databasePassword: 'synthetic-test-only-value',
    supabaseUrl: 'http://kong:8000',
  }));
  assert.equal(url.hostname, 'db');
  assert.equal(url.port, '5432');
  assert.equal(url.searchParams.get('sslmode'), 'disable');
  assert.throws(() => createAttendanceDatabaseUrl({
    databaseUrl: 'postgresql://placeholder@db:5432/postgres',
    databaseUser: 'attendance_executor',
    databasePassword: 'synthetic-test-only-value',
    supabaseUrl: 'https://project-ref.supabase.co',
  }));
});

test('other Docker aliases and non-loopback HTTP endpoints cannot use plaintext mode', () => {
  assert.throws(() => createAttendanceDatabaseUrl({
    databaseUrl: 'postgresql://placeholder@database:5432/postgres',
    databaseUser: 'attendance_executor',
    databasePassword: 'synthetic-test-only-value',
    supabaseUrl: 'http://kong:8000',
  }));
});

test('session identity check accepts only the dedicated executor', () => {
  assert.doesNotThrow(() => assertAttendanceExecutorSession('attendance_executor'));
  assert.throws(() => assertAttendanceExecutorSession('postgres'));
  assert.throws(() => assertAttendanceExecutorSession(undefined));
});

function fakePool(sessionUser = 'attendance_executor') {
  const state = { released: 0, called: 0 };
  return {
    state,
    async connect() {
      return {
        async queryObject(strings) {
          state.called++;
          assert.match(strings.join(''), /session_user/);
          return { rows: [{ session_user: sessionUser }] };
        },
        release() { state.released++; },
      };
    },
  };
}

test('session identity is checked before RPC work and the connection releases on success', async () => {
  const pool = fakePool();
  const result = await withAttendanceExecutor(pool, async () => 'ok');
  assert.equal(result, 'ok');
  assert.equal(pool.state.called, 1);
  assert.equal(pool.state.released, 1);
});

test('identity mismatch blocks RPC work and releases the connection', async () => {
  const pool = fakePool('postgres');
  let invoked = false;
  await assert.rejects(withAttendanceExecutor(pool, async () => { invoked = true; }));
  assert.equal(invoked, false);
  assert.equal(pool.state.released, 1);
});

test('RPC failure releases the connection', async () => {
  const pool = fakePool();
  await assert.rejects(withAttendanceExecutor(pool, async () => { throw new Error('synthetic failure'); }));
  assert.equal(pool.state.released, 1);
});

test('timed-out acquisition releases a connection if it arrives later', async () => {
  let released = 0;
  const pool = { connect: () => new Promise((resolve) => setTimeout(() => resolve({ release() { released++; } }), 20)) };
  await assert.rejects(connectWithTimeout(pool, 2), /timed out/);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(released, 1);
});
