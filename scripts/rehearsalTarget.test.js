import test from 'node:test';
import assert from 'node:assert/strict';
import { assertRehearsalTarget, REHEARSAL_SUPABASE_URL } from './rehearsalTarget.js';

const valid = {
  VITE_SUPABASE_URL: REHEARSAL_SUPABASE_URL,
  VITE_SUPABASE_ANON_KEY: 'sb_publishable_rehearsal_example',
  VITE_DEVICE_SECURITY_MODE: 'enrollment',
};

test('accepts the isolated rehearsal project in enrollment mode', () => {
  assert.equal(assertRehearsalTarget(valid), true);
});

test('rejects staging and production Supabase targets', () => {
  for (const url of [
    'https://irsmmxgwzvoxlsmolhjk.supabase.co',
    'https://hvncsmosxmyrnrwrouao.supabase.co',
  ]) {
    assert.throws(() => assertRehearsalTarget({ ...valid, VITE_SUPABASE_URL: url }), /isolated rehearsal/);
  }
});

test('rejects missing or non-enrollment device-security mode', () => {
  assert.throws(() => assertRehearsalTarget({ ...valid, VITE_DEVICE_SECURITY_MODE: 'legacy' }), /enrollment/);
  assert.throws(() => assertRehearsalTarget({ ...valid, VITE_DEVICE_SECURITY_MODE: undefined }), /enrollment/);
});

test('rejects Supabase secret keys in the browser build', () => {
  assert.throws(() => assertRehearsalTarget({ ...valid, VITE_SUPABASE_ANON_KEY: 'sb_secret_do_not_use' }), /must use a publishable/);
});

test('rejects an invalid project URL', () => {
  assert.throws(() => assertRehearsalTarget({ ...valid, VITE_SUPABASE_URL: 'http://fntvrfaqxmangctugzhi.supabase.co' }), /isolated rehearsal/);
});
