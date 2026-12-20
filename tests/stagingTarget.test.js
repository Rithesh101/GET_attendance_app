import test from 'node:test';
import assert from 'node:assert/strict';
import { assertStagingTarget, STAGING_SUPABASE_URL } from '../scripts/stagingTarget.js';

const valid = { VITE_SUPABASE_URL: STAGING_SUPABASE_URL, VITE_SUPABASE_ANON_KEY: 'public-test-key' };

test('accepts the exact staging project and a configured public key', () => {
  assert.equal(assertStagingTarget(valid), true);
});

test('rejects missing URL and key', () => {
  for (const env of [{}, { ...valid, VITE_SUPABASE_URL: '' }, { ...valid, VITE_SUPABASE_ANON_KEY: '' }]) {
    assert.throws(() => assertStagingTarget(env), /VITE_SUPABASE/);
  }
});

test('rejects malformed, production, wrong-ref, and altered URLs', () => {
  for (const url of [
    'not a URL',
    'http://irsmmxgwzvoxlsmolhjk.supabase.co',
    'https://production.supabase.co',
    'https://wrongref.supabase.co',
    `${STAGING_SUPABASE_URL}/other`,
  ]) {
    assert.throws(() => assertStagingTarget({ ...valid, VITE_SUPABASE_URL: url }), /VITE_SUPABASE_URL/);
  }
});
