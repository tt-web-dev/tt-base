'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pokalRoundLabel } = require('./pokal-rounds');

test('Pokal round names map to display stage labels', () => {
  assert.equal(pokalRoundLabel('1. Runde'), '1. Runde');
  assert.equal(pokalRoundLabel('2. Runde'), 'Achtelfinale');
  assert.equal(pokalRoundLabel('3. Runde'), 'Viertelfinale');
  assert.equal(pokalRoundLabel('4. Runde'), 'Halbfinale');
  assert.equal(pokalRoundLabel('5. Runde'), 'Finale');
});

test('Pokal round labels tolerate whitespace/case and pass unknown stages through', () => {
  assert.equal(pokalRoundLabel('  2. runde '), 'Achtelfinale');
  assert.equal(pokalRoundLabel('Achtelfinale'), 'Achtelfinale');
  assert.equal(pokalRoundLabel('6. Runde'), '6. Runde');
  assert.equal(pokalRoundLabel(''), '');
  assert.equal(pokalRoundLabel(null), '');
});
