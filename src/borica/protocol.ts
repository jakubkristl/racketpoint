import { importRsaPrivateKey, importRsaPublicKey, rsaModulus } from './pem';

/** P-OM-41 v7 section 2.1. The mode switch picks one of these and defaults to test. */
export const boricaTestGatewayUrl = 'https://3dsgate-dev.borica.bg/cgi-bin/cgi_link';
export const boricaProductionGatewayUrl = 'https://3dsgate.borica.bg/cgi-bin/cgi_link';

/** Apex origin. www.racketpoint.bg redirects here. */
export const shopOrigin = 'https://racketpoint.bg';

/**
 * Browser return registered as BACKREF for the terminal.
 * v7 section 2 / 6.1: APGW posts the result to this URL through the cardholder browser.
 * v7 table 1 does not include BACKREF as a form field, so it is not sent in the payment form.
 */
export const boricaBrowserReturnPath = '/api/payments/borica/callback';
export const boricaBrowserReturnUrl = `${shopOrigin}${boricaBrowserReturnPath}`;
export const boricaCustomerResultPath = '/payments/borica/result';

const saleRequestMacFields = ['TERMINAL', 'TRTYPE', 'AMOUNT', 'CURRENCY', 'ORDER', 'TIMESTAMP', 'NONCE'] as const;
const statusRequestMacFields = ['TERMINAL', 'TRTYPE', 'ORDER', 'NONCE'] as const;
const responseMacFields = [
  'ACTION', 'RC', 'APPROVAL', 'TERMINAL', 'TRTYPE', 'AMOUNT', 'CURRENCY', 'ORDER',
  'RRN', 'INT_REF', 'PARES_STATUS', 'ECI', 'TIMESTAMP', 'NONCE',
] as const;

const textEncoder = new TextEncoder();

export type BoricaMode = 'test' | 'production';

export type BoricaConfig = {
  mode: BoricaMode;
  gatewayUrl: string;
  terminal: string;
  merchantId: string;
  merchantName: string;
  merchantUrl: string;
  country: string;
  currency: string;
  privateKey: CryptoKey;
  boricaPublicKey: CryptoKey;
};

type EnvSource = object;

function envValue(env: EnvSource, key: string) {
  const value = (env as Record<string, unknown>)[key];
  return typeof value === 'string' ? value.trim() : '';
}

export function boricaMode(value: string | undefined): BoricaMode {
  return value?.trim().toLowerCase() === 'production' ? 'production' : 'test';
}

export function gatewayUrlForMode(mode: BoricaMode) {
  return mode === 'production' ? boricaProductionGatewayUrl : boricaTestGatewayUrl;
}

/**
 * MAC_GENERAL byte string from P-OM-41 v7 sections 5.7, 5.8 and 6.
 * A present value is its UTF-8 byte length immediately followed by the value.
 * A missing or empty value is a single "-" byte, with no length prefix.
 * RFU is that empty slot and is only appended by the callers that include it.
 */
export function macSource(values: Array<string | null | undefined>) {
  let source = '';
  for (const value of values) {
    if (value == null || value === '') {
      source += '-';
      continue;
    }
    source += `${textEncoder.encode(value).length}${value}`;
  }
  return source;
}

export function requestMacSource(trtype: string, fields: Record<string, string>) {
  const names = trtype === '90' ? statusRequestMacFields : saleRequestMacFields;
  const values = names.map((name) => fields[name] ?? '');
  if (trtype !== '90') {
    values.push('');
  }
  return macSource(values);
}

export function responseMacSource(fields: Record<string, string>) {
  return macSource([...responseMacFields.map((name) => fields[name] ?? ''), '']);
}

function bytesToHex(bytes: Uint8Array) {
  let hex = '';
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex.toUpperCase();
}

function hexToBytes(hex: string) {
  const normalized = hex.trim().toUpperCase();
  if (!/^[0-9A-F]+$/.test(normalized) || normalized.length % 2 !== 0) {
    return null;
  }
  const bytes = new Uint8Array(normalized.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(normalized.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

export async function signMac(source: string, privateKey: CryptoKey) {
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    textEncoder.encode(source),
  );
  return bytesToHex(new Uint8Array(signature));
}

export async function verifyMac(source: string, signatureHex: string, publicKey: CryptoKey) {
  const signature = hexToBytes(signatureHex);
  if (!signature) {
    return false;
  }

  try {
    return await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      signature,
      textEncoder.encode(source),
    );
  } catch {
    return false;
  }
}

export function formatAmount(value: number) {
  const cents = Math.round(value * 100);
  const absolute = Math.abs(cents);
  const text = `${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, '0')}`;
  return cents < 0 ? `-${text}` : text;
}

export function amountsMatch(left: string | null | undefined, right: string | null | undefined) {
  if (!left || !right) {
    return false;
  }
  const leftNumber = Number(left);
  const rightNumber = Number(right);
  if (!Number.isFinite(leftNumber) || !Number.isFinite(rightNumber)) {
    return false;
  }
  return formatAmount(leftNumber) === formatAmount(rightNumber);
}

export function utcTimestamp(date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
  ].join('');
}

