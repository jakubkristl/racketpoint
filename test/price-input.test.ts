import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parsePositivePriceEuros, parsePriceInputToCents, parsePriceInputToEuros } from '../src/data/priceInput.ts';

describe('admin price input', () => {
  it('converts 109.00 to 10900 cents and 109 euros, not €10900', () => {
    assert.equal(parsePriceInputToCents('109.00'), 10900);
    assert.equal(parsePriceInputToEuros('109.00'), 109);
    assert.notEqual(parsePriceInputToEuros('109.00'), 10900);
  });

  it('accepts a comma decimal separator', () => {
    assert.equal(parsePriceInputToCents('109,00'), 10900);
    assert.equal(parsePriceInputToEuros('109,50'), 109.5);
    assert.equal(parsePriceInputToEuros('109,00 €'), 109);
  });

  it('keeps a single fractional digit and whole euros', () => {
    assert.equal(parsePriceInputToCents('10.5'), 1050);
    assert.equal(parsePriceInputToEuros('79'), 79);
  });

  it('uses the last separator as the decimal mark', () => {
    assert.equal(parsePriceInputToEuros('1.099,50'), 1099.5);
    assert.equal(parsePriceInputToEuros('1,099.50'), 1099.5);
  });

  it('rejects empty, negative, and non-numeric prices', () => {
    assert.equal(parsePriceInputToEuros(''), null);
    assert.equal(parsePriceInputToEuros('abc'), null);
    assert.equal(parsePositivePriceEuros('0'), null);
    assert.equal(parsePositivePriceEuros('0,00'), null);
    assert.equal(parsePositivePriceEuros('-5'), null);
    assert.equal(parsePositivePriceEuros('109.00'), 109);
  });
});
