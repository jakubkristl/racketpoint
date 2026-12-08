import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CARBOFLEX_125_XSPEED_ARTICLE,
  CARBOFLEX_125_XSPEED_CLUB_SKU,
  CARBOFLEX_125_XSPEED_FINAL_STOCK,
  HEAD_CYBER_TOUR_ARTICLE,
  CARBOFLEX_OWNER_ADJUSTMENT_REASON,
  planCarboflexOnHand,
  stockAfterCatalogSync,
} from '../src/clubStockGuard.ts';

test('owner adjustment reason is exact', () => {
  assert.equal(
    CARBOFLEX_OWNER_ADJUSTMENT_REASON,
    'Owner-confirmed: 3 received (Squashpoint inv. 248301) − 1 sold = 2',
  );
  assert.equal(CARBOFLEX_OWNER_ADJUSTMENT_REASON.includes('−'), true);
});

test('intake, sale, and adjustment always finish at 2', () => {
  for (const stockBefore of [0, 1, 2, 12, 5]) {
    const plan = planCarboflexOnHand(stockBefore);
    assert.equal(plan.afterIntake, stockBefore + 3);
    assert.equal(plan.afterSale, stockBefore + 2);
    assert.equal(plan.adjustmentDelta, 2 - plan.afterSale);
    assert.equal(plan.finalStock, CARBOFLEX_125_XSPEED_FINAL_STOCK);
  }
});

test('squashpoint seed stock cannot replace a pinned quantity', () => {
  assert.equal(stockAfterCatalogSync({
    sku: CARBOFLEX_125_XSPEED_ARTICLE,
    existingStock: 2,
    incomingStock: 12,
    overwriteStock: true,
  }), 2);

  assert.equal(stockAfterCatalogSync({
    sku: CARBOFLEX_125_XSPEED_CLUB_SKU,
    existingStock: 0,
    incomingStock: 1,
    overwriteStock: true,
  }), 0);

  assert.equal(stockAfterCatalogSync({
    sku: CARBOFLEX_125_XSPEED_ARTICLE,
    existingStock: null,
    incomingStock: 12,
    overwriteStock: true,
  }), 0);

  assert.equal(stockAfterCatalogSync({
    sku: HEAD_CYBER_TOUR_ARTICLE,
    existingStock: 2,
    incomingStock: 10,
    overwriteStock: true,
  }), 2);

  assert.equal(stockAfterCatalogSync({
    sku: HEAD_CYBER_TOUR_ARTICLE,
    existingStock: null,
    incomingStock: 10,
    overwriteStock: true,
  }), 0);
});

test('other products still follow the catalog sync stock rules', () => {
  assert.equal(stockAfterCatalogSync({
    sku: '214152',
    existingStock: 3,
    incomingStock: 10,
    overwriteStock: false,
  }), 3);

  assert.equal(stockAfterCatalogSync({
    sku: '214152',
    existingStock: 3,
    incomingStock: 10,
    overwriteStock: true,
  }), 10);

  assert.equal(stockAfterCatalogSync({
    sku: '214152',
    existingStock: null,
    incomingStock: 10,
    overwriteStock: false,
  }), 10);
});
