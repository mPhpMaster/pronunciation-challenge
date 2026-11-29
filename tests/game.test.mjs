import test from 'node:test';
import assert from 'node:assert/strict';
// game.ts is TypeScript; the judge logic is exercised end-to-end in the browser test.
import { normalize } from '../lib/matcher.mjs';
test('normalize keeps rhymes distinct', () => {
  assert.notEqual(normalize('cat'), normalize('hat'));
  assert.equal(normalize('قطه', 'ar'), normalize('قطة', 'ar'));
});
