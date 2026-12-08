import { amountsMatch, classifyBoricaResult, formatAmount, randomOrderNumber, type BoricaOutcome } from './protocol';

export type Sql = {
  get<T>(statement: string, ...params: unknown[]): Promise<T | null>;
  run(statement: string, ...params: unknown[]): Promise<{ changes: number }>;
};

type OrderLine = {
  sku: string;
  quantity: number;
  priceEur: number;
  reserved: boolean;
  fulfillment: 'stock' | 'made_to_order';
};

type OrderRow = {
  id: string;
  email: string;
  status: string;
  payment_status: string;
  total_amount: number;
  borica_order: string | null;
  borica_amount: string | null;
  borica_rrn: string | null;
  borica_int_ref: string | null;
  borica_rc: string | null;
  borica_action: string | null;
  stock_captured: number | null;
  items: string;
  notes: string | null;
  created_at: string;
  currency?: string;
};

export type CardCheckoutInput = {
  fullName: string;
  email: string;
  phone?: string;
  city?: string;
  address?: string;
  notes?: string;
  deliveryLabel?: string;
  idempotencyKey?: string;
  items: Array<{ sku: string; quantity: number }>;
};

export type PreparedCardOrder = {
  id: string;
  boricaOrder: string;
  amount: string;
  currency: string;
  email: string;
  fullName: string;
  phone: string;
  addressLine: string;
  reused: boolean;
};

const orderColumns = [
  ['borica_order', 'TEXT'],
  ['borica_nonce', 'TEXT'],
  ['borica_rrn', 'TEXT'],
  ['borica_int_ref', 'TEXT'],
  ['borica_rc', 'TEXT'],
  ['borica_action', 'TEXT'],
  ['borica_amount', 'TEXT'],
  ['stock_captured', 'INTEGER NOT NULL DEFAULT 0'],
  ['borica_checked_at', 'TEXT'],
] as const;

export async function ensureBoricaSchema(db: Sql) {
  await db.run(
    `CREATE TABLE IF NOT EXISTS stock_movements (
      id TEXT PRIMARY KEY,
      sku TEXT NOT NULL,
      delta_quantity INTEGER NOT NULL,
      reason TEXT NOT NULL,
      order_id TEXT,
      actor TEXT,
      created_at TEXT NOT NULL
    )`,
  );
  await db.run(
    `CREATE TABLE IF NOT EXISTS borica_stock_claims (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      sku TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      applied INTEGER NOT NULL,
      created_at TEXT NOT NULL
    )`,
  );

  const info = await db.get<{ names: string }>('SELECT group_concat(name) AS names FROM pragma_table_info(\'orders\')');
  const present = new Set(String(info?.names ?? '').split(',').filter(Boolean));
  for (const [name, definition] of orderColumns) {
    if (!present.has(name)) {
      await db.run(`ALTER TABLE orders ADD COLUMN ${name} ${definition}`);
    }
  }

  await db.run(
    `CREATE UNIQUE INDEX IF NOT EXISTS orders_borica_order_unique
     ON orders(borica_order) WHERE borica_order IS NOT NULL AND borica_order != ''`,
  );
}

