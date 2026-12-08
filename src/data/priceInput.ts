/**
 * Admin money fields are typed as euros (`109.00` or `109,00`) and stored as euros.
 * Parsing goes through integer cents so a decimal separator is not thrown away.
 * Dropping every non-digit turns `109.00` into the integer 10900 and saves €10900.
 */

export function parsePriceInputToCents(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  const cleaned = trimmed.replace(/\s/g, '').replace(/[^\d,.-]/g, '');
  if (!cleaned || cleaned.includes('-')) {
    return null;
  }

  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  let normalized: string;

  if (lastComma >= 0 && lastDot >= 0) {
    if (lastComma > lastDot) {
      normalized = `${cleaned.slice(0, lastComma).replace(/[.,]/g, '')}.${cleaned.slice(lastComma + 1)}`;
    } else {
      normalized = `${cleaned.slice(0, lastDot).replace(/[.,]/g, '')}.${cleaned.slice(lastDot + 1)}`;
    }
  } else if (lastComma >= 0) {
    const parts = cleaned.split(',');
    if (parts.length > 2) {
      const decimals = parts.pop() ?? '';
      normalized = `${parts.join('')}.${decimals}`;
    } else {
      normalized = cleaned.replace(',', '.');
    }
  } else if ((cleaned.match(/\./g) ?? []).length > 1) {
    const parts = cleaned.split('.');
    const decimals = parts.pop() ?? '';
    normalized = `${parts.join('')}.${decimals}`;
  } else {
    normalized = cleaned;
  }

  if (!/^\d+(\.\d+)?$/.test(normalized)) {
    return null;
  }

  const euros = Number(normalized);
  if (!Number.isFinite(euros)) {
    return null;
  }

  return Math.round(euros * 100);
}

/** Euro amount stored on products and order lines. `109.00` -> 109, not 10900. */
export function parsePriceInputToEuros(raw: string): number | null {
  const cents = parsePriceInputToCents(raw);
  if (cents == null) {
    return null;
  }

  return cents / 100;
}

export function parsePositivePriceEuros(raw: string): number | null {
  const euros = parsePriceInputToEuros(raw);
  if (euros == null || euros <= 0) {
    return null;
  }

  return euros;
}