function lastSundayUtc(year: number, monthIndex: number) {
  const last = new Date(Date.UTC(year, monthIndex + 1, 0));
  last.setUTCDate(last.getUTCDate() - last.getUTCDay());
  last.setUTCHours(1, 0, 0, 0);
  return last;
}

/** P-OM-41 v7 section 5: Bulgaria is +03 in summer time and +02 in winter. */
export function bulgariaGmtOffset(date = new Date()) {
  const year = date.getUTCFullYear();
  const start = lastSundayUtc(year, 2);
  const end = lastSundayUtc(year, 9);
  return date >= start && date < end ? '+03' : '+02';
}

export function randomNonce() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function randomOrderNumber() {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String((bytes[0] ?? 0) % 1_000_000).padStart(6, '0');
}

const cyrillicMap: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u',
  ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sht', ъ: 'a', ь: 'y', ю: 'yu', я: 'ya',
};

/** M_INFO cardholderName is Latin only, up to 45 characters (v7 table 1). */
export function latinCardholderName(value: string) {
  let latin = '';
  for (const character of value.normalize('NFC')) {
    const lower = character.toLowerCase();
    const mapped = cyrillicMap[lower];
    if (mapped) {
      latin += character === lower ? mapped : mapped.charAt(0).toUpperCase() + mapped.slice(1);
      continue;
    }
    latin += character;
  }

  const cleaned = latin.replace(/[^A-Za-z ]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 45);
  return cleaned || 'Cardholder';
}

