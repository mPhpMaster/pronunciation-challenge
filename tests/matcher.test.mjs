import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize, matchWord, metaphone } from '../lib/matcher.mjs';

test('normalize', () => {
  assert.equal(normalize('  Worcester-Shire! '), 'worcestershire');
  assert.equal(normalize('الْمُسْتَشْفَى', 'ar'), 'مستشفي');
});
test('exact & variants', () => {
  assert.ok(matchWord('worcester shire', 'Worcestershire').ok);
  assert.ok(matchWord('wooster shire sauce', 'Worcestershire', { variants: ['woostershire'] }).ok);
  assert.ok(matchWord('kernel', 'Colonel', { variants: ['kernel'] }).ok);
  assert.ok(matchWord('I said banana', 'banana').ok);
});
test('levenshtein 80%', () => {
  assert.ok(matchWord('choclate', 'chocolate').ok);
  assert.ok(!matchWord('cheese', 'chocolate').ok);
  assert.ok(!matchWord('apple', 'banana').ok);
  assert.ok(!matchWord('', 'banana').ok);
});
test('phonetic', () => {
  assert.equal(metaphone('knight'), metaphone('night'));
  assert.ok(matchWord('fone', 'phone').ok);
});
test('arabic', () => {
  assert.ok(matchWord('المستشفيات', 'مستشفيات', { lang: 'ar-SA' }).ok);
  assert.ok(matchWord('استراتيجيه', 'استراتيجية', { lang: 'ar-SA' }).ok);
  assert.ok(!matchWord('سيارة', 'مستشفيات', { lang: 'ar-SA' }).ok);
});
test('anti-spam: too many words rejected', () => {
  assert.ok(!matchWord('apple banana cherry grape lemon chocolate pizza', 'chocolate').ok);
  assert.ok(matchWord('um chocolate', 'chocolate').ok);
});
