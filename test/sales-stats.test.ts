import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { summarizeSales } from '../src/data/salesStats.ts';

const carboflex = {
  sku: 'POS-tecnifibre-carboflex-125-x-speed',
  name: 'Tecnifibre Carboflex 125 X-Speed',
  priceEur: 99,
  costEur: 60,
};

describe('admin sales stats', () => {
  it('counts the delivered onsite order and a pending website order in euros', () => {
    const summary = summarizeSales(
      [
        {
          status: 'Delivered',
          createdAt: '2026-12-02T07:05:22.838Z',
          totalAmount: 99,
          items: [{ sku: carboflex.sku, quantity: 1, priceEur: 99 }],
        },
        {
          status: 'Pending',
          createdAt: '2026-12-06T12:28:59.981Z',
          totalAmount: 109.95,
          items: [{ sku: '12CAR125HE', quantity: 1, priceEur: 109.95 }],
        },
        {
          status: 'Cancelled',
          createdAt: '2026-12-01T10:00:00.000Z',
          totalAmount: 500,
          items: [{ sku: carboflex.sku, quantity: 1, priceEur: 500 }],
        },
      ],
      [carboflex, { sku: '12CAR125HE', name: 'Carboflex', priceEur: 109.95, costEur: 70 }],
    );

    assert.equal(summary.itemsSold, 2);
    assert.equal(summary.revenue, 208.95);
    assert.equal(summary.cost, 130);
    assert.equal(Number(summary.profit.toFixed(2)), 78.95);
    assert.equal(summary.monthlyProfit.length, 1);
    assert.equal(summary.monthlyProfit[0]?.month, '2026-12');
  });

  it('does not drop an onsite sale because the timestamp has no T separator', () => {
    const summary = summarizeSales(
      [
        {
          status: 'Delivered',
          createdAt: '2026-12-02 07:05:22',
          totalAmount: 99,
          items: [{ sku: carboflex.sku, quantity: 1, priceEur: 99 }],
        },
      ],
      [carboflex],
    );

    assert.equal(summary.itemsSold, 1);
    assert.equal(summary.revenue, 99);
    assert.equal(summary.monthlyProfit[0]?.month, '2026-12');
  });

  it('keeps a sale with a missing line price by using the order total in euros', () => {
    const summary = summarizeSales(
      [
        {
          status: 'Delivered',
          createdAt: 'not-a-date',
          totalAmount: 99,
          items: [],
        },
      ],
      [],
    );

    assert.equal(summary.itemsSold, 1);
    assert.equal(summary.revenue, 99);
    assert.equal(summary.monthlyProfit.length, 0);
  });
});
