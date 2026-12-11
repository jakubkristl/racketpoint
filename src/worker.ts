import {
	applyBlackFridayUnsquashableDiscount,
	applyCatalogPriceYtecDunlop,
	applyDunlopEyewearAndBallPrices,
	applyShopPriceMatch,
	applySquashpointInvoice248151,
	applySquashpointInvoice247673,
	applyOnsiteSaleOct12026,
	applyOnsiteSaleOct92026,
	applyOnsiteSaleOct122026,
	applyOnsiteSaleNov132026,
	applyOnsiteSaleNov142026,
	applyOnsiteSaleNov152026,
	applyOnsiteSaleNov172026,
	applyOnsiteSaleNov212026,
	applyOnsiteSaleNov282026,
	applySquashpointInvoice248301,
	applyVictorA170AListing,
	applySellableCatalogSync,
	blackFridayUnsquashableStatus,
	cancelAuditCodProbe,
	catalogPriceYtecDunlopStatus,
	clearBlackFridayUnsquashableDiscount,
	clearTestAuditOrders,
	clearTestAuditOrdersStatus,
	adminSalesStats,
	createStorefrontOrder,
	listStockMovements,
	listStorefrontOrders,
	invoice247673Status,
	onsiteSaleOct1Status,
	onsiteSaleOct9Status,
	onsiteSaleOct12Status,
	onsiteSaleNov13Status,
	onsiteSaleNov14Status,
	onsiteSaleNov15Status,
	onsiteSaleNov17Status,
	onsiteSaleNov21Status,
	onsiteSaleNov28Status,
	invoice248301Status,
	victorA170AStatus,
	paymentGatewaysResponse,
	syncCatalogFromRequest,
	updateStorefrontOrderStatus,
} from './workerCommerce';
import { renderReturnPolicyFallbackHtml } from './data/returnPolicy';
import { canonicalHrefForPath, withCanonical, wwwRedirectTarget } from './shopCanonical';
import {
	handleBoricaCallback,
	handleBoricaInit,
	handleBoricaResult,
	handleBoricaReversal,
	handleBoricaStatus,
} from './borica/http';

type ProductPayload = {
	title?: string;
	description?: string;
	brand?: string;
	sport?: string;
	subCategory?: string;
	costPrice?: number;
	sellingPrice?: number;
	discountPrice?: number | null;
	hidden?: boolean;
	stock?: number;
	imageArray?: string[];
	attributes?: Record<string, unknown>;
	weightGrams?: number | null;
	balance?: string | null;
	rating?: number;
};

type WorkerEnvironment = Env & {
	ADMIN_EMAIL?: string;
	ADMIN_PASSWORD?: string;
	BORICA_PRIVATE_KEY_PEM?: string;
	BORICA_TERMINAL_ID?: string;
};
const encoder = new TextEncoder();
let adminUserReady = false;
let onsiteSaleOct1Attempted = false;
let onsiteSaleOct9Attempted = false;
let onsiteSaleOct12Attempted = false;
let onsiteSaleNov13Attempted = false;
let onsiteSaleNov14Attempted = false;
let onsiteSaleNov15Attempted = false;
let onsiteSaleNov17Attempted = false;
let onsiteSaleNov21Attempted = false;
let onsiteSaleNov28Attempted = false;
let squashpointInvoice248301Attempted = false;
let victorA170AAttempted = false;
let squashpointInvoice247673Attempted = false;
let catalogPriceYtecDunlopAttempted = false;
let dunlopEyewearBallPriceAttempted = false;
let shopPriceMatchAttempted = false;
let squashpointInvoice248151Attempted = false;
let blackFridayUnsquashableAttempted = false;
let auditCodCancelAttempted = false;
let clearTestAuditOrdersAttempted = false;
let sellableCatalogPumpRunning = false;
let productHiddenColumnReady = false;

const schema = `
	CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL, addresses TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL);
	CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at TEXT NOT NULL);
	CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, title TEXT NOT NULL, slug TEXT UNIQUE NOT NULL, description TEXT NOT NULL, brand TEXT NOT NULL, sport TEXT NOT NULL, sub_category TEXT NOT NULL, cost_price REAL NOT NULL, selling_price REAL NOT NULL, discount_price REAL, stock INTEGER NOT NULL, images TEXT NOT NULL, attributes TEXT NOT NULL, sizes TEXT NOT NULL DEFAULT '[]', weight_grams INTEGER, balance TEXT, rating REAL NOT NULL DEFAULT 4.5, created_at TEXT NOT NULL);
	CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, email TEXT NOT NULL, full_name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Pending', total_amount REAL NOT NULL, payment_method TEXT NOT NULL, payment_status TEXT NOT NULL DEFAULT 'pending', address TEXT, items TEXT NOT NULL, notes TEXT, created_at TEXT NOT NULL);
`;

