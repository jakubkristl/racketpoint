import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { certificatePemWrapping, importRsaPrivateKey, importRsaPublicKey, pkcs1PemFromPkcs8, spkiPem } from '../src/borica/pem';
import {
  boricaMode,
  boricaTestGatewayUrl,
  buildReversalFields,
  buildStatusFields,
  classifyBoricaResult,
  formatAmount,
  gatewayUrlForMode,
  macSource,
  readBoricaConfig,
  requestMacSource,
  responseMacSource,
  signMac,
  verifyMac,
} from '../src/borica/protocol';
import {
  applyVerifiedReversal,
  applyVerifiedSale,
  ensureBoricaSchema,
  prepareCardOrder,
  type Sql,
} from '../src/borica/store';

const terminal = 'V2800465';
const currency = 'EUR';

function openDb() {
  const database = new DatabaseSync(':memory:');
  database.exec(`
    CREATE TABLE products (
      id TEXT PRIMARY KEY,
      selling_price REAL NOT NULL,
      discount_price REAL,
      stock INTEGER NOT NULL
    );
    CREATE TABLE orders (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      full_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending',
      total_amount REAL NOT NULL,
      payment_method TEXT NOT NULL,
      payment_status TEXT NOT NULL DEFAULT 'pending',
      address TEXT,
      items TEXT NOT NULL,
      notes TEXT,
      created_at TEXT NOT NULL
    );
  `);

  const sql: Sql = {
    async get<T>(statement: string, ...params: unknown[]) {
      const row = database.prepare(statement).get(...params) as T | undefined;
      return row ?? null;
    },
    async run(statement: string, ...params: unknown[]) {
      const info = database.prepare(statement).run(...params);
      return { changes: Number(info.changes) };
    },
  };

  return { database, sql };
}

async function fixtureKeys() {
  const algorithm = {
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256',
  } as const;
  const merchant = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const borica = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const merchantPkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', merchant.privateKey));
  const merchantSpki = new Uint8Array(await crypto.subtle.exportKey('spki', merchant.publicKey));
  const boricaSpki = new Uint8Array(await crypto.subtle.exportKey('spki', borica.publicKey));
  return {
    merchant,
    borica,
    merchantPrivatePem: await importRsaPrivateKey(pkcs1PemFromPkcs8(merchantPkcs8)).then(() => pkcs1PemFromPkcs8(merchantPkcs8)),
    merchantCertificatePem: certificatePemWrapping(merchantSpki),
    boricaPublicPem: spkiPem(boricaSpki),
    boricaPrivateKey: borica.privateKey,
  };
}

async function signResponse(fields: Record<string, string>, privateKey: CryptoKey) {
  return {
    ...fields,
    P_SIGN: await signMac(responseMacSource(fields), privateKey),
  };
}

test('MAC_GENERAL matches the P-OM-41 v7 worked examples', () => {
  assert.equal(
    requestMacSource('1', {
      TERMINAL: 'V1800001',
      TRTYPE: '1',
      AMOUNT: '1.00',
      CURRENCY: 'BGN',
      ORDER: '145659',
      TIMESTAMP: '20201013115715',
      NONCE: 'FC8AC36A9FDADCB6127D273CD15DAEC3',
    }),
    '8V18000011141.003BGN6145659142020101311571532FC8AC36A9FDADCB6127D273CD15DAEC3-',
  );

  assert.equal(
    requestMacSource('24', {
      TERMINAL: 'V1800001',
      TRTYPE: '24',
      AMOUNT: '1.00',
      CURRENCY: 'BGN',
      ORDER: '145659',
      TIMESTAMP: '20201014095541',
      NONCE: '7D51498A3C22B86DD57EFB699A175714',
    }),
    '8V180000122441.003BGN61456591420201014095541327D51498A3C22B86DD57EFB699A175714-',
  );

  assert.equal(
    requestMacSource('90', {
      TERMINAL: 'V1800001',
      TRTYPE: '90',
      ORDER: '114233',
      NONCE: '622CAAA8BF20C5A21A917DCB8401C336',
    }),
    '8V1800001290611423332622CAAA8BF20C5A21A917DCB8401C336',
  );

  assert.equal(
    responseMacSource({
      ACTION: '0',
      RC: '00',
      APPROVAL: 'S19527',
      TERMINAL: 'V1800001',
      TRTYPE: '1',
      AMOUNT: '1.00',
      CURRENCY: 'BGN',
      ORDER: '170403',
      RRN: '028701253242',
      INT_REF: 'B7A68A9F37E8586E',
      TIMESTAMP: '20201013140707',
      NONCE: '22EA51788AFE61A9D814B771A8FA6379',
    }),
    '102006S195278V18000011141.003BGN61704031202870125324216B7A68A9F37E8586E--14202010131407073222EA51788AFE61A9D814B771A8FA6379-',
  );

  assert.equal(
    macSource(['3', '-24', '', 'V1800001', '90', '', 'USD', '114233', '', '', '', '', '20201016084907', 'B1A1B57F8D66EF6B604690BF7141B53C', '']),
    '133-24-8V1800001290-3USD6114233----142020101608490732B1A1B57F8D66EF6B604690BF7141B53C-',
  );
});

