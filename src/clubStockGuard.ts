/**
 * Club-confirmed on-hand quantities. Catalog sync must not copy a seed stock over them.
 *
 * Carboflex 125 X-Speed: the Squashpoint seed still says article 12CAR125SG has 12.
 * That figure is not the club count. The invoice migration sets 2, and the duplicate
 * club listing stays at 0.
 *
 * Head Cyber Tour (213054): the shelf count on 8 Dec 2026 is 2. The catalogue
 * seed records that quantity. Sync keeps the quantity already in D1, so a later
 * sale is not written back to the seed number.
 */

export const CARBOFLEX_125_XSPEED_ARTICLE = '12CAR125SG';
/** Separate club listing of the same racket. It must not add a second pile of units. */
export const CARBOFLEX_125_XSPEED_CLUB_SKU = 'POS-tecnifibre-carboflex-125-x-speed';
/** Head Cyber Tour. Shelf count 8 Dec 2026 is 2. */
export const HEAD_CYBER_TOUR_ARTICLE = '213054';
export const CARBOFLEX_125_XSPEED_FINAL_STOCK = 2;
export const CARBOFLEX_INTAKE_QUANTITY = 3;
export const CARBOFLEX_SALE_QUANTITY = 1;

/** Exact audit text. The dash before "1 sold" is U+2212 MINUS SIGN. */
export const CARBOFLEX_OWNER_ADJUSTMENT_REASON =
  'Owner-confirmed: 3 received (Squashpoint inv. 248301) − 1 sold = 2';

const PINNED_STOCK_SKUS = new Set<string>([
  CARBOFLEX_125_XSPEED_ARTICLE,
  CARBOFLEX_125_XSPEED_CLUB_SKU,
  HEAD_CYBER_TOUR_ARTICLE,
]);

export function isSquashpointStockPinned(sku: string) {
  return PINNED_STOCK_SKUS.has(sku);
}

export function planCarboflexOnHand(stockBefore: number) {
  const afterIntake = stockBefore + CARBOFLEX_INTAKE_QUANTITY;
  const afterSale = afterIntake - CARBOFLEX_SALE_QUANTITY;
  const adjustmentDelta = CARBOFLEX_125_XSPEED_FINAL_STOCK - afterSale;
  return {
    stockBefore,
    afterIntake,
    afterSale,
    adjustmentDelta,
    finalStock: afterSale + adjustmentDelta,
  };
}

/**
 * Stock written by a Squashpoint / club catalog upsert.
 * Pinned rows keep the quantity already in D1. A pinned row that does not exist yet
 * is inserted at 0, never at the seed quantity, so article 12CAR125SG cannot appear with 12.
 */
export function stockAfterCatalogSync(input: {
  sku: string;
  existingStock: number | null;
  incomingStock: number;
  overwriteStock: boolean;
}) {
  if (isSquashpointStockPinned(input.sku)) {
    return input.existingStock == null ? 0 : input.existingStock;
  }

  if (input.overwriteStock || input.existingStock == null) {
    return input.incomingStock;
  }

  return input.existingStock;
}
