import {
  amountsMatch,
  boricaCustomerResultPath,
  buildReversalFields,
  buildSaleFields,
  buildStatusFields,
  readBoricaConfig,
  requestMacSource,
  responseMacSource,
  shopOrigin,
  signMac,
  verifyMac,
  type BoricaConfig,
} from './protocol';
import {
  applyVerifiedReversal,
  applyVerifiedSale,
  ensureBoricaSchema,
  loadOrderById,
  prepareCardOrder,
  publicOrderState,
  rememberSignedNonce,
  type Sql,
} from './store';

type BoricaEnv = {
  DB: D1Database;
};

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}

function fail(error: string, status: number) {
  return json({ error }, status);
}

export function d1(database: D1Database): Sql {
  return {
    async get<T>(statement: string, ...params: unknown[]) {
      const row = await database.prepare(statement).bind(...params).first<T>();
      return row ?? null;
    },
    async run(statement: string, ...params: unknown[]) {
      const result = await database.prepare(statement).bind(...params).run();
      return { changes: result.meta.changes ?? 0 };
    },
  };
}

async function readJson(request: Request) {
  const body = await request.json().catch(() => null);
  return body && typeof body === 'object' ? body as Record<string, unknown> : null;
}

function text(value: unknown, max = 500) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

async function readFields(request: Request) {
  const type = request.headers.get('content-type') ?? '';
  if (type.includes('application/json')) {
    const body = await readJson(request);
    return body ? stringifyFields(body) : {};
  }

  const form = await request.formData();
  const fields: Record<string, string> = {};
  for (const [key, value] of form.entries()) {
    if (typeof value === 'string') {
      fields[key] = value;
    }
  }
  return fields;
}

function stringifyFields(body: Record<string, unknown>) {
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(body)) {
    if (value == null) {
      continue;
    }
    fields[key] = String(value);
  }
  return fields;
}

async function signedForm(fields: Record<string, string>, config: BoricaConfig): Promise<Record<string, string>> {
  const signature = await signMac(requestMacSource(fields.TRTYPE ?? '', fields), config.privateKey);
  return { ...fields, P_SIGN: signature };
}

async function postGateway(config: BoricaConfig, fields: Record<string, string>) {
  const signed = await signedForm(fields, config);
  const response = await fetch(config.gatewayUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams(signed),
    signal: AbortSignal.timeout(20_000),
  });
  const raw = await response.text();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not-json');
    }
    return stringifyFields(parsed as Record<string, unknown>);
  } catch {
    throw new Error('BORICA did not return a JSON response.');
  }
}

function resultRedirect(request: Request, orderId: string | null, notice?: string) {
  const requestUrl = new URL(request.url);
  const local = requestUrl.hostname === 'localhost' || requestUrl.hostname === '127.0.0.1';
  const url = new URL(boricaCustomerResultPath, local ? requestUrl.origin : shopOrigin);
  if (orderId) {
    url.searchParams.set('ref', orderId);
  }
  if (notice) {
    url.searchParams.set('notice', notice);
  }
  return Response.redirect(url.toString(), 303);
}

function orderView(order: {
  id: string;
  payment_status: string;
  borica_amount: string | null;
  total_amount: number;
  borica_rc: string | null;
  borica_action: string | null;
  borica_order: string | null;
}, currency: string) {
  return {
    state: publicOrderState(order.payment_status),
    reference: order.id,
    gatewayOrder: order.borica_order,
    amount: order.borica_amount || formatAmountSafe(order.total_amount),
    currency,
    rc: order.borica_rc,
    action: order.borica_action,
  };
}

function formatAmountSafe(value: number) {
  return Number.isFinite(Number(value)) ? Number(value).toFixed(2) : '';
}