function parseLines(value: string): OrderLine[] {
  try {
    const parsed = JSON.parse(value) as OrderLine[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function prepareCardOrder(
  db: Sql,
  input: CardCheckoutInput,
  currency: string,
): Promise<PreparedCardOrder> {
  const fullName = input.fullName.trim();
  const email = input.email.trim().toLowerCase();
  if (!fullName || !/^\S+@\S+\.\S+$/.test(email) || input.items.length === 0) {
    throw new Error('fullName, email and items are required.');
  }

  const idempotencyKey = input.idempotencyKey?.trim() ?? '';
  if (idempotencyKey) {
    const existing = await db.get<OrderRow>(
      `SELECT id, email, borica_order, borica_amount, payment_status, total_amount, items, notes, created_at,
              borica_rrn, borica_int_ref, borica_rc, borica_action, stock_captured, status
       FROM orders WHERE notes LIKE ? ORDER BY created_at DESC LIMIT 1`,
      `%idempotency:${idempotencyKey}%`,
    );
    if (existing?.borica_order && existing.payment_status === 'pending') {
      return {
        id: existing.id,
        boricaOrder: existing.borica_order,
        amount: existing.borica_amount || formatAmount(Number(existing.total_amount)),
        currency,
        email: existing.email,
        fullName,
        phone: input.phone?.trim() ?? '',
        addressLine: [input.city, input.address].filter(Boolean).join(', '),
        reused: true,
      };
    }
    if (existing?.payment_status === 'approved') {
      throw new Error('This checkout was already paid.');
    }
  }

  const lines: OrderLine[] = [];
  let total = 0;
  for (const item of input.items) {
    const sku = item.sku.trim();
    const quantity = Math.max(1, Math.trunc(Number(item.quantity) || 0));
    if (!sku || quantity < 1) {
      continue;
    }
    const product = await db.get<{ id: string; selling_price: number; discount_price: number | null; stock: number }>(
      'SELECT id, selling_price, discount_price, stock FROM products WHERE id = ? LIMIT 1',
      sku,
    );
    if (!product) {
      throw new Error(`Product not found for SKU: ${sku}`);
    }
    const onHand = Number(product.stock);
    const madeToOrder = onHand <= 0;
    if (!madeToOrder && onHand < quantity) {
      throw new Error(`Insufficient stock for ${sku} (have ${product.stock}, need ${quantity}).`);
    }
    const discount = product.discount_price == null ? null : Number(product.discount_price);
    const price = discount != null && discount > 0 ? discount : Number(product.selling_price);
    lines.push({
      sku,
      quantity,
      priceEur: price,
      reserved: false,
      fulfillment: madeToOrder ? 'made_to_order' : 'stock',
    });
    total += price * quantity;
  }

  if (lines.length === 0) {
    throw new Error('fullName, email and items are required.');
  }

  const amount = formatAmount(total);
  const id = `ord_${crypto.randomUUID()}`;
  const addressLine = [input.city?.trim(), input.address?.trim()].filter(Boolean).join(', ');
  const notes = [
    input.phone ? `Телефон: ${input.phone.trim()}` : '',
    input.city ? `Град: ${input.city.trim()}` : '',
    input.address ? `Адрес: ${input.address.trim()}` : '',
    input.deliveryLabel ? `Опция за доставка: ${input.deliveryLabel}` : '',
    'Опция за плащане: Карта (BORICA)',
    'Доставка EUR: 0.00',
    input.notes?.trim() ? `Бележки: ${input.notes.trim()}` : '',
    idempotencyKey ? `idempotency:${idempotencyKey}` : '',
  ].filter(Boolean).join('\n');

  let boricaOrder = '';
  for (let attempt = 0; attempt < 6; attempt += 1) {
    boricaOrder = randomOrderNumber();
    try {
      await db.run(
        `INSERT INTO orders (
          id, email, full_name, status, total_amount, payment_method, payment_status,
          address, items, notes, created_at, borica_order, borica_amount, stock_captured
        ) VALUES (?, ?, ?, 'Pending', ?, 'card', 'pending', ?, ?, ?, ?, ?, ?, 0)`,
        id,
        email,
        fullName,
        total,
        JSON.stringify({ city: input.city ?? '', address: input.address ?? '', phone: input.phone ?? '' }),
        JSON.stringify(lines),
        notes,
        new Date().toISOString(),
        boricaOrder,
        amount,
      );
      break;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/unique/i.test(message) || attempt === 5) {
        throw error;
      }
    }
  }

  return {
    id,
    boricaOrder,
    amount,
    currency,
    email,
    fullName,
    phone: input.phone?.trim() ?? '',
    addressLine,
    reused: false,
  };
}

export async function rememberSignedNonce(db: Sql, orderId: string, nonce: string) {
  await db.run('UPDATE orders SET borica_nonce = ? WHERE id = ?', nonce, orderId);
}

async function loadOrder(db: Sql, boricaOrder: string) {
  return db.get<OrderRow>(
    `SELECT id, email, status, payment_status, total_amount, borica_order, borica_amount, borica_rrn,
            borica_int_ref, borica_rc, borica_action, stock_captured, items, notes, created_at
     FROM orders WHERE borica_order = ? LIMIT 1`,
    boricaOrder,
  );
}

export async function loadOrderById(db: Sql, orderId: string) {
  return db.get<OrderRow>(
    `SELECT id, email, status, payment_status, total_amount, borica_order, borica_amount, borica_rrn,
            borica_int_ref, borica_rc, borica_action, stock_captured, items, notes, created_at
     FROM orders WHERE id = ? LIMIT 1`,
    orderId,
  );
}

async function claimStockDelta(
  db: Sql,
  claimId: string,
  orderId: string,
  sku: string,
  quantity: number,
  apply: () => Promise<boolean>,
) {
  const claimed = await db.run(
    `INSERT INTO borica_stock_claims (id, order_id, sku, quantity, applied, created_at)
     VALUES (?, ?, ?, ?, 0, ?)
     ON CONFLICT(id) DO NOTHING`,
    claimId,
    orderId,
    sku,
    quantity,
    new Date().toISOString(),
  );
  if (claimed.changes !== 1) {
    return false;
  }

  const applied = await apply();
  if (applied) {
    await db.run('UPDATE borica_stock_claims SET applied = 1 WHERE id = ?', claimId);
  }
  return applied;
}

export async function captureStockOnce(db: Sql, orderId: string, itemsJson: string) {
  const lines = parseLines(itemsJson);
  let changed = false;
  for (const line of lines) {
    if (line.fulfillment === 'made_to_order') {
      continue;
    }
    const quantity = Math.max(1, Math.trunc(Number(line.quantity) || 1));
    const applied = await claimStockDelta(
      db,
      `cap_${orderId}_${line.sku}`,
      orderId,
      line.sku,
      quantity,
      async () => {
        const updated = await db.run(
          'UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?',
          quantity,
          line.sku,
          quantity,
        );
        const delta = updated.changes === 1 ? -quantity : 0;
        await db.run(
          `INSERT INTO stock_movements (id, sku, delta_quantity, reason, order_id, actor, created_at)
           VALUES (?, ?, ?, ?, ?, 'borica', ?)`,
          `sm_cap_${orderId}_${line.sku}`,
          line.sku,
          delta,
          delta === 0 ? 'borica_capture_shortfall' : 'borica_capture',
          orderId,
          new Date().toISOString(),
        );
        if (delta !== 0) {
          line.reserved = true;
          return true;
        }
        return false;
      },
    );
    changed = changed || applied;
  }

  if (changed) {
    await db.run('UPDATE orders SET items = ?, stock_captured = 1 WHERE id = ?', JSON.stringify(lines), orderId);
  }
  return changed;
}

export async function restockCapturedCardOrder(db: Sql, orderId: string) {
  const order = await loadOrderById(db, orderId);
  if (!order) {
    return false;
  }

  const lines = parseLines(order.items);
  let changed = false;
  for (const line of lines) {
    const quantity = Math.max(1, Math.trunc(Number(line.quantity) || 1));
    const capture = await db.get<{ applied: number }>(
      'SELECT applied FROM borica_stock_claims WHERE id = ? LIMIT 1',
      `cap_${orderId}_${line.sku}`,
    );
    if (!capture || Number(capture.applied) !== 1) {
      continue;
    }

    const applied = await claimStockDelta(
      db,
      `rev_${orderId}_${line.sku}`,
      orderId,
      line.sku,
      quantity,
      async () => {
        await db.run('UPDATE products SET stock = stock + ? WHERE id = ?', quantity, line.sku);
        await db.run(
          `INSERT INTO stock_movements (id, sku, delta_quantity, reason, order_id, actor, created_at)
           VALUES (?, ?, ?, 'borica_reversal', ?, 'borica', ?)`,
          `sm_rev_${orderId}_${line.sku}`,
          line.sku,
          quantity,
          orderId,
          new Date().toISOString(),
        );
        line.reserved = false;
        return true;
      },
    );
    changed = changed || applied;
  }

  if (changed) {
    await db.run('UPDATE orders SET items = ?, stock_captured = 0 WHERE id = ?', JSON.stringify(lines), orderId);
  }
  return changed;
}

export type ApplyResult = {
  outcome: 'ignored' | 'approved' | 'declined' | 'duplicate' | 'inconclusive';
  orderId: string | null;
  reason?: string;
};

function ageMinutes(createdAt: string) {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) {
    return 0;
  }
  return (Date.now() - created) / 60000;
}

export async function applyVerifiedSale(
  db: Sql,
  fields: Record<string, string>,
  verified: boolean,
  expected: { terminal: string; currency: string },
): Promise<ApplyResult> {
  if (!verified) {
    return { outcome: 'ignored', orderId: null, reason: 'bad-signature' };
  }

  const boricaOrder = fields.ORDER ?? '';
  const order = boricaOrder ? await loadOrder(db, boricaOrder) : null;
  if (!order) {
    return { outcome: 'ignored', orderId: null, reason: 'unknown-order' };
  }

  if ((fields.TERMINAL ?? '') !== expected.terminal) {
    return { outcome: 'ignored', orderId: order.id, reason: 'terminal' };
  }

  const trtype = fields.TRTYPE ?? '';
  if (trtype === '90' && fields.TRAN_TRTYPE && fields.TRAN_TRTYPE !== '1') {
    return { outcome: 'ignored', orderId: order.id, reason: 'tran-trtype' };
  }
  if (trtype !== '1' && trtype !== '90') {
    return { outcome: 'ignored', orderId: order.id, reason: 'trtype' };
  }

  const outcome: BoricaOutcome = classifyBoricaResult(fields);
  if (order.payment_status === 'reversed') {
    return { outcome: 'duplicate', orderId: order.id, reason: 'reversed' };
  }

  if (outcome === 'approved') {
    if ((fields.CURRENCY ?? '') !== expected.currency || !amountsMatch(fields.AMOUNT, order.borica_amount)) {
      return { outcome: 'ignored', orderId: order.id, reason: 'amount' };
    }

    if (order.payment_status !== 'approved') {
      await db.run(
        `UPDATE orders
         SET payment_status = 'approved', borica_rc = ?, borica_action = ?, borica_rrn = ?, borica_int_ref = ?, stock_captured = 1
         WHERE id = ? AND payment_status != 'approved' AND payment_status != 'reversed'`,
        fields.RC ?? '',
        fields.ACTION ?? '',
        fields.RRN ?? '',
        fields.INT_REF ?? '',
        order.id,
      );
    }
    await captureStockOnce(db, order.id, order.items);
    return { outcome: order.payment_status === 'approved' ? 'duplicate' : 'approved', orderId: order.id };
  }

  if (order.payment_status === 'approved') {
    return { outcome: 'duplicate', orderId: order.id, reason: 'already-approved' };
  }

  if (outcome === 'declined') {
    await db.run(
      `UPDATE orders SET payment_status = 'failed', borica_rc = ?, borica_action = ?
       WHERE id = ? AND payment_status != 'approved' AND payment_status != 'reversed'`,
      fields.RC ?? '',
      fields.ACTION ?? '',
      order.id,
    );
    return { outcome: 'declined', orderId: order.id };
  }

  const timedOut = (fields.RC ?? '') === '-40' && ageMinutes(order.created_at) > 16;
  await db.run(
    `UPDATE orders SET payment_status = ?, borica_rc = ?, borica_action = ?
     WHERE id = ? AND payment_status != 'approved' AND payment_status != 'reversed'`,
    timedOut ? 'failed' : 'pending',
    fields.RC ?? '',
    fields.ACTION ?? '',
    order.id,
  );
  return { outcome: timedOut ? 'declined' : 'inconclusive', orderId: order.id };
}

export async function applyVerifiedReversal(
  db: Sql,
  fields: Record<string, string>,
  verified: boolean,
  expected: { terminal: string; currency: string },
): Promise<ApplyResult> {
  if (!verified) {
    return { outcome: 'ignored', orderId: null, reason: 'bad-signature' };
  }

  const order = fields.ORDER ? await loadOrder(db, fields.ORDER) : null;
  if (!order) {
    return { outcome: 'ignored', orderId: null, reason: 'unknown-order' };
  }
  if ((fields.TERMINAL ?? '') !== expected.terminal) {
    return { outcome: 'ignored', orderId: order.id, reason: 'terminal' };
  }
  if (fields.TRTYPE !== '24' && fields.TRAN_TRTYPE !== '24') {
    return { outcome: 'ignored', orderId: order.id, reason: 'trtype' };
  }
  if (order.payment_status === 'reversed' || order.status === 'Refunded') {
    return { outcome: 'duplicate', orderId: order.id };
  }
  if (classifyBoricaResult(fields) !== 'approved') {
    await db.run(
      'UPDATE orders SET borica_rc = ?, borica_action = ? WHERE id = ?',
      fields.RC ?? '',
      fields.ACTION ?? '',
      order.id,
    );
    return { outcome: 'declined', orderId: order.id };
  }
  if ((fields.CURRENCY ?? '') !== expected.currency || !amountsMatch(fields.AMOUNT, order.borica_amount)) {
    return { outcome: 'ignored', orderId: order.id, reason: 'amount' };
  }
  if (order.borica_rrn && fields.RRN && fields.RRN !== order.borica_rrn) {
    return { outcome: 'ignored', orderId: order.id, reason: 'rrn' };
  }
  if (order.borica_int_ref && fields.INT_REF && fields.INT_REF !== order.borica_int_ref) {
    return { outcome: 'ignored', orderId: order.id, reason: 'int-ref' };
  }

  const claimed = await db.run(
    `UPDATE orders
     SET payment_status = 'reversed', status = 'Refunded', borica_rc = ?, borica_action = ?, stock_captured = 0
     WHERE id = ? AND payment_status = 'approved'`,
    fields.RC ?? '00',
    fields.ACTION ?? '0',
    order.id,
  );
  if (claimed.changes !== 1) {
    return { outcome: 'ignored', orderId: order.id, reason: 'not-approved' };
  }
  await restockCapturedCardOrder(db, order.id);
  return { outcome: 'approved', orderId: order.id };
}

export function publicOrderState(paymentStatus: string) {
  if (paymentStatus === 'approved') {
    return 'success' as const;
  }
  if (paymentStatus === 'failed' || paymentStatus === 'reversed') {
    return paymentStatus === 'reversed' ? 'reversed' as const : 'failed' as const;
  }
  return 'pending' as const;
}
