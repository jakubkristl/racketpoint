#!/usr/bin/env node
/**
 * Post-deploy check for the 21, 23, and 28 November 2026 onsite records.
 * Usage: node scripts/verify-onsite-nov21-23-28.mjs [baseUrl]
 *
 * These records are applied by the worker on the first request after deploy.
 * They are not in the database until that deploy is live.
 */
const base = (process.argv[2] || 'https://racketpoint.bg').replace(/\/$/, '');
const ADJUSTMENT_REASON = 'Owner-confirmed: 3 received (Squashpoint inv. 248301) − 1 sold = 2';

async function getJson(path) {
  const response = await fetch(`${base}${path}`);
  const body = await response.json();
  if (!response.ok) {
    throw new Error(`${path} HTTP ${response.status}: ${JSON.stringify(body)}`);
  }
  return body;
}

function line(details, sku) {
  return (details?.lines ?? []).find((item) => item.sku === sku);
}

async function main() {
  const nov21 = await getJson('/api/admin/onsite-sale-nov21');
  const invoice = await getJson('/api/admin/invoice-248301');
  const nov28 = await getJson('/api/admin/onsite-sale-nov28');
  const products = await getJson('/api/products');
  const byId = new Map(products.map((product) => [product.id, product]));

  let ok = true;
  const fail = (message) => {
    console.error(message);
    ok = false;
  };

  console.log('nov21:', JSON.stringify(nov21, null, 2));
  console.log('invoice248301:', JSON.stringify(invoice, null, 2));
  console.log('nov28:', JSON.stringify(nov28, null, 2));

  if (!nov21.applied) {
    fail('21 Nov sale is not applied');
  } else if (nov21.details?.orderId !== 'ord_onsite-2026-11-21-cyber-tour-one20') {
    fail(`unexpected 21 Nov order id ${nov21.details?.orderId}`);
  } else if (Number(nov21.details?.totalAmount) !== 213) {
    fail(`21 Nov total is ${nov21.details?.totalAmount}, expected 213`);
  } else {
    const cyber = line(nov21.details, '213054');
    const one20 = line(nov21.details, 'POS-unsquashable-miguel-rodriguez-one20');
    console.log(`21 Nov cyber: €${cyber?.priceEur} × ${cyber?.quantity}, stock ${cyber?.stockBefore} -> ${cyber?.stockAfter}, deducted=${cyber?.deducted}`);
    console.log(`21 Nov one20: €${one20?.priceEur} × ${one20?.quantity}, stock ${one20?.stockBefore} -> ${one20?.stockAfter}, deducted=${one20?.deducted}, shelf=${one20?.sellingPrice}`);
    if (!cyber || Number(cyber.priceEur) !== 49 || Number(cyber.quantity) !== 2) {
      fail('21 Nov Head Cyber Tour line is not 2 × €49');
    } else if (cyber.deducted && Number(cyber.stockAfter) !== Number(cyber.stockBefore) - 2) {
      fail('21 Nov Head Cyber Tour stock delta is not −2');
    }
    if (!one20 || Number(one20.priceEur) !== 115 || Number(one20.quantity) !== 1) {
      fail('21 Nov One20 line is not 1 × €115');
    } else if (Number(one20.sellingPrice) !== 115) {
      fail(`One20 shelf changed: ${one20.sellingPrice}`);
    } else if (Number(one20.stockBefore) === 0 && (one20.deducted || Number(one20.stockAfter) !== 0)) {
      fail('One20 was already at 0 and should not have been driven negative');
    }
    if (Number(cyber?.sellingPrice) !== 49) {
      fail(`Head Cyber Tour shelf changed: ${cyber?.sellingPrice}`);
    }
  }

  if (!invoice.applied) {
    fail('invoice 248301 is not applied');
  } else {
    const article = invoice.details?.article;
    const adjustment = invoice.details?.adjustment;
    const intake = invoice.details?.intake;
    const sale = invoice.details?.sale;
    const club = invoice.details?.clubDuplicate;
    console.log(`intake: ${intake?.movementId} delta ${intake?.delta} ${intake?.reason}`);
    console.log(`sale: ${sale?.orderId} total ${sale?.totalAmount}`);
    console.log(`adjust: delta ${adjustment?.delta} ${adjustment?.reason}`);
    console.log(`12CAR125SG stock ${article?.stockBefore} -> ${article?.stockAfter} sell ${article?.sellingPrice} cost ${article?.costBefore} -> ${article?.costAfter}`);
    console.log(`club duplicate stock ${club?.stockBefore} -> ${club?.stockAfter} sell ${club?.sellingPrice}`);
    if (intake?.movementId !== 'sm_invoice-248301-12CAR125SG' || Number(intake?.delta) !== 3) {
      fail('intake movement is not +3 for invoice 248301');
    }
    if (!String(intake?.reason ?? '').includes('248301') || !String(intake?.reason ?? '').includes('102812')) {
      fail('intake reason does not reference invoice 248301 and order 102812');
    }
    if (sale?.orderId !== 'ord_onsite-2026-11-23-carboflex-125-x-speed' || Number(sale?.totalAmount) !== 99) {
      fail('23 Nov sale is not 1 × €99');
    }
    if (adjustment?.reason !== ADJUSTMENT_REASON) {
      fail(`adjustment reason mismatch: ${adjustment?.reason}`);
    }
    if (Number(article?.stockAfter) !== 2) {
      fail(`12CAR125SG stock after migration is ${article?.stockAfter}, expected 2`);
    }
    if (Number(article?.sellingPrice) !== 179.99) {
      fail(`12CAR125SG shelf changed: ${article?.sellingPrice}`);
    }
    const liveArticle = byId.get('12CAR125SG');
    const liveClub = byId.get('POS-tecnifibre-carboflex-125-x-speed');
    console.log(`live 12CAR125SG stock=${liveArticle?.stock} sell=${liveArticle?.sellingPrice} discount=${liveArticle?.discountPrice} cost=${liveArticle?.costPrice}`);
    console.log(`live club stock=${liveClub?.stock} sell=${liveClub?.sellingPrice} cost=${liveClub?.costPrice}`);
    if (!liveArticle || Number(liveArticle.stock) !== 2) {
      fail(`live 12CAR125SG stock is ${liveArticle?.stock}, expected 2`);
    }
    if (liveClub && Number(liveClub.stock) !== 0) {
      fail(`club duplicate stock is ${liveClub.stock}, expected 0 so the only on-hand quantity is 2`);
    }
    if (liveClub && Number(liveClub.sellingPrice) !== 109) {
      fail(`club shelf changed: ${liveClub.sellingPrice}`);
    }
  }

  if (!nov28.applied) {
    fail('28 Nov sale is not applied');
  } else if (nov28.details?.orderId !== 'ord_onsite-2026-11-28-head-cyber-tour') {
    fail(`unexpected 28 Nov order id ${nov28.details?.orderId}`);
  } else if (Number(nov28.details?.totalAmount) !== 49) {
    fail(`28 Nov total is ${nov28.details?.totalAmount}, expected 49`);
  } else {
    const cyber = line(nov28.details, '213054');
    console.log(`28 Nov cyber: €${cyber?.priceEur} × ${cyber?.quantity}, stock ${cyber?.stockBefore} -> ${cyber?.stockAfter}, deducted=${cyber?.deducted}`);
    if (!cyber || Number(cyber.priceEur) !== 49 || Number(cyber.quantity) !== 1) {
      fail('28 Nov Head Cyber Tour line is not 1 × €49');
    } else if (cyber.deducted && Number(cyber.stockAfter) !== Number(cyber.stockBefore) - 1) {
      fail('28 Nov Head Cyber Tour stock delta is not −1');
    }
  }

  const liveCyber = byId.get('213054');
  const nov21Cyber = line(nov21.details, '213054');
  const nov28Cyber = line(nov28.details, '213054');
  console.log(`live Head Cyber Tour stock=${liveCyber?.stock} sell=${liveCyber?.sellingPrice}`);
  if (nov21Cyber?.deducted && nov28Cyber?.deducted && liveCyber) {
    const expected = Number(nov21Cyber.stockBefore) - 3;
    if (Number(liveCyber.stock) !== expected) {
      fail(`Head Cyber Tour live stock ${liveCyber.stock} is not ${nov21Cyber.stockBefore} − 3`);
    }
  }

  if (!ok) {
    process.exitCode = 1;
    return;
  }

  console.log('ok');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
