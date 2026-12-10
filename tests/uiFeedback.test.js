import test from 'node:test';
import assert from 'node:assert/strict';
import { getScopedFeedback } from '../src/uiFeedback.js';

test('transient feedback appears only in the action scope and is hidden after navigation', () => {
  const message={type:'success',text:'Profile updated.',scope:'profile'};
  assert.equal(getScopedFeedback(message,'profile'),message);
  assert.equal(getScopedFeedback(message,'home'),null);
  assert.equal(getScopedFeedback({type:'',text:''},'profile'),null);
});
