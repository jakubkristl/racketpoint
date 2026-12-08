const rsaEncryptionId = Uint8Array.from([
  0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
]);

export function normalizePem(value: string) {
  let text = value.trim();
  if (
    (text.startsWith('"') && text.endsWith('"'))
    || (text.startsWith("'") && text.endsWith("'"))
  ) {
    text = text.slice(1, -1).trim();
  }

  return text.replace(/\\n/g, '\n').replace(/\r\n/g, '\n').trim();
}

function pemBody(pem: string) {
  return pem
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
}

function decodeBase64(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function derLength(length: number) {
  if (length < 0x80) {
    return Uint8Array.of(length);
  }

  const bytes: number[] = [];
  let remaining = length;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining = Math.floor(remaining / 256);
  }

  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

function derWrap(tag: number, content: Uint8Array) {
  const length = derLength(content.length);
  const out = new Uint8Array(1 + length.length + content.length);
  out[0] = tag;
  out.set(length, 1);
  out.set(content, 1 + length.length);
  return out;
}

function concatBytes(parts: Uint8Array[]) {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function readLength(bytes: Uint8Array, offset: number) {
  const first = bytes[offset];
  if (first === undefined) {
    throw new Error('BORICA key material is not a valid PEM document.');
  }

  if ((first & 0x80) === 0) {
    return { length: first, next: offset + 1 };
  }

  const count = first & 0x7f;
  if (count === 0 || count > 4) {
    throw new Error('BORICA key material is not a valid PEM document.');
  }

  let length = 0;
  for (let index = 0; index < count; index += 1) {
    length = (length << 8) | (bytes[offset + 1 + index] ?? 0);
  }

  return { length, next: offset + 1 + count };
}

type DerNode = {
  tag: number;
  start: number;
  end: number;
  valueStart: number;
  children: DerNode[];
};

function parseDer(bytes: Uint8Array, offset = 0): DerNode {
  const tag = bytes[offset];
  if (tag === undefined) {
    throw new Error('BORICA key material is not a valid PEM document.');
  }

  const { length, next } = readLength(bytes, offset + 1);
  const valueStart = next;
  const end = valueStart + length;
  if (end > bytes.length) {
    throw new Error('BORICA key material is not a valid PEM document.');
  }

  const children: DerNode[] = [];
  const constructed = (tag & 0x20) === 0x20;
  if (constructed) {
    let cursor = valueStart;
    while (cursor < end) {
      const child = parseDer(bytes, cursor);
      children.push(child);
      cursor = child.end;
    }
  }

  return { tag, start: offset, end, valueStart, children };
}

function containsRsaOid(bytes: Uint8Array, start: number, end: number) {
  const oid = [0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01];
  for (let index = start; index <= end - oid.length; index += 1) {
    let matched = true;
    for (let cursor = 0; cursor < oid.length; cursor += 1) {
      if (bytes[index + cursor] !== oid[cursor]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return true;
    }
  }
  return false;
}

function findSpki(bytes: Uint8Array, node: DerNode): Uint8Array | null {
  if (node.tag === 0x30 && node.children.length >= 2) {
    const algorithm = node.children[0];
    const bitString = node.children[1];
    if (
      algorithm
      && bitString
      && algorithm.tag === 0x30
      && bitString.tag === 0x03
      && containsRsaOid(bytes, algorithm.start, algorithm.end)
    ) {
      return bytes.slice(node.start, node.end);
    }
  }

  for (const child of node.children) {
    const found = findSpki(bytes, child);
    if (found) {
      return found;
    }
  }

  return null;
}

function pkcs1PrivateToPkcs8(pkcs1: Uint8Array) {
  const version = Uint8Array.of(0x02, 0x01, 0x00);
  const octet = derWrap(0x04, pkcs1);
  return derWrap(0x30, concatBytes([version, rsaEncryptionId, octet]));
}

function pkcs1PublicToSpki(pkcs1: Uint8Array) {
  const unusedBits = Uint8Array.of(0x00);
  const bitString = derWrap(0x03, concatBytes([unusedBits, pkcs1]));
  return derWrap(0x30, concatBytes([rsaEncryptionId, bitString]));
}

function asArrayBuffer(bytes: Uint8Array) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export async function importRsaPrivateKey(pem: string) {
  const normalized = normalizePem(pem);
  if (!normalized) {
    throw new Error('BORICA private key secret is empty.');
  }

  if (/ENCRYPTED/i.test(normalized)) {
    throw new Error('BORICA private key is password-protected. Put an unencrypted PEM in the secret.');
  }

  const der = decodeBase64(pemBody(normalized));
  const pkcs8 = /BEGIN RSA PRIVATE KEY/.test(normalized) ? pkcs1PrivateToPkcs8(der) : der;
  try {
    return await crypto.subtle.importKey(
      'pkcs8',
      asArrayBuffer(pkcs8),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      true,
      ['sign'],
    );
  } catch {
    throw new Error('BORICA private key could not be read. Use an unencrypted PKCS#1 or PKCS#8 PEM.');
  }
}

export async function importRsaPublicKey(pem: string) {
  const normalized = normalizePem(pem);
  if (!normalized) {
    throw new Error('BORICA public key secret is empty.');
  }

  const der = decodeBase64(pemBody(normalized));
  let spki: Uint8Array = der;
  if (/BEGIN CERTIFICATE/.test(normalized)) {
    const certificate = parseDer(der);
    const found = findSpki(der, certificate);
    if (!found) {
      throw new Error('BORICA certificate does not contain an RSA public key.');
    }
    spki = found;
  } else if (/BEGIN RSA PUBLIC KEY/.test(normalized)) {
    spki = pkcs1PublicToSpki(der);
  }

  try {
    return await crypto.subtle.importKey(
      'spki',
      asArrayBuffer(spki),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      true,
      ['verify'],
    );
  } catch {
    throw new Error('BORICA public key could not be read. Use a SubjectPublicKeyInfo PEM or an X.509 certificate PEM.');
  }
}

export async function rsaModulus(key: CryptoKey) {
  const jwk = await crypto.subtle.exportKey('jwk', key);
  if (!jwk.n) {
    throw new Error('BORICA key material is not an RSA key.');
  }
  return jwk.n;
}

export function pemFromDer(label: string, der: Uint8Array) {
  let binary = '';
  for (const byte of der) {
    binary += String.fromCharCode(byte);
  }
  const body = btoa(binary).match(/.{1,64}/g)?.join('\n') ?? '';
  return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----`;
}

export function pkcs1PemFromPkcs8(pkcs8: Uint8Array) {
  const node = parseDer(pkcs8);
  const octet = node.children.find((child) => child.tag === 0x04);
  if (!octet) {
    throw new Error('BORICA private key is not PKCS#8.');
  }
  return pemFromDer('RSA PRIVATE KEY', pkcs8.slice(octet.valueStart, octet.end));
}

export function pkcs8Pem(pkcs8: Uint8Array) {
  return pemFromDer('PRIVATE KEY', pkcs8);
}

export function spkiPem(spki: Uint8Array) {
  return pemFromDer('PUBLIC KEY', spki);
}

export function certificatePemWrapping(spki: Uint8Array) {
  const algorithm = derWrap(0x30, rsaEncryptionId);
  const signature = derWrap(0x03, Uint8Array.of(0x00, 0x01));
  const tbs = derWrap(0x30, spki);
  const certificate = derWrap(0x30, concatBytes([tbs, algorithm, signature]));
  return pemFromDer('CERTIFICATE', certificate);
}