test('fixture keys sign and verify, and a merchant certificate must match its key', async () => {
  const keys = await fixtureKeys();
  const privateKey = await importRsaPrivateKey(keys.merchantPrivatePem);
  const source = requestMacSource('1', {
    TERMINAL: terminal,
    TRTYPE: '1',
    AMOUNT: '10.00',
    CURRENCY: currency,
    ORDER: '000123',
    TIMESTAMP: '20261208120000',
    NONCE: '00112233445566778899AABBCCDDEEFF',
  });
  const signature = await signMac(source, privateKey);
  const certificateKey = await importRsaPublicKey(keys.merchantCertificatePem);
  assert.equal(await verifyMac(source, signature, certificateKey), true);
  assert.equal(await verifyMac(`${source}x`, signature, certificateKey), false);

  const other = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const otherSpki = new Uint8Array(await crypto.subtle.exportKey('spki', other.publicKey));
  await assert.rejects(
    () => readBoricaConfig({
      BORICA_MODE: 'test',
      BORICA_TERMINAL_ID: terminal,
      BORICA_MERCHANT_ID: '2300002247',
      BORICA_TEST_PRIVATE_KEY_PEM: keys.merchantPrivatePem,
      BORICA_TEST_CERTIFICATE_PEM: certificatePemWrapping(otherSpki),
      BORICA_TEST_BORICA_PUBLIC_KEY_PEM: keys.boricaPublicPem,
    }),
    /does not match/,
  );

  assert.equal(boricaMode(undefined), 'test');
  assert.equal(boricaMode('production'), 'production');
  assert.equal(gatewayUrlForMode('test'), boricaTestGatewayUrl);
  assert.equal(gatewayUrlForMode('production'), 'https://3dsgate.borica.bg/cgi-bin/cgi_link');
  assert.equal(formatAmount(10.2), '10.20');
  assert.equal(classifyBoricaResult({ ACTION: '0', RC: '00' }), 'approved');
  assert.equal(classifyBoricaResult({ ACTION: '2', RC: '05' }), 'declined');
  assert.equal(classifyBoricaResult({ ACTION: '3', RC: '-40' }), 'inconclusive');
  assert.equal(buildStatusFields({ terminal, order: '000123', tranTrtype: '1', nonce: 'AA' }).TRTYPE, '90');
  assert.equal(buildReversalFields({
    terminal,
    merchantId: '2300002247',
    merchantName: 'Sport And Beyond EOOD',
    merchantUrl: 'https://racketpoint.bg',
    country: 'BG',
    currency,
    amount: '10.00',
    order: '000123',
    internalOrderId: 'ord_test',
    email: 'buyer@example.com',
    rrn: '123456789012',
    intRef: 'ABCDEF0123456789',
    timestamp: '20261208120000',
    nonce: '00112233445566778899AABBCCDDEEFF',
  }).TRTYPE, '24');
});

async function seedOrder() {
  const { database, sql } = openDb();
  await ensureBoricaSchema(sql);
  database.prepare('INSERT INTO products (id, selling_price, discount_price, stock) VALUES (?, ?, NULL, ?)').run('sku-1', 10, 5);
  const prepared = await prepareCardOrder(sql, {
    fullName: 'Иван Иванов',
    email: 'ivan@example.com',
    phone: '0888123456',
    city: 'София',
    address: 'ул. Пример 1',
    items: [{ sku: 'sku-1', quantity: 2 }],
  }, currency);
  return { database, sql, prepared };
}

function stockOf(database: DatabaseSync) {
  const row = database.prepare('SELECT stock FROM products WHERE id = ?').get('sku-1') as { stock: number };
  return Number(row.stock);
}

function paymentStatus(database: DatabaseSync, id: string) {
  const row = database.prepare('SELECT payment_status FROM orders WHERE id = ?').get(id) as { payment_status: string };
  return row.payment_status;
}