export function utf8Base64(value: string) {
  const bytes = textEncoder.encode(value);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export function limitText(value: string, maxChars: number) {
  return Array.from(value).slice(0, maxChars).join('');
}

export type SaleFieldInput = {
  terminal: string;
  merchantId: string;
  merchantName: string;
  merchantUrl: string;
  country: string;
  currency: string;
  amount: string;
  order: string;
  internalOrderId: string;
  email: string;
  cardholderName: string;
  phone?: string;
  addressLine: string;
  description: string;
  timestamp?: string;
  nonce?: string;
  gmtOffset?: string;
};

export function customerOrderId(boricaOrder: string, internalOrderId: string) {
  const suffix = internalOrderId.replace(/[^A-Za-z0-9]/g, '').slice(0, 16);
  return `${boricaOrder}${suffix}`.slice(0, 22);
}

export function buildSaleFields(input: SaleFieldInput) {
  const timestamp = input.timestamp ?? utcTimestamp();
  const nonce = input.nonce ?? randomNonce();
  const cardholderName = latinCardholderName(input.cardholderName);
  const address = limitText(input.addressLine.trim(), 50);
  const info: Record<string, unknown> = {
    cardholderName,
    email: input.email,
  };
  const phone = bgMobilePhone(input.phone ?? '');
  if (phone) {
    info.mobilePhone = phone;
  }
  if (address) {
    info.billAddrLine1 = address;
    info.shipAddrLine1 = address;
  }

  const fields: Record<string, string> = {
    TERMINAL: input.terminal,
    TRTYPE: '1',
    AMOUNT: input.amount,
    CURRENCY: input.currency,
    ORDER: input.order,
    DESC: limitText(input.description.trim() || 'Racketpoint.bg', 50),
    MERCHANT: input.merchantId,
    MERCH_NAME: limitText(input.merchantName, 80),
    MERCH_URL: input.merchantUrl,
    EMAIL: input.email,
    COUNTRY: input.country,
    MERCH_GMT: input.gmtOffset ?? bulgariaGmtOffset(),
    LANG: 'BG',
    ADDENDUM: 'AD,TD',
    'AD.CUST_BOR_ORDER_ID': customerOrderId(input.order, input.internalOrderId),
    TIMESTAMP: timestamp,
    M_INFO: utf8Base64(JSON.stringify(info)),
    NONCE: nonce,
  };
  return fields;
}

function bgMobilePhone(value: string) {
  let digits = value.replace(/\D/g, '');
  if (digits.startsWith('00359')) {
    digits = digits.slice(5);
  } else if (digits.startsWith('359')) {
    digits = digits.slice(3);
  } else if (digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.length < 6) {
    return null;
  }
  return { cc: '359', subscriber: digits.slice(0, 12) };
}

export async function signRequestFields(fields: Record<string, string>, privateKey: CryptoKey) {
  const source = requestMacSource(fields.TRTYPE ?? '', fields);
  const signature = await signMac(source, privateKey);
  return { ...fields, P_SIGN: signature, macSource: source };
}

export type ReversalFieldInput = {
  terminal: string;
  merchantId: string;
  merchantName: string;
  merchantUrl: string;
  country: string;
  currency: string;
  amount: string;
  order: string;
  internalOrderId: string;
  email: string;
  rrn: string;
  intRef: string;
  description?: string;
  timestamp?: string;
  nonce?: string;
};

export function buildReversalFields(input: ReversalFieldInput) {
  return {
    TERMINAL: input.terminal,
    TRTYPE: '24',
    AMOUNT: input.amount,
    CURRENCY: input.currency,
    ORDER: input.order,
    DESC: limitText(input.description?.trim() || 'Reversal Racketpoint', 50),
    MERCHANT: input.merchantId,
    MERCH_NAME: limitText(input.merchantName, 80),
    MERCH_URL: input.merchantUrl,
    EMAIL: input.email,
    COUNTRY: input.country,
    MERCH_GMT: bulgariaGmtOffset(),
    LANG: 'BG',
    ADDENDUM: 'AD,TD',
    'AD.CUST_BOR_ORDER_ID': customerOrderId(input.order, input.internalOrderId),
    TIMESTAMP: input.timestamp ?? utcTimestamp(),
    RRN: input.rrn,
    INT_REF: input.intRef,
    NONCE: input.nonce ?? randomNonce(),
  };
}

export function buildStatusFields(input: {
  terminal: string;
  order: string;
  tranTrtype: string;
  nonce?: string;
}) {
  return {
    TERMINAL: input.terminal,
    TRTYPE: '90',
    ORDER: input.order,
    TRAN_TRTYPE: input.tranTrtype,
    NONCE: input.nonce ?? randomNonce(),
  };
}

export type BoricaOutcome = 'approved' | 'declined' | 'inconclusive';

/**
 * v7 section 3.2 and FAQ 10.8.1.
 * Success is only RC 00 and ACTION 0.
 * Negative RC can still change inside GUARDTIME, so it is not a final decline.
 * Any other RC is a final decline.
 */
export function classifyBoricaResult(fields: Record<string, string>): BoricaOutcome {
  const action = fields.ACTION ?? '';
  const rc = fields.RC ?? '';
  if (action === '0' && rc === '00') {
    return 'approved';
  }
  if (!rc || rc.startsWith('-')) {
    return 'inconclusive';
  }
  return 'declined';
}

export async function readBoricaConfig(env: EnvSource): Promise<BoricaConfig> {
  const mode = boricaMode(envValue(env, 'BORICA_MODE'));
  const secretPrefix = mode === 'production' ? 'BORICA_PRODUCTION' : 'BORICA_TEST';
  const missing: string[] = [];
  const terminal = envValue(env, 'BORICA_TERMINAL_ID');
  const merchantId = envValue(env, 'BORICA_MERCHANT_ID');
  const privateKeyPem = envValue(env, `${secretPrefix}_PRIVATE_KEY_PEM`);
  const certificatePem = envValue(env, `${secretPrefix}_CERTIFICATE_PEM`);
  const boricaPublicKeyPem = envValue(env, `${secretPrefix}_BORICA_PUBLIC_KEY_PEM`);

  if (!terminal) missing.push('BORICA_TERMINAL_ID');
  if (!merchantId) missing.push('BORICA_MERCHANT_ID');
  if (!privateKeyPem) missing.push(`${secretPrefix}_PRIVATE_KEY_PEM`);
  if (!certificatePem) missing.push(`${secretPrefix}_CERTIFICATE_PEM`);
  if (!boricaPublicKeyPem) missing.push(`${secretPrefix}_BORICA_PUBLIC_KEY_PEM`);
  if (missing.length > 0) {
    throw new Error(`BORICA is not configured. Missing ${missing.join(', ')}.`);
  }

  const privateKey = await importRsaPrivateKey(privateKeyPem);
  const certificateKey = await importRsaPublicKey(certificatePem);
  if (await rsaModulus(privateKey) !== await rsaModulus(certificateKey)) {
    throw new Error('BORICA merchant certificate does not match the private key.');
  }

  return {
    mode,
    gatewayUrl: gatewayUrlForMode(mode),
    terminal,
    merchantId,
    merchantName: envValue(env, 'BORICA_MERCHANT_NAME') || 'Sport And Beyond EOOD',
    merchantUrl: envValue(env, 'BORICA_MERCHANT_URL') || shopOrigin,
    country: (envValue(env, 'BORICA_COUNTRY') || 'BG').toUpperCase(),
    currency: (envValue(env, 'BORICA_CURRENCY') || 'EUR').toUpperCase(),
    privateKey,
    boricaPublicKey: await importRsaPublicKey(boricaPublicKeyPem),
  };
}

export function boricaConfigured(env: EnvSource) {
  const mode = boricaMode(envValue(env, 'BORICA_MODE'));
  const secretPrefix = mode === 'production' ? 'BORICA_PRODUCTION' : 'BORICA_TEST';
  return Boolean(
    envValue(env, 'BORICA_TERMINAL_ID')
    && envValue(env, 'BORICA_MERCHANT_ID')
    && envValue(env, `${secretPrefix}_PRIVATE_KEY_PEM`)
    && envValue(env, `${secretPrefix}_CERTIFICATE_PEM`)
    && envValue(env, `${secretPrefix}_BORICA_PUBLIC_KEY_PEM`),
  );
}