export async function handleBoricaInit(request: Request, env: BoricaEnv) {
  if (request.method !== 'POST') {
    return fail('Method not allowed.', 405);
  }

  let config: BoricaConfig;
  try {
    config = await readBoricaConfig(env);
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'BORICA is not configured.', 503);
  }

  const body = await readJson(request);
  if (!body) {
    return fail('Missing request body.', 400);
  }

  const items = Array.isArray(body.items)
    ? body.items.map((item) => {
      const row = item && typeof item === 'object' ? item as Record<string, unknown> : {};
      return { sku: text(row.sku, 120), quantity: Number(row.quantity) };
    })
    : [];
  const delivery = text(body.deliveryOption, 40) === 'courier'
    ? 'Куриер (безплатна доставка)'
    : 'Вземане от магазин';

  const db = d1(env.DB);
  try {
    await ensureBoricaSchema(db);
    const prepared = await prepareCardOrder(db, {
      fullName: text(body.fullName, 90),
      email: text(body.email, 254),
      phone: text(body.phone, 40),
      city: text(body.city, 80),
      address: text(body.address, 200),
      notes: text(body.notes, 500),
      deliveryLabel: delivery,
      idempotencyKey: text(body.idempotencyKey, 80) || text(request.headers.get('x-idempotency-key'), 80),
      items,
    }, config.currency);

    const fields = await signedForm(buildSaleFields({
      terminal: config.terminal,
      merchantId: config.merchantId,
      merchantName: config.merchantName,
      merchantUrl: config.merchantUrl,
      country: config.country,
      currency: prepared.currency,
      amount: prepared.amount,
      order: prepared.boricaOrder,
      internalOrderId: prepared.id,
      email: prepared.email,
      cardholderName: prepared.fullName,
      phone: prepared.phone,
      addressLine: prepared.addressLine,
      description: `Racketpoint.bg ${prepared.boricaOrder}`,
    }), config);
    await rememberSignedNonce(db, prepared.id, fields.NONCE ?? '');

    return json({
      actionUrl: config.gatewayUrl,
      fields,
      orderId: prepared.id,
      order: prepared.boricaOrder,
      amount: prepared.amount,
      currency: prepared.currency,
      mode: config.mode,
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'Unable to start the card payment.', 400);
  }
}

export async function handleBoricaCallback(request: Request, env: BoricaEnv) {
  if (request.method !== 'POST') {
    return resultRedirect(request, null, 'unavailable');
  }

  let config: BoricaConfig;
  try {
    config = await readBoricaConfig(env);
  } catch {
    return resultRedirect(request, null, 'unavailable');
  }

  const fields = await readFields(request);
  const verified = await verifyMac(
    responseMacSource(fields),
    fields.P_SIGN ?? '',
    config.boricaPublicKey,
  );
  const db = d1(env.DB);
  await ensureBoricaSchema(db);
  const applied = await applyVerifiedSale(db, fields, verified, {
    terminal: config.terminal,
    currency: config.currency,
  });

  if (!verified) {
    return resultRedirect(request, null, 'unverified');
  }
  if (!applied.orderId) {
    return resultRedirect(request, null, 'unknown');
  }
  return resultRedirect(request, applied.orderId);
}

export async function handleBoricaResult(request: Request, env: BoricaEnv) {
  if (request.method !== 'GET') {
    return fail('Method not allowed.', 405);
  }

  const ref = new URL(request.url).searchParams.get('ref')?.trim() ?? '';
  if (!ref) {
    return json({ state: 'unknown' });
  }

  const db = d1(env.DB);
  await ensureBoricaSchema(db);
  const order = await loadOrderById(db, ref);
  if (!order || order.payment_status === 'cash_on_delivery') {
    return json({ state: 'unknown' });
  }

  let currency = 'EUR';
  try {
    currency = (await readBoricaConfig(env)).currency;
  } catch {
    currency = 'EUR';
  }
  return json(orderView(order, currency));
}

