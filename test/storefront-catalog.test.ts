import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { products, storefrontExcludedSkus, type Product } from '../src/data/catalog.ts';
import { assembleStorefrontCatalog } from '../src/data/store.ts';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function catalogProduct(overrides: Partial<Product> & Pick<Product, 'sku' | 'name'>): Product {
  return {
    categorySlug: 'squash',
    type: 'Accessory',
    brand: 'Head',
    details: overrides.name,
    badges: [],
    imageUrl: 'https://cdn.example.test/product.jpg',
    ...overrides,
  };
}

function skusOf(items: Product[]) {
  return items.map((product) => product.sku);
}

describe('storefront catalog', () => {
  it('does not sell the 37 products missing from D1', () => {
    assert.equal(storefrontExcludedSkus.size, 37);
    for (const product of products) {
      assert.equal(storefrontExcludedSkus.has(product.sku), false, product.sku);
    }

    assert.equal(products.some((product) => product.sku === 'POS-dunlop-mens-indoor-crew-socks'), false);
    assert.equal(products.some((product) => product.sku === 'POS-unsquashable-miguel-rodriguez-one20'), true);
    assert.equal(products.filter((product) => product.sku.startsWith('POS-')).length, 34);
  });

  it('lists each squashpoint id once and keeps the live D1 price and stock', () => {
    const rows = JSON.parse(readFileSync(path.join(rootDir, 'public/imports/squashpoint-products.json'), 'utf8')) as Array<{
      id: string;
      title: string;
      selling_price: number;
      stock: number;
    }>;
    assert.equal(rows.length, 500);
    const uniqueImportedIds = new Set(rows.map((row) => String(row.id)));
    assert.equal(uniqueImportedIds.size, 469);

    const liveWristband = catalogProduct({
      sku: '285050',
      name: 'Head Wristband 2,5" - 2 Pack',
      priceEur: 10,
      stock: 10,
    });
    const liveClubRacket = catalogProduct({
      sku: 'POS-unsquashable-miguel-rodriguez-one20',
      name: 'Unsquashable MIGUEL RODRÍGUEZ ONE20 Limited Edition',
      brand: 'Unsquashable',
      type: 'Racket',
      priceEur: 115,
      stock: 3,
    });
    const imported = rows.map((row) => catalogProduct({
      sku: String(row.id),
      name: String(row.title),
      priceEur: Number(row.selling_price),
      stock: Number(row.stock),
    }));

    const assembled = assembleStorefrontCatalog([liveWristband, liveClubRacket], imported);
    const assembledSkus = skusOf(assembled);

    assert.equal(new Set(assembledSkus).size, assembledSkus.length);
    assert.equal(assembled.filter((product) => product.sku === '285050').length, 1);
    assert.equal(assembled.filter((product) => product.sku === 'USQR24011').length, 1);
    assert.equal(assembled.filter((product) => product.sku === 'POS-unsquashable-miguel-rodriguez-one20').length, 1);

    const wristband = assembled.find((product) => product.sku === '285050');
    assert.ok(wristband);
    assert.equal(wristband.name, liveWristband.name);
    assert.equal(wristband.priceEur, 10);
    assert.equal(wristband.stock, 10);

    const clubRacket = assembled.find((product) => product.sku === 'POS-unsquashable-miguel-rodriguez-one20');
    assert.ok(clubRacket);
    assert.equal(clubRacket.priceEur, 115);
    assert.equal(clubRacket.stock, 3);

    const duplicateWithoutLiveRow = assembled.find((product) => product.sku === '283401');
    assert.ok(duplicateWithoutLiveRow);
    assert.equal(assembled.filter((product) => product.sku === '283401').length, 1);
    assert.equal(duplicateWithoutLiveRow.priceEur, 39.95);
    assert.equal(duplicateWithoutLiveRow.stock, 0);

    for (const sku of storefrontExcludedSkus) {
      assert.equal(assembledSkus.includes(sku), false, sku);
    }

    const cottonTee = assembled.find((product) => product.sku === 'POS-tecnifibre-team-cotton-tee');
    assert.ok(cottonTee);
    assert.equal(cottonTee.priceEur, 20);
    assert.equal(assembled.filter((product) => product.sku === 'POS-tecnifibre-team-cotton-tee').length, 1);
  });
});
