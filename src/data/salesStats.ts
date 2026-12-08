/**
 * Shop P&L for the admin dashboard.
 *
 * Amounts are euros, the same unit as `orders.total_amount` and line `priceEur`
 * (a €99 onsite sale is 99, not 9900 cents and not 0.99).
 * Onsite cash sales and website orders both count. Only Cancelled and Refunded
 * are left out — there is no channel filter and no payment-status filter.
 * A date that is not a calendar month still counts; it is just not dropped.
 */

export type SalesOrderLine = {
  sku: string;
  quantity: number;
  priceEur?: number;
};

export type SalesOrder = {
  status?: string;
  createdAt?: string;
  items?: SalesOrderLine[];
  totalAmount?: number;
};

export type SalesProduct = {
  sku: string;
  name?: string;
  priceEur?: number;
  price?: string;
  costEur?: number;
};

export type SalesSummary = {
  itemsSold: number;
  revenue: number;
  cost: number;
  profit: number;
  soldWithoutCost: number;
  bestsellers: Array<{ sku: string; quantity: number; name: string }>;
  monthlyProfit: Array<{ month: string; profit: number }>;
};

const EXCLUDED_STATUSES = new Set(['cancelled', 'refunded']);

export function orderCountsInSales(order: SalesOrder) {
  const status = String(order.status ?? 'pending').trim().toLowerCase();
  return !EXCLUDED_STATUSES.has(status);
}

export function monthKeyFromCreatedAt(createdAt: string | undefined) {
  const raw = String(createdAt ?? '').trim();
  const prefix = raw.match(/^(\d{4})-(\d{2})/);
  if (prefix) {
    return `${prefix[1]}-${prefix[2]}`;
  }

  const parsed = new Date(raw);
  if (!raw || Number.isNaN(parsed.getTime())) {
    return '';
  }

  const month = String(parsed.getUTCMonth() + 1).padStart(2, '0');
  return `${parsed.getUTCFullYear()}-${month}`;
}

function parseEuroText(price: string | undefined) {
  if (!price) {
    return 0;
  }

  const normalized = price.replace(/[^\d,.-]/g, '').replace(',', '.');
  const numeric = Number(normalized);
  return Number.isFinite(numeric) ? numeric : 0;
}

function lineUnitPriceEur(line: SalesOrderLine, product: SalesProduct | undefined) {
  if (typeof line.priceEur === 'number' && Number.isFinite(line.priceEur)) {
    return line.priceEur;
  }

  if (typeof product?.priceEur === 'number' && Number.isFinite(product.priceEur)) {
    return product.priceEur;
  }

  return parseEuroText(product?.price);
}

export function summarizeSales(orders: SalesOrder[], products: SalesProduct[]): SalesSummary {
  const productBySku = new Map(products.map((product) => [product.sku, product] as const));
  const soldBySku = new Map<string, number>();
  const monthlyProfitByMonth = new Map<string, number>();
  let itemsSold = 0;
  let revenue = 0;
  let cost = 0;
  let soldWithoutCost = 0;

  for (const order of orders) {
    if (!orderCountsInSales(order)) {
      continue;
    }

    const monthKey = monthKeyFromCreatedAt(order.createdAt);
    let monthProfit = monthKey ? (monthlyProfitByMonth.get(monthKey) ?? 0) : 0;
    const lines = Array.isArray(order.items) ? order.items : [];

    if (lines.length === 0) {
      const total = Number(order.totalAmount);
      if (Number.isFinite(total) && total > 0) {
        revenue += total;
        itemsSold += 1;
        if (monthKey) {
          monthlyProfitByMonth.set(monthKey, monthProfit + total);
        }
      }
      continue;
    }

    for (const line of lines) {
      const quantity = Number(line.quantity);
      if (!Number.isFinite(quantity) || quantity <= 0) {
        continue;
      }

      const product = productBySku.get(line.sku);
      const unitPrice = lineUnitPriceEur(line, product);
      const unitCost = product?.costEur;
      itemsSold += quantity;
      revenue += unitPrice * quantity;
      soldBySku.set(line.sku, (soldBySku.get(line.sku) ?? 0) + quantity);

      if (typeof unitCost === 'number' && Number.isFinite(unitCost)) {
        cost += unitCost * quantity;
        monthProfit += (unitPrice - unitCost) * quantity;
      } else {
        soldWithoutCost += quantity;
        monthProfit += unitPrice * quantity;
      }
    }

    if (monthKey) {
      monthlyProfitByMonth.set(monthKey, monthProfit);
    }
  }

  const bestsellers = [...soldBySku.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([sku, quantity]) => ({
      sku,
      quantity,
      name: productBySku.get(sku)?.name ?? sku,
    }));

  const monthlyProfit = [...monthlyProfitByMonth.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([month, profit]) => ({ month, profit }));

  return {
    itemsSold,
    revenue,
    cost,
    profit: revenue - cost,
    soldWithoutCost,
    bestsellers,
    monthlyProfit,
  };
}