export async function handleBoricaStatus(request: Request, env: BoricaEnv, admin: boolean) {
  if (request.method !== 'POST') {
    return fail('Method not allowed.', 405);
  }

  const body = await readJson(request);
  const ref = text(body?.orderId, 80) || text(body?.ref, 80);
  if (!ref) {
    return fail('orderId is required.', 400);
  }

  let config: BoricaConfig;
  try {
    config = await readBoricaConfig(env);
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'BORICA is not configured.', 503);
  }

  const db = d1(env.DB);
  await ensureBoricaSchema(db);
  const order = await loadOrderById(db, ref);
  if (!order || !order.borica_order) {
    return fail('Card order not found.', 404);
  }

  const state = publicOrderState(order.payment_status);
  if (!admin && state !== 'pending') {
    return json(orderView(order, config.currency));
  }

  if (!admin) {
    const checked = await db.get<{ borica_checked_at: string | null }>(
      'SELECT borica_checked_at FROM orders WHERE id = ?',
      order.id,
    );
    const last = Date.parse(checked?.borica_checked_at ?? '');
    if (Number.isFinite(last) && Date.now() - last < 20_000) {
      return json(orderView(order, config.currency));
    }
  }

  await db.run('UPDATE orders SET borica_checked_at = ? WHERE id = ?', new Date().toISOString(), order.id);
  try {
    const responseFields = await postGateway(config, buildStatusFields({
      terminal: config.terminal,
      order: order.borica_order,
      tranTrtype: '1',
    }));
    const verified = await verifyMac(responseMacSource(responseFields), responseFields.P_SIGN ?? '', config.boricaPublicKey);
    await applyVerifiedSale(db, responseFields, verified, {
      terminal: config.terminal,
      currency: config.currency,
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'BORICA status check failed.', 502);
  }

  const fresh = await loadOrderById(db, order.id);
  return json(fresh ? orderView(fresh, config.currency) : { state: 'unknown' });
}

export async function handleBoricaReversal(request: Request, env: BoricaEnv) {
  if (request.method !== 'POST') {
    return fail('Method not allowed.', 405);
  }

  const body = await readJson(request);
  const ref = text(body?.orderId, 80);
  if (!ref) {
    return fail('orderId is required.', 400);
  }

  let config: BoricaConfig;
  try {
    config = await readBoricaConfig(env);
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'BORICA is not configured.', 503);
  }

  const db = d1(env.DB);
  await ensureBoricaSchema(db);
  const order = await loadOrderById(db, ref);
  if (!order || !order.borica_order) {
    return fail('Card order not found.', 404);
  }
  if (order.payment_status === 'reversed') {
    return json({ ...orderView(order, config.currency), outcome: 'duplicate' });
  }
  if (order.payment_status !== 'approved' || !order.borica_rrn || !order.borica_int_ref || !order.borica_amount) {
    return fail('Reversal needs a verified payment with RRN and INT_REF.', 409);
  }

  try {
    const responseFields = await postGateway(config, buildReversalFields({
      terminal: config.terminal,
      merchantId: config.merchantId,
      merchantName: config.merchantName,
      merchantUrl: config.merchantUrl,
      country: config.country,
      currency: config.currency,
      amount: order.borica_amount,
      order: order.borica_order,
      internalOrderId: order.id,
      email: order.email,
      rrn: order.borica_rrn,
      intRef: order.borica_int_ref,
    }));
    const verified = await verifyMac(responseMacSource(responseFields), responseFields.P_SIGN ?? '', config.boricaPublicKey);
    if (!verified) {
      return fail('BORICA reversal response signature is invalid.', 502);
    }
    if (!amountsMatch(responseFields.AMOUNT, order.borica_amount)) {
      return fail('BORICA reversal amount does not match the order.', 502);
    }
    const applied = await applyVerifiedReversal(db, responseFields, true, {
      terminal: config.terminal,
      currency: config.currency,
    });
    const fresh = await loadOrderById(db, order.id);
    return json({
      ...(fresh ? orderView(fresh, config.currency) : { state: 'unknown' }),
      outcome: applied.outcome,
      rc: responseFields.RC ?? null,
      action: responseFields.ACTION ?? null,
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'BORICA reversal failed.', 502);
  }
}