const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
const fail = (error: string, status: number) => json({ error }, status);
const text = (value: unknown, limit = 4000) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const numeric = (value: unknown, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;

function base64(bytes: Uint8Array) { let result = ''; for (const byte of bytes) result += String.fromCharCode(byte); return btoa(result); }
function fromBase64(value: string) { return Uint8Array.from(atob(value), (character) => character.charCodeAt(0)); }
async function hashPassword(password: string, salt = crypto.getRandomValues(new Uint8Array(16))) {
	const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
	const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 50000, hash: 'SHA-256' }, key, 256);
	return `${base64(salt)}:${base64(new Uint8Array(bits))}`;
}
async function passwordMatches(password: string, stored: string) {
	const [salt, hash] = stored.split(':'); if (!salt || !hash) return false;
	const actual = fromBase64((await hashPassword(password, fromBase64(salt))).split(':')[1]); const expected = fromBase64(hash);
	if (actual.length !== expected.length) return false;
	let difference = 0; for (let index = 0; index < actual.length; index += 1) difference |= actual[index] ^ expected[index];
	return difference === 0;
}

async function ensureAdminUser(env: WorkerEnvironment) {
	if (adminUserReady) {
		return;
	}

	const email = text(env.ADMIN_EMAIL || 'admin@racketpoint.bg', 254).toLowerCase();
	const password = env.ADMIN_PASSWORD ?? '';
	if (!/^\S+@\S+\.\S+$/.test(email) || password.length < 8) {
		adminUserReady = true;
		return;
	}

	const hash = await hashPassword(password);
	const existing = await env.DB.prepare('SELECT id FROM users WHERE email=?').bind(email).first<{ id: string }>();
	if (existing?.id) {
		await env.DB.prepare('UPDATE users SET password_hash=?, role=? WHERE id=?').bind(hash, 'ADMIN', existing.id).run();
	} else {
		await env.DB.prepare('INSERT INTO users (id,name,email,password_hash,role,addresses,created_at) VALUES (?,?,?,?,?,?,?)')
			.bind(`adm_${crypto.randomUUID()}`, 'Racketpoint Admin', email, hash, 'ADMIN', '[]', new Date().toISOString())
			.run();
	}

	adminUserReady = true;
}

async function auth(request: Request, env: WorkerEnvironment, register: boolean) {
	const body = await request.json<{ name?: string; email?: string; password?: string }>();
	const email = text(body.email, 254).toLowerCase(); const password = body.password ?? '';
	if (!/^\S+@\S+\.\S+$/.test(email) || password.length < 8) return fail('Valid email and password of at least 8 characters are required.', 400);
	let user = await env.DB.prepare('SELECT id,name,email,role,addresses,password_hash FROM users WHERE email=?').bind(email).first<{ id: string; name: string; email: string; role: string; addresses: string; password_hash: string }>();
	if (register) {
		const name = text(body.name, 80); if (!name) return fail('Name is required.', 400); if (user) return fail('Account already exists.', 409);
		user = { id: `usr_${crypto.randomUUID()}`, name, email, role: 'USER', addresses: '[]', password_hash: await hashPassword(password) };
		await env.DB.prepare('INSERT INTO users (id,name,email,password_hash,role,addresses,created_at) VALUES (?,?,?,?,?,?,?)').bind(user.id, user.name, user.email, user.password_hash, user.role, user.addresses, new Date().toISOString()).run();
	} else if (!user || !await passwordMatches(password, user.password_hash)) return fail('Invalid credentials.', 401);
	const token = crypto.randomUUID(); await env.DB.prepare('INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?,?)').bind(token, user.id, new Date(Date.now() + 604800000).toISOString()).run();
	return json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role, addresses: JSON.parse(user.addresses) } }, register ? 201 : 200);
}

async function isAdmin(request: Request, env: Env) {
	const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim();
	if (!token) return false;
	const session = await env.DB.prepare("SELECT u.id FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>? AND u.role='ADMIN'")
		.bind(token, new Date().toISOString()).first();
	return Boolean(session);
}

function productRow(row: Record<string, unknown>) {
	return {
		id: row.id, title: row.title, slug: row.slug, description: row.description, brand: row.brand, sport: row.sport,
		subCategory: row.sub_category, costPrice: row.cost_price, sellingPrice: row.selling_price, discountPrice: row.discount_price,
		stock: row.stock, imageArray: JSON.parse(String(row.images ?? '[]')), attributes: JSON.parse(String(row.attributes ?? '{}')),
		sizes: JSON.parse(String(row.sizes ?? '[]')), weightGrams: row.weight_grams, balance: row.balance, rating: row.rating, createdAt: row.created_at,
		hidden: row.hidden === 1 || row.hidden === true || row.hidden === '1',
	};
}

async function hasProductHiddenColumn(env: { DB: D1Database }) {
	if (productHiddenColumnReady) {
		return true;
	}

	const info = await env.DB.prepare('PRAGMA table_info(products)').all<{ name: string }>();
	productHiddenColumnReady = (info.results ?? []).some((column) => column.name === 'hidden');
	return productHiddenColumnReady;
}

