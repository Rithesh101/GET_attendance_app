import test from 'node:test';
import assert from 'node:assert/strict';
import { validateNewPassword } from '../src/passwordPolicy.js';

test('password policy matches the configured length and character requirements', () => {
  assert.match(validateNewPassword('short1A', 'short1A'), /8 characters/);
  assert.match(validateNewPassword('lowercase1', 'lowercase1'), /uppercase/);
  assert.match(validateNewPassword('UPPERCASE1', 'UPPERCASE1'), /lowercase/);
  assert.match(validateNewPassword('NoDigitsHere', 'NoDigitsHere'), /number/);
  assert.equal(validateNewPassword('ValidPass1', 'ValidPass1'), '');
  assert.match(validateNewPassword('ValidPass1', 'ValidPass2'), /do not match/);
});