test('callback success marks the order paid and deducts stock once', async () => {
  const keys = await fixtureKeys();
  const { database, sql, prepared } = await seedOrder();
  assert.equal(stockOf(database), 5);
  const fields = await signResponse({
    ACTION: '0',
    RC: '00',
    APPROVAL: 'ABC123',
    TERMINAL: terminal,
    TRTYPE: '1',
    AMOUNT: prepared.amount,
    CURRENCY: currency,
    ORDER: prepared.boricaOrder,
    RRN: '123456789012',
    INT_REF: 'ABCDEF0123456789',
    TIMESTAMP: '20261208120100',
    NONCE: '00112233445566778899AABBCCDDEEFF',
  }, keys.boricaPrivateKey);

  const first = await applyVerifiedSale(sql, fields, true, { terminal, currency });
  assert.equal(first.outcome, 'approved');
  assert.equal(paymentStatus(database, prepared.id), 'approved');
  assert.equal(stockOf(database), 3);

  const second = await applyVerifiedSale(sql, fields, true, { terminal, currency });
  assert.equal(second.outcome, 'duplicate');
  assert.equal(stockOf(database), 3);
  assert.equal(paymentStatus(database, prepared.id), 'approved');
});

test('callback decline does not deduct stock', async () => {
  const keys = await fixtureKeys();
  const { database, sql, prepared } = await seedOrder();
  const fields = await signResponse({
    ACTION: '2',
    RC: '05',
    TERMINAL: terminal,
    TRTYPE: '1',
    AMOUNT: prepared.amount,
    CURRENCY: currency,
    ORDER: prepared.boricaOrder,
    TIMESTAMP: '20261208120100',
    NONCE: '00112233445566778899AABBCCDDEEFF',
  }, keys.boricaPrivateKey);

  const result = await applyVerifiedSale(sql, fields, true, { terminal, currency });
  assert.equal(result.outcome, 'declined');
  assert.equal(paymentStatus(database, prepared.id), 'failed');
  assert.equal(stockOf(database), 5);
});

test('callback with a bad signature does not change the order or the stock', async () => {
  const keys = await fixtureKeys();
  const { database, sql, prepared } = await seedOrder();
  const fields = await signResponse({
    ACTION: '0',
    RC: '00',
    APPROVAL: 'ABC123',
    TERMINAL: terminal,
    TRTYPE: '1',
    AMOUNT: prepared.amount,
    CURRENCY: currency,
    ORDER: prepared.boricaOrder,
    RRN: '123456789012',
    INT_REF: 'ABCDEF0123456789',
    TIMESTAMP: '20261208120100',
    NONCE: '00112233445566778899AABBCCDDEEFF',
  }, keys.boricaPrivateKey);
  fields.P_SIGN = `${fields.P_SIGN.slice(0, -2)}00`;

  const verified = await verifyMac(
    responseMacSource(fields),
    fields.P_SIGN,
    await importRsaPublicKey(keys.boricaPublicPem),
  );
  assert.equal(verified, false);
  const result = await applyVerifiedSale(sql, fields, verified, { terminal, currency });
  assert.equal(result.outcome, 'ignored');
  assert.equal(result.reason, 'bad-signature');
  assert.equal(paymentStatus(database, prepared.id), 'pending');
  assert.equal(stockOf(database), 5);
});

test('a verified reversal restocks once', async () => {
  const keys = await fixtureKeys();
  const { database, sql, prepared } = await seedOrder();
  const paid = await signResponse({
    ACTION: '0',
    RC: '00',
    APPROVAL: 'ABC123',
    TERMINAL: terminal,
    TRTYPE: '1',
    AMOUNT: prepared.amount,
    CURRENCY: currency,
    ORDER: prepared.boricaOrder,
    RRN: '123456789012',
    INT_REF: 'ABCDEF0123456789',
    TIMESTAMP: '20261208120100',
    NONCE: '00112233445566778899AABBCCDDEEFF',
  }, keys.boricaPrivateKey);
  await applyVerifiedSale(sql, paid, true, { terminal, currency });
  assert.equal(stockOf(database), 3);

  const reversal = await signResponse({
    ACTION: '0',
    RC: '00',
    APPROVAL: 'ABC123',
    TERMINAL: terminal,
    TRTYPE: '24',
    AMOUNT: prepared.amount,
    CURRENCY: currency,
    ORDER: prepared.boricaOrder,
    RRN: '123456789012',
    INT_REF: 'ABCDEF0123456789',
    TIMESTAMP: '20261208120200',
    NONCE: 'FFEEDDCCBBAA99887766554433221100',
  }, keys.boricaPrivateKey);
  const first = await applyVerifiedReversal(sql, reversal, true, { terminal, currency });
  assert.equal(first.outcome, 'approved');
  assert.equal(stockOf(database), 5);
  const second = await applyVerifiedReversal(sql, reversal, true, { terminal, currency });
  assert.equal(second.outcome, 'duplicate');
  assert.equal(stockOf(database), 5);
});