function xmlEscape(value: string) {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

async function sitemapDocument(env: WorkerEnvironment) {
	const hiddenReady = await hasProductHiddenColumn(env);
	const sql = hiddenReady
		? 'SELECT id FROM products WHERE COALESCE(hidden, 0) = 0 ORDER BY id'
		: 'SELECT id FROM products ORDER BY id';
	const rows = await env.DB.prepare(sql).all<{ id: string }>();
	const origin = 'https://racketpoint.bg';
	const urls = [
		`${origin}/`,
		`${origin}/category/squash`,
		`${origin}/category/tennis`,
		`${origin}/category/badminton`,
		`${origin}/category/padel`,
		`${origin}/category/table-tennis`,
		...(rows.results ?? []).map((row) => `${origin}/product/${encodeURIComponent(row.id)}`),
	];
	const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((loc) => `  <url><loc>${xmlEscape(loc)}</loc></url>`).join('\n')}\n</urlset>\n`;
	return new Response(body, {
		status: 200,
		headers: {
			'content-type': 'application/xml; charset=utf-8',
			'cache-control': 'public, max-age=300',
		},
	});
}

async function productDocument(request: Request, env: WorkerEnvironment) {
	const url = new URL(request.url);
	let sku = '';
	try {
		sku = decodeURIComponent(url.pathname.replace(/^\/product\//, '').replace(/\/$/, ''));
	} catch {
		return env.ASSETS.fetch(request);
	}
	if (sku && await hasProductHiddenColumn(env)) {
		const row = await env.DB.prepare('SELECT hidden FROM products WHERE id = ? LIMIT 1')
			.bind(sku)
			.first<{ hidden: number | null }>();
		if (row && Number(row.hidden) === 1) {
			const html = '<!doctype html><html lang="bg"><head><meta charset="utf-8"><title>Продуктът не е намерен</title></head><body><h1>Продуктът не е намерен.</h1><p><a href="/">Начало</a></p></body></html>';
			return new Response(request.method === 'HEAD' ? null : html, {
				status: 404,
				headers: {
					'content-type': 'text/html; charset=utf-8',
					'cache-control': 'no-store',
				},
			});
		}
	}

	return env.ASSETS.fetch(request);
}

async function products(request: Request, env: Env) {
	if (request.method === 'GET') {
		const rows = await env.DB.prepare('SELECT * FROM products ORDER BY created_at DESC').all<Record<string, unknown>>();
		return json(rows.results.map(productRow));
	}

	if (request.method !== 'PUT' && request.method !== 'POST') return fail('Method not allowed.', 405);
	if (!await isAdmin(request, env)) return fail('Admin role required.', 403);
	const body = await request.json<ProductPayload>();
	const url = new URL(request.url);
	const id = text(url.searchParams.get('id'), 120) || `prd_${crypto.randomUUID()}`;
	const title = text(body.title, 180);
	if (!title) return fail('Product title is required.', 400);
	const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || id;
	await env.DB.prepare(`INSERT INTO products (id,title,slug,description,brand,sport,sub_category,cost_price,selling_price,discount_price,stock,images,attributes,sizes,weight_grams,balance,rating,created_at)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT(id) DO UPDATE SET title=excluded.title,slug=excluded.slug,description=excluded.description,brand=excluded.brand,sport=excluded.sport,sub_category=excluded.sub_category,cost_price=excluded.cost_price,selling_price=excluded.selling_price,discount_price=excluded.discount_price,stock=excluded.stock,images=excluded.images,attributes=excluded.attributes,weight_grams=excluded.weight_grams,balance=excluded.balance,rating=excluded.rating`)
		.bind(id, title, slug, text(body.description), text(body.brand), text(body.sport), text(body.subCategory), Math.max(0, numeric(body.costPrice)), Math.max(0, numeric(body.sellingPrice)), body.discountPrice == null ? null : Math.max(0, numeric(body.discountPrice)), Math.max(0, Math.trunc(numeric(body.stock))), JSON.stringify(body.imageArray ?? []), JSON.stringify(body.attributes ?? {}), '[]', body.weightGrams == null ? null : Math.trunc(numeric(body.weightGrams)), text(body.balance) || null, Math.max(0, numeric(body.rating, 4.5)), new Date().toISOString()).run();
	const hiddenStored = await hasProductHiddenColumn(env);
	if (hiddenStored && typeof body.hidden === 'boolean') {
		await env.DB.prepare('UPDATE products SET hidden = ? WHERE id = ?')
			.bind(body.hidden ? 1 : 0, id)
			.run();
	}
	return json({ id, ok: true, hiddenStored }, request.method === 'POST' ? 201 : 200);
}

async function maybeApplyOnsiteSale(env: WorkerEnvironment) {
	if (onsiteSaleOct1Attempted) {
		return;
	}

	onsiteSaleOct1Attempted = true;
	try {
		await applyOnsiteSaleOct12026(env);
	} catch {
		// Allow retry on a later isolate if stock/products were not ready yet.
		onsiteSaleOct1Attempted = false;
	}
}

async function maybeApplyOnsiteSaleOct9(env: WorkerEnvironment) {
	if (onsiteSaleOct9Attempted) {
		return;
	}

	onsiteSaleOct9Attempted = true;
	try {
		await applyOnsiteSaleOct92026(env);
	} catch {
		onsiteSaleOct9Attempted = false;
	}
}

async function maybeApplyOnsiteSaleOct12(env: WorkerEnvironment) {
	if (onsiteSaleOct12Attempted) {
		return;
	}

	onsiteSaleOct12Attempted = true;
	try {
		await applyOnsiteSaleOct122026(env);
	} catch {
		onsiteSaleOct12Attempted = false;
	}
}

/** Squashpoint invoice 248151: Jakub's sell prices and the new Head Cyber Tour. */
async function maybeApplyOnsiteSaleNov13(env: WorkerEnvironment) {
	if (onsiteSaleNov13Attempted) {
		return;
	}

	onsiteSaleNov13Attempted = true;
	try {
		await applyOnsiteSaleNov132026(env);
	} catch {
		onsiteSaleNov13Attempted = false;
	}
}

async function maybeApplyOnsiteSaleNov14(env: WorkerEnvironment) {
	if (onsiteSaleNov14Attempted) {
		return;
	}

	onsiteSaleNov14Attempted = true;
	try {
		await applyOnsiteSaleNov142026(env);
	} catch {
		onsiteSaleNov14Attempted = false;
	}
}

async function maybeApplyOnsiteSaleNov15(env: WorkerEnvironment) {
	if (onsiteSaleNov15Attempted) {
		return;
	}

	onsiteSaleNov15Attempted = true;
	try {
		await applyOnsiteSaleNov152026(env);
	} catch {
		onsiteSaleNov15Attempted = false;
	}
}

async function maybeApplyOnsiteSaleNov17(env: WorkerEnvironment) {
	if (onsiteSaleNov17Attempted) {
		return;
	}

	onsiteSaleNov17Attempted = true;
	try {
		await applyOnsiteSaleNov172026(env);
	} catch {
		onsiteSaleNov17Attempted = false;
	}
}

async function maybeApplyOnsiteSaleNov21(env: WorkerEnvironment) {
	if (onsiteSaleNov21Attempted) {
		return;
	}

	onsiteSaleNov21Attempted = true;
	try {
		await applyOnsiteSaleNov212026(env);
	} catch {
		onsiteSaleNov21Attempted = false;
	}
}

async function maybeApplySquashpointInvoice248301(env: WorkerEnvironment) {
	if (squashpointInvoice248301Attempted) {
		return;
	}

	squashpointInvoice248301Attempted = true;
	try {
		await applySquashpointInvoice248301(env);
	} catch {
		squashpointInvoice248301Attempted = false;
	}
}

async function maybeApplyOnsiteSaleNov28(env: WorkerEnvironment) {
	if (onsiteSaleNov28Attempted) {
		return;
	}

	onsiteSaleNov28Attempted = true;
	try {
		await applyOnsiteSaleNov282026(env);
	} catch {
		onsiteSaleNov28Attempted = false;
	}
}

async function maybeApplyVictorA170A(env: WorkerEnvironment) {
	if (victorA170AAttempted) {
		return;
	}

	victorA170AAttempted = true;
	try {
		await applyVictorA170AListing(env);
	} catch {
		victorA170AAttempted = false;
	}
}

async function maybeApplySquashpointInvoice247673(env: WorkerEnvironment) {
	if (squashpointInvoice247673Attempted) {
		return;
	}

	squashpointInvoice247673Attempted = true;
	try {
		await applySquashpointInvoice247673(env);
	} catch {
		squashpointInvoice247673Attempted = false;
	}
}

async function maybeApplySquashpointInvoice248151(env: WorkerEnvironment) {
	if (squashpointInvoice248151Attempted) {
		return;
	}

	squashpointInvoice248151Attempted = true;
	try {
		await applySquashpointInvoice248151(env);
	} catch {
		squashpointInvoice248151Attempted = false;
	}
}

/** List-price locks for Y-TEC PRO 120/125 + Dunlop Sonic Core Ultimate 132. */
async function maybeApplyCatalogPriceYtecDunlop(env: WorkerEnvironment) {
	if (catalogPriceYtecDunlopAttempted) {
		return;
	}

	catalogPriceYtecDunlopAttempted = true;
	try {
		await applyCatalogPriceYtecDunlop(env);
	} catch {
		catalogPriceYtecDunlopAttempted = false;
	}
}

/** Dunlop Junior Eyewear €29 and the single Pro double-yellow ball €4. */
async function maybeApplyDunlopEyewearAndBallPrices(env: WorkerEnvironment) {
	if (dunlopEyewearBallPriceAttempted) {
		return;
	}

	dunlopEyewearBallPriceAttempted = true;
	try {
		await applyDunlopEyewearAndBallPrices(env);
	} catch {
		dunlopEyewearBallPriceAttempted = false;
	}
}

/** Raise Carboflex 120 X-Top V2 club shelf to €165. Does not clear sale discounts. */
async function maybeApplyShopPriceMatch(env: WorkerEnvironment) {
	if (shopPriceMatchAttempted) {
		return;
	}

	shopPriceMatchAttempted = true;
	try {
		await applyShopPriceMatch(env);
	} catch {
		shopPriceMatchAttempted = false;
	}
}

/** Date-gated BF Unsquashable 10%: apply while live, clear after Mon 16 Sofia. */
async function maybeApplyBlackFridayUnsquashable(env: WorkerEnvironment) {
	if (blackFridayUnsquashableAttempted) {
		return;
	}

	blackFridayUnsquashableAttempted = true;
	try {
		const applyResult = await applyBlackFridayUnsquashableDiscount(env);
		if (
			'reason' in applyResult
			&& (applyResult.reason === 'after-window' || applyResult.reason === 'already-cleared')
		) {
			await clearBlackFridayUnsquashableDiscount(env);
		}
	} catch {
		blackFridayUnsquashableAttempted = false;
	}
}

async function maybeCancelAuditCod(env: WorkerEnvironment) {
	if (auditCodCancelAttempted) {
		return;
	}

	auditCodCancelAttempted = true;
	try {
		await cancelAuditCodProbe(env);
	} catch {
		auditCodCancelAttempted = false;
	}
}

async function maybeClearTestAuditOrders(env: WorkerEnvironment) {
	if (clearTestAuditOrdersAttempted) {
		return;
	}

	clearTestAuditOrdersAttempted = true;
	try {
		await clearTestAuditOrders(env);
	} catch {
		clearTestAuditOrdersAttempted = false;
	}
}

/** Light migrations only — never block storefront reads on catalog seed. */
async function maybeApplyOpsMigrations(env: WorkerEnvironment) {
	await maybeApplyOnsiteSale(env);
	await maybeApplyOnsiteSaleOct9(env);
	await maybeApplyOnsiteSaleOct12(env);
	await maybeApplyCatalogPriceYtecDunlop(env);
	await maybeApplySquashpointInvoice248151(env);
	await maybeApplySquashpointInvoice247673(env);
	await maybeApplyOnsiteSaleNov13(env);
	await maybeApplyOnsiteSaleNov14(env);
	await maybeApplyOnsiteSaleNov15(env);
	await maybeApplyOnsiteSaleNov17(env);
	await maybeApplyOnsiteSaleNov21(env);
	await maybeApplySquashpointInvoice248301(env);
	await maybeApplyOnsiteSaleNov28(env);
	await maybeApplyVictorA170A(env);
	await maybeApplyShopPriceMatch(env);
	await maybeApplyDunlopEyewearAndBallPrices(env);
	await maybeApplyBlackFridayUnsquashable(env);
	await maybeCancelAuditCod(env);
	await maybeClearTestAuditOrders(env);
}

/**
 * Pump sellable catalog sync in the background (chunked) so /api/products stays fast.
 * Each invocation advances several chunks until done or the isolate budget is used.
 */
function scheduleSellableCatalogSync(env: WorkerEnvironment, ctx?: ExecutionContext) {
	if (sellableCatalogPumpRunning) {
		return;
	}

	const pump = async () => {
		sellableCatalogPumpRunning = true;
		try {
			for (let step = 0; step < 8; step += 1) {
				const result = await applySellableCatalogSync(env);
				if (!result.applied || result.done) {
					break;
				}
			}
		} catch {
			// Retry on a later request/isolate.
		} finally {
			sellableCatalogPumpRunning = false;
		}
	};

	if (ctx?.waitUntil) {
		ctx.waitUntil(pump());
		return;
	}

	void pump();
}

const shopInbox = 'jakubkristl77@gmail.com';

async function returnPolicyDocument(request: Request, env: WorkerEnvironment) {
	const requestUrl = new URL(request.url);
	if (requestUrl.pathname === '/return-policy/') {
		requestUrl.pathname = '/return-policy';
		return Response.redirect(requestUrl.toString(), 301);
	}

	const assetUrl = new URL(request.url);
	assetUrl.pathname = '/index.html';
	assetUrl.search = '';
	const asset = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: 'GET' }));
	if (!asset.ok) {
		return env.ASSETS.fetch(request);
	}

	let html = withCanonical(await asset.text(), 'https://racketpoint.bg/return-policy');
	const fallback = renderReturnPolicyFallbackHtml();
	const marker = '<div id="root"></div>';
	const body = html.includes('id="return-policy-noscript"')
		? html
		: html.includes(marker)
			? html.replace(marker, `${marker}\n${fallback}`)
			: html.replace('</body>', `${fallback}</body>`);
	const headers = new Headers(asset.headers);
	headers.delete('content-encoding');
	headers.delete('content-length');
	headers.delete('etag');
	headers.set('content-type', 'text/html; charset=utf-8');
	headers.set('cache-control', 'no-store');
	headers.set('content-length', String(encoder.encode(body).byteLength));
	return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers });
}

/** Apex homepage only. Other routes keep their own document and are not marked as this URL. */
async function homepageDocument(request: Request, env: WorkerEnvironment) {
	const assetUrl = new URL(request.url);
	assetUrl.pathname = '/index.html';
	assetUrl.search = '';
	const asset = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: 'GET' }));
	if (!asset.ok) {
		return env.ASSETS.fetch(request);
	}

	const html = withCanonical(await asset.text(), 'https://racketpoint.bg/');
	const headers = new Headers(asset.headers);
	headers.delete('content-encoding');
	headers.delete('content-length');
	headers.delete('etag');
	headers.set('content-type', 'text/html; charset=utf-8');
	headers.set('content-length', String(encoder.encode(html).byteLength));
	return new Response(request.method === 'HEAD' ? null : html, { status: 200, headers });
}

export default {
	async email(message) {
		if (!/@racketpoint\.bg$/i.test(message.to)) {
			message.setReject('Unknown recipient');
			return;
		}

		await message.forward(shopInbox);
	},
	async fetch(request, env: WorkerEnvironment, ctx) {
		try {
			const preferred = wwwRedirectTarget(request.url);
			if (preferred) {
				return Response.redirect(preferred, 301);
			}

			const requestUrl = new URL(request.url);
			const path = requestUrl.pathname;
			if (path === '/api/auth/register' && request.method === 'POST') {
				await env.DB.exec(schema);
				await ensureAdminUser(env);
				return auth(request, env, true);
			}
			if (path === '/api/auth/login' && request.method === 'POST') {
				await env.DB.exec(schema);
				await ensureAdminUser(env);
				return auth(request, env, false);
			}
			if (path === '/api/products') {
				await env.DB.exec(schema);
				await maybeApplyOpsMigrations(env);
				scheduleSellableCatalogSync(env, ctx);
				return products(request, env);
			}
			if (path === '/api/payments/gateways' && request.method === 'GET') {
				return paymentGatewaysResponse(env);
			}
			if (path === '/api/payments/borica/init' && request.method === 'POST') {
				await env.DB.exec(schema);
				return handleBoricaInit(request, env);
			}
			if (path === '/api/payments/borica/callback' && request.method === 'POST') {
				await env.DB.exec(schema);
				return handleBoricaCallback(request, env);
			}
			if (path === '/api/payments/borica/result' && request.method === 'GET') {
				await env.DB.exec(schema);
				return handleBoricaResult(request, env);
			}
			if (path === '/api/payments/borica/status' && request.method === 'POST') {
				await env.DB.exec(schema);
				return handleBoricaStatus(request, env, await isAdmin(request, env));
			}
			if (path === '/api/payments/borica/reversal' && request.method === 'POST') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				return handleBoricaReversal(request, env);
			}
			if (path === '/api/system/catalog-sync' && request.method === 'POST') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				return syncCatalogFromRequest(request, env);
			}
			if (path === '/api/orders/create' && request.method === 'POST') {
				await env.DB.exec(schema);
				try {
					await maybeApplyOpsMigrations(env);
					scheduleSellableCatalogSync(env, ctx);
					return await createStorefrontOrder(request, env);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Order create failed.', 500);
				}
			}
			if (path === '/api/orders' && request.method === 'GET') {
				await env.DB.exec(schema);
				await maybeApplyOpsMigrations(env);
				scheduleSellableCatalogSync(env, ctx);
				const includeAll = new URL(request.url).searchParams.get('all') === '1';
				if (includeAll && !await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				return listStorefrontOrders(request, env);
			}
			if (path === '/api/orders/status' && request.method === 'PUT') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				return updateStorefrontOrderStatus(request, env);
			}
			if (path === '/api/admin/stats' && request.method === 'GET') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				return adminSalesStats(env);
			}
			if (path === '/api/admin/stock-movements' && request.method === 'GET') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				return listStockMovements(env);
			}
			if (path === '/api/admin/onsite-sale-oct1' && request.method === 'GET') {
				await env.DB.exec(schema);
				try {
					await maybeApplyOnsiteSale(env);
					return await onsiteSaleOct1Status(env);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale status failed.', 500);
				}
			}
			if (path === '/api/admin/onsite-sale-oct1' && request.method === 'POST') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				onsiteSaleOct1Attempted = false;
				try {
					const result = await applyOnsiteSaleOct12026(env);
					onsiteSaleOct1Attempted = true;
					return json(result);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale failed.', 500);
				}
			}
			if (path === '/api/admin/onsite-sale-oct9' && request.method === 'GET') {
				await env.DB.exec(schema);
				try {
					await maybeApplyOnsiteSaleOct9(env);
					return await onsiteSaleOct9Status(env);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale status failed.', 500);
				}
			}
			if (path === '/api/admin/onsite-sale-oct9' && request.method === 'POST') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				onsiteSaleOct9Attempted = false;
				try {
					const result = await applyOnsiteSaleOct92026(env);
					onsiteSaleOct9Attempted = true;
					return json(result);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale failed.', 500);
				}
			}
			if (path === '/api/admin/onsite-sale-oct12' && request.method === 'GET') {
				await env.DB.exec(schema);
				try {
					await maybeApplyOnsiteSaleOct12(env);
					return await onsiteSaleOct12Status(env);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale status failed.', 500);
				}
			}
			if (path === '/api/admin/onsite-sale-oct12' && request.method === 'POST') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				onsiteSaleOct12Attempted = false;
				try {
					const result = await applyOnsiteSaleOct122026(env);
					onsiteSaleOct12Attempted = true;
					return json(result);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale failed.', 500);
				}
			}
			if (path === '/api/admin/invoice-247673' && request.method === 'GET') {
				await env.DB.exec(schema);
				try {
					await maybeApplySquashpointInvoice247673(env);
					return await invoice247673Status(env);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Invoice status failed.', 500);
				}
			}
			if (path === '/api/admin/invoice-247673' && request.method === 'POST') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				squashpointInvoice247673Attempted = false;
				try {
					const result = await applySquashpointInvoice247673(env);
					squashpointInvoice247673Attempted = true;
					return json(result);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Invoice apply failed.', 500);
				}
			}
			if (path === '/api/admin/onsite-sale-nov13' && request.method === 'GET') {
				await env.DB.exec(schema);
				try {
					await maybeApplySquashpointInvoice247673(env);
					await maybeApplyOnsiteSaleNov13(env);
					return await onsiteSaleNov13Status(env);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale status failed.', 500);
				}
			}
			if (path === '/api/admin/onsite-sale-nov13' && request.method === 'POST') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				squashpointInvoice247673Attempted = false;
				onsiteSaleNov13Attempted = false;
				try {
					await applySquashpointInvoice247673(env);
					squashpointInvoice247673Attempted = true;
					const result = await applyOnsiteSaleNov132026(env);
					onsiteSaleNov13Attempted = true;
					return json(result);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale failed.', 500);
				}
			}
			if (path === '/api/admin/onsite-sale-nov14' && request.method === 'GET') {
				await env.DB.exec(schema);
				try {
					await maybeApplyOnsiteSaleNov14(env);
					return await onsiteSaleNov14Status(env);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale status failed.', 500);
				}
			}
			if (path === '/api/admin/onsite-sale-nov14' && request.method === 'POST') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				onsiteSaleNov14Attempted = false;
				try {
					const result = await applyOnsiteSaleNov142026(env);
					onsiteSaleNov14Attempted = true;
					return json(result);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale failed.', 500);
				}
			}
			if (path === '/api/admin/onsite-sale-nov15' && request.method === 'GET') {
				await env.DB.exec(schema);
				try {
					await maybeApplyOnsiteSaleNov15(env);
					return await onsiteSaleNov15Status(env);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale status failed.', 500);
				}
			}
			if (path === '/api/admin/onsite-sale-nov15' && request.method === 'POST') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				onsiteSaleNov15Attempted = false;
				try {
					const result = await applyOnsiteSaleNov152026(env);
					onsiteSaleNov15Attempted = true;
					return json(result);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale failed.', 500);
				}
			}
			if (path === '/api/admin/onsite-sale-nov17' && request.method === 'GET') {
				await env.DB.exec(schema);
				try {
					await maybeApplyOnsiteSaleNov17(env);
					return await onsiteSaleNov17Status(env);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale status failed.', 500);
				}
			}
			if (path === '/api/admin/onsite-sale-nov17' && request.method === 'POST') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				onsiteSaleNov17Attempted = false;
				try {
					const result = await applyOnsiteSaleNov172026(env);
					onsiteSaleNov17Attempted = true;
					return json(result);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale failed.', 500);
				}
			}
			if (path === '/api/admin/onsite-sale-nov21' && request.method === 'GET') {
				await env.DB.exec(schema);
				try {
					await maybeApplyOnsiteSaleNov21(env);
					return await onsiteSaleNov21Status(env);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale status failed.', 500);
				}
			}
			if (path === '/api/admin/onsite-sale-nov21' && request.method === 'POST') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				onsiteSaleNov21Attempted = false;
				try {
					const result = await applyOnsiteSaleNov212026(env);
					onsiteSaleNov21Attempted = true;
					return json(result);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale failed.', 500);
				}
			}
			if (path === '/api/admin/invoice-248301' && request.method === 'GET') {
				await env.DB.exec(schema);
				try {
					await maybeApplySquashpointInvoice248301(env);
					return await invoice248301Status(env);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Invoice status failed.', 500);
				}
			}
			if (path === '/api/admin/invoice-248301' && request.method === 'POST') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				squashpointInvoice248301Attempted = false;
				try {
					const result = await applySquashpointInvoice248301(env);
					squashpointInvoice248301Attempted = true;
					return json(result);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Invoice apply failed.', 500);
				}
			}
			if (path === '/api/admin/onsite-sale-nov28' && request.method === 'GET') {
				await env.DB.exec(schema);
				try {
					await maybeApplyOnsiteSaleNov28(env);
					return await onsiteSaleNov28Status(env);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale status failed.', 500);
				}
			}
			if (path === '/api/admin/onsite-sale-nov28' && request.method === 'POST') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				onsiteSaleNov28Attempted = false;
				try {
					const result = await applyOnsiteSaleNov282026(env);
					onsiteSaleNov28Attempted = true;
					return json(result);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Onsite sale failed.', 500);
				}
			}
			if (path === '/api/admin/victor-a170-a' && request.method === 'GET') {
				await env.DB.exec(schema);
				try {
					await maybeApplyVictorA170A(env);
					return await victorA170AStatus(env);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Victor shoe status failed.', 500);
				}
			}
			if (path === '/api/admin/victor-a170-a' && request.method === 'POST') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				victorA170AAttempted = false;
				try {
					const result = await applyVictorA170AListing(env);
					victorA170AAttempted = true;
					return json(result);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Victor shoe listing failed.', 500);
				}
			}
			if (path === '/api/admin/catalog-price-ytec-dunlop' && request.method === 'GET') {
				await env.DB.exec(schema);
				try {
					await maybeApplyCatalogPriceYtecDunlop(env);
					return await catalogPriceYtecDunlopStatus(env);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Catalog price status failed.', 500);
				}
			}
			if (path === '/api/admin/catalog-price-ytec-dunlop' && request.method === 'POST') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				catalogPriceYtecDunlopAttempted = false;
				try {
					const result = await applyCatalogPriceYtecDunlop(env);
					catalogPriceYtecDunlopAttempted = true;
					return json(result);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Catalog price update failed.', 500);
				}
			}
			if (path === '/api/admin/bf-unsquashable' && request.method === 'GET') {
				await env.DB.exec(schema);
				try {
					await maybeApplyBlackFridayUnsquashable(env);
					return await blackFridayUnsquashableStatus(env);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Black Friday status failed.', 500);
				}
			}
			if (path === '/api/admin/bf-unsquashable' && request.method === 'POST') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				const body = await request.json<{ action?: string; force?: boolean }>().catch(() => null);
				const action = text(body?.action, 40) || 'apply';
				const force = Boolean(body?.force);
				blackFridayUnsquashableAttempted = false;
				try {
					if (action === 'clear') {
						const result = await clearBlackFridayUnsquashableDiscount(env, { force });
						blackFridayUnsquashableAttempted = true;
						return json(result);
					}
					const result = await applyBlackFridayUnsquashableDiscount(env, { force });
					blackFridayUnsquashableAttempted = true;
					return json(result);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Black Friday promo failed.', 500);
				}
			}
			if (path === '/api/admin/clear-test-orders' && request.method === 'GET') {
				await env.DB.exec(schema);
				try {
					await maybeClearTestAuditOrders(env);
					return await clearTestAuditOrdersStatus(env);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Clear test orders status failed.', 500);
				}
			}
			if (path === '/api/admin/clear-test-orders' && request.method === 'POST') {
				await env.DB.exec(schema);
				if (!await isAdmin(request, env)) {
					return fail('Admin role required.', 403);
				}
				clearTestAuditOrdersAttempted = false;
				try {
					const result = await clearTestAuditOrders(env);
					clearTestAuditOrdersAttempted = true;
					return json(result);
				} catch (error) {
					return fail(error instanceof Error ? error.message : 'Clear test orders failed.', 500);
				}
			}
			if ((request.method === 'GET' || request.method === 'HEAD') && path === '/sitemap.xml') {
				return sitemapDocument(env);
			}
			if ((request.method === 'GET' || request.method === 'HEAD') && path.startsWith('/product/')) {
				return productDocument(request, env);
			}
			if ((request.method === 'GET' || request.method === 'HEAD') && (path === '/return-policy' || path === '/return-policy/')) {
				return returnPolicyDocument(request, env);
			}
			if (
				(request.method === 'GET' || request.method === 'HEAD')
				&& requestUrl.hostname === 'racketpoint.bg'
				&& canonicalHrefForPath(path)
			) {
				return homepageDocument(request, env);
			}
			return env.ASSETS.fetch(request);
		} catch (error) {
			return fail(error instanceof Error ? error.message : 'Request failed.', 500);
		}
	},
} satisfies ExportedHandler<WorkerEnvironment>;
