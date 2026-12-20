import test from 'node:test';
import assert from 'node:assert/strict';
import { assertProductionTarget, PRODUCTION_SUPABASE_URL, STAGING_SUPABASE_URL } from '../scripts/productionTarget.js';

const valid = {
  VITE_SUPABASE_URL: PRODUCTION_SUPABASE_URL,
  VITE_SUPABASE_ANON_KEY: 'public-test-key',
};

test('accepts only the approved production Supabase origin', () => {
  assert.equal(assertProductionTarget(valid), true);
});

test('rejects staging Supabase as a production target', () => {
  assert.throws(
    () => assertProductionTarget({ ...valid, VITE_SUPABASE_URL: STAGING_SUPABASE_URL }),
    /approved production Supabase project/,
  );
});

test('rejects missing production configuration', () => {
  assert.throws(() => assertProductionTarget({}), /requires VITE_SUPABASE_URL/);
});

test('rejects non-HTTPS or URL path overrides', () => {
  assert.throws(() => assertProductionTarget({ ...valid, VITE_SUPABASE_URL: 'http://hvncsmosxmyrnrwrouao.supabase.co' }));
  assert.throws(() => assertProductionTarget({ ...valid, VITE_SUPABASE_URL: PRODUCTION_SUPABASE_URL + '/unexpected' }));
});
