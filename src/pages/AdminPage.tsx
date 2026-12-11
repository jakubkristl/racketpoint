import { useEffect, useMemo, useRef, useState } from 'react';
import {
  createProductApi,
  deleteProductApi,
  exportStoreSnapshot,
  importStoreSnapshot,
  loadStoreSnapshot,
  resetStoreSnapshot,
  saveStoreSnapshot,
  seedStarterCatalog,
  submitOrderRequest,
  syncCatalogProductsApi,
  type OrderRecord,
  type StoreSnapshot,
  boricaOrderAction,
  updateOrderStatus,
  updateProductApi,
  createBrand,
  createCategory,
  deleteBrand,
  deleteCategory,
} from '../data/store';
import { createProductArtwork, getProductSupplierSource } from '../data/catalog';
import type { Brand, Category, Product, CategorySlug, ProductType } from '../data/catalog';
import { signInAdmin, signOutAdmin } from '../data/adminAuth';
import type { ChangeEvent, FormEvent } from 'react';
import BrandLogo from '../components/BrandLogo';
import { getAuthHeaders, getSessionUser } from '../data/accountStore';
import { parsePositivePriceEuros, parsePriceInputToEuros } from '../data/priceInput';
import { summarizeSales } from '../data/salesStats';

type AdminPageProps = {
  snapshot: StoreSnapshot;
  onSnapshotChange: (snapshot: StoreSnapshot) => void;
  isAuthenticated: boolean;
  onAuthChange: (nextValue: boolean) => void;
};

type AdminStats = {
  users: number;
  products: number;
  orders: number;
  revenueEur: number;
  orderStatuses: Array<{ status: string; count: number }>;
  itemsSold?: number;
  costEur?: number;
  profitEur?: number;
  soldWithoutCost?: number;
  bestsellers?: Array<{ sku: string; quantity: number; name: string }>;
  monthlyProfit?: Array<{ month: string; profit: number }>;
};

function formatEditableEuros(value: number | undefined) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '';
  }

  return value.toFixed(2);
}

function AdminMoneyInput({
  valueEur,
  onCommit,
  placeholder,
  allowEmpty = false,
}: {
  valueEur: number | undefined;
  onCommit: (euros: number | undefined) => void;
  placeholder?: string;
  allowEmpty?: boolean;
}) {
  const [text, setText] = useState(() => formatEditableEuros(valueEur));
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) {
      setText(formatEditableEuros(valueEur));
    }
  }, [valueEur]);

  return (
    <input
      inputMode="decimal"
      placeholder={placeholder}
      value={text}
      onFocus={() => {
        focused.current = true;
      }}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        focused.current = false;
        const trimmed = text.trim();
        if (!trimmed) {
          if (allowEmpty) {
            onCommit(undefined);
            setText('');
            return;
          }

          setText(formatEditableEuros(valueEur));
          return;
        }

        const euros = parsePriceInputToEuros(trimmed);
        if (euros == null) {
          setText(formatEditableEuros(valueEur));
          return;
        }

        onCommit(euros);
        setText(euros.toFixed(2));
      }}
    />
  );
}

type StockMovementRecord = {
  id: string;
  sku: string;
  deltaQuantity: number;
  reason: string;
  orderId?: string;
  actor?: string;
  createdAt: string;
  productTitle?: string;
};

const quickAddProductTypes: ProductType[] = ['Racket', 'Shoe', 'Grip', 'Wear', 'Bag', 'Balls', 'Accessory', 'String'];
const productBadges = ['SALE', 'HOT', 'NEW', 'LIMITED', 'PRO'] as const;
const mainSportOptions = [
  { slug: 'squash', label: 'Squash' },
  { slug: 'tennis', label: 'Tennis' },
  { slug: 'table-tennis', label: 'Table Tennis' },
  { slug: 'badminton', label: 'Badminton' },
  { slug: 'padel', label: 'Padel' },
] as const;
const newCategoryTemplate: Category = {
  slug: 'rackets',
  name: 'Нова секция',
  description: 'Добави описание на секцията.',
  heroTitle: 'Заглавие на секцията',
  heroCopy: 'Текст за hero секцията.',
  accent: 'Нова секция',
  focus: ['Ракети', 'Обувки'],
};
const newBrandTemplate: Brand = {
  name: 'Нова марка',
  categorySlugs: ['squash'],
  note: 'Добави бележки за марката.',
};

function parsePriceValue(price?: string) {
  if (!price) {
    return 0;
  }

  const normalized = price.replace(/[^\d,.-]/g, '').replace(',', '.');
  const numeric = Number(normalized);
  return Number.isFinite(numeric) ? numeric : 0;
}

function formatEur(value: number) {
  return new Intl.NumberFormat('bg-BG', {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 2,
  }).format(value);
}

function getEffectiveUnitPrice(product: Product) {
  if (typeof product.salePriceEur === 'number' && product.salePriceEur > 0) {
    return product.salePriceEur;
  }

  if (typeof product.priceEur === 'number' && Number.isFinite(product.priceEur)) {
    return product.priceEur;
  }

  return parsePriceValue(product.price);
}

function getPaymentStatusLabel(order: OrderRecord) {
  if (order.payment?.status === 'approved') {
    return 'BORICA approved';
  }

  if (order.payment?.status === 'cash_on_delivery') {
    return 'Cash on delivery';
  }

  if (order.payment?.status === 'failed') {
    return 'Payment failed';
  }

  if (order.payment?.status === 'reversed') {
    return 'BORICA reversed';
  }

  if (order.payment?.status === 'pending' && order.paymentMethod === 'card') {
    return 'BORICA pending';
  }

  return order.paymentMethod === 'card' ? 'Card order' : 'Order request';
}

function toTitleCaseFromSlug(value: string) {
  return value
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function ensureCategoryShape(category: Partial<Category>): Category {
  const slug = String(category.slug ?? '').trim().toLowerCase();
  const safeSlug = slug || `category-${Date.now().toString(36)}`;
  const safeName = String(category.name ?? '').trim() || toTitleCaseFromSlug(safeSlug);

  return {
    slug: safeSlug,
    name: safeName,
    description: String(category.description ?? '').trim() || `Категория ${safeName}.`,
    heroTitle: String(category.heroTitle ?? '').trim() || safeName,
    heroCopy: String(category.heroCopy ?? '').trim() || `Колекция ${safeName} в Racketpoint.`,
    accent: String(category.accent ?? '').trim() || safeName,
    focus: Array.isArray(category.focus) && category.focus.length > 0
      ? category.focus.map((item) => String(item).trim()).filter(Boolean)
      : ['Продукти'],
  };
}

function mergeCategories(current: Category[], incoming: Category[] | undefined, products: Product[]) {
  const categoryMap = new Map<string, Category>();

  for (const category of current) {
    categoryMap.set(category.slug, ensureCategoryShape(category));
  }

  for (const category of incoming ?? []) {
    const normalized = ensureCategoryShape(category);
    categoryMap.set(normalized.slug, normalized);
  }

  for (const product of products) {
    const slug = String(product.categorySlug ?? '').trim().toLowerCase();
    if (!slug || categoryMap.has(slug)) {
      continue;
    }

    categoryMap.set(slug, ensureCategoryShape({ slug }));
  }

  return [...categoryMap.values()];
}

function mergeBrands(current: Brand[], incoming: Brand[] | undefined, products: Product[]) {
  const brandMap = new Map<string, Brand>();

  for (const brand of current) {
    const key = brand.name.toLowerCase();
    brandMap.set(key, {
      name: brand.name,
      categorySlugs: [...new Set(brand.categorySlugs.map((slug) => String(slug).trim()).filter(Boolean))],
      note: brand.note,
    });
  }

  for (const brand of incoming ?? []) {
    const name = String(brand.name ?? '').trim();
    if (!name) {
      continue;
    }

    const key = name.toLowerCase();
    const existing = brandMap.get(key);
    const nextCategorySlugs = [...new Set((brand.categorySlugs ?? []).map((slug) => String(slug).trim()).filter(Boolean))];

    if (!existing) {
      brandMap.set(key, {
        name,
        categorySlugs: nextCategorySlugs,
        note: String(brand.note ?? '').trim() || 'Добавена чрез JSON catalog import.',
      });
      continue;
    }

    const mergedSlugs = [...new Set([...existing.categorySlugs, ...nextCategorySlugs])];
    brandMap.set(key, {
      ...existing,
      categorySlugs: mergedSlugs,
      note: existing.note || String(brand.note ?? '').trim() || 'Добавена чрез JSON catalog import.',
    });
  }

  for (const product of products) {
    const name = String(product.brand ?? '').trim();
    const categorySlug = String(product.categorySlug ?? '').trim();
    if (!name || !categorySlug) {
      continue;
    }

    const key = name.toLowerCase();
    const existing = brandMap.get(key);
    if (!existing) {
      brandMap.set(key, {
        name,
        categorySlugs: [categorySlug],
        note: 'Auto-created from uploaded catalog.',
      });
      continue;
    }

    if (!existing.categorySlugs.includes(categorySlug)) {
      existing.categorySlugs.push(categorySlug);
    }
  }

  return [...brandMap.values()];
}

function AdminPage({ snapshot, onSnapshotChange, isAuthenticated, onAuthChange }: AdminPageProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [adminTab, setAdminTab] = useState<'dashboard' | 'products' | 'orders' | 'catalog'>('products');
  const [productQuery, setProductQuery] = useState('');
  const [selectedProductSku, setSelectedProductSku] = useState(snapshot.products[0]?.sku ?? '');
  const [selectedCategorySlug, setSelectedCategorySlug] = useState(snapshot.categories[0]?.slug ?? '');
  const [selectedBrandName, setSelectedBrandName] = useState(snapshot.brands[0]?.name ?? '');
  const [selectedOrderReference, setSelectedOrderReference] = useState(snapshot.orders[0]?.reference ?? '');
  const [newCategory, setNewCategory] = useState<Category>(newCategoryTemplate);
  const [newBrand, setNewBrand] = useState<Brand>(newBrandTemplate);
  const [importText, setImportText] = useState('');
  const [message, setMessage] = useState('');
  const [boricaBusy, setBoricaBusy] = useState<'status' | 'reversal' | null>(null);
  const [quickName, setQuickName] = useState('');
  const [quickBrand, setQuickBrand] = useState('Karakal');
  const [quickPriceEur, setQuickPriceEur] = useState('79.00');
  const [quickSaleEur, setQuickSaleEur] = useState('');
  const [quickSportSlug, setQuickSportSlug] = useState<CategorySlug>('squash');
  const [quickProductType, setQuickProductType] = useState<ProductType>('Racket');
  const [quickBadges, setQuickBadges] = useState<string[]>(['NEW']);
  const [adminStats, setAdminStats] = useState<AdminStats | null>(null);
  const [stockMovements, setStockMovements] = useState<StockMovementRecord[]>([]);
  const [isCatalogSyncing, setIsCatalogSyncing] = useState(false);
  const [soldOnsiteOpen, setSoldOnsiteOpen] = useState(false);
  const [soldOnsiteQty, setSoldOnsiteQty] = useState('1');
  const [soldOnsitePrice, setSoldOnsitePrice] = useState('');
  const [soldOnsiteNote, setSoldOnsiteNote] = useState('onsite');
  const [isSoldOnsiteSubmitting, setIsSoldOnsiteSubmitting] = useState(false);

  const selectedProduct = snapshot.products.find((product) => product.sku === selectedProductSku) ?? snapshot.products[0];
  const selectedCategory = snapshot.categories.find((category) => category.slug === selectedCategorySlug) ?? snapshot.categories[0];
  const selectedBrand = snapshot.brands.find((brand) => brand.name === selectedBrandName) ?? snapshot.brands[0];
  const selectedOrder = snapshot.orders.find((order) => order.reference === selectedOrderReference) ?? snapshot.orders[0];

  const visibleOrders = useMemo(() => snapshot.orders.slice(0, 40), [snapshot.orders]);
  const filteredProducts = useMemo(() => {
    const query = productQuery.trim().toLowerCase();
    const matches = query
      ? snapshot.products.filter((product) => {
          const haystack = `${product.name} ${product.sku} ${product.brand} ${product.categorySlug} ${product.type}`.toLowerCase();
          return haystack.includes(query);
        })
      : snapshot.products;

    return matches.slice(0, 50);
  }, [productQuery, snapshot.products]);
  const salesStats = useMemo(
    () => summarizeSales(snapshot.orders, snapshot.products),
    [snapshot.orders, snapshot.products],
  );
  const dashboardSales = adminStats && typeof adminStats.itemsSold === 'number'
    ? {
        itemsSold: adminStats.itemsSold,
        revenue: adminStats.revenueEur,
        cost: adminStats.costEur ?? 0,
        profit: adminStats.profitEur ?? (adminStats.revenueEur - (adminStats.costEur ?? 0)),
        soldWithoutCost: adminStats.soldWithoutCost ?? 0,
        bestsellers: adminStats.bestsellers ?? [],
        monthlyProfit: adminStats.monthlyProfit ?? [],
      }
    : salesStats;
  const paymentStats = useMemo(() => {
    const countable = snapshot.orders.filter(
      (order) => order.status !== 'Cancelled' && order.status !== 'Refunded',
    );
    const approvedCardOrders = countable.filter((order) => order.payment?.provider === 'borica' && order.payment?.status === 'approved');
    const cashOnDeliveryOrders = countable.filter((order) => order.payment?.status === 'cash_on_delivery');
    const approvedVolume = approvedCardOrders.reduce((sum, order) => sum + (order.payment?.amountEur ?? 0), 0);

    return {
      approvedCardOrders: approvedCardOrders.length,
      cashOnDeliveryOrders: cashOnDeliveryOrders.length,
      approvedVolume,
    };
  }, [snapshot.orders]);

  function refreshAdminStats() {
    return fetch('/api/admin/stats', { headers: getAuthHeaders() })
      .then((response) => {
        if (!response.ok) {
          throw new Error('Stats request failed.');
        }
        return response.json();
      })
      .then((payload) => setAdminStats(payload as AdminStats))
      .catch(() => setAdminStats(null));
  }

  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }

    let cancelled = false;

    refreshAdminStats();

    fetch('/api/admin/stock-movements', { headers: getAuthHeaders() })
      .then((response) => response.json())
      .then((payload) => {
        if (!cancelled) {
          setStockMovements(Array.isArray(payload) ? payload as StockMovementRecord[] : []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setStockMovements([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isAuthenticated]);

  function persistAndSelect(nextSnapshot: StoreSnapshot, statusMessage: string) {
    onSnapshotChange(nextSnapshot);
    saveStoreSnapshot(nextSnapshot);
    setMessage(statusMessage);
  }

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsLoggingIn(true);
    setMessage('');

    try {
      await signInAdmin(email, password);
      onAuthChange(true);
      setPassword('');
      setMessage('Влязохте в админ панела.');
      window.dispatchEvent(new CustomEvent('racketpoint:auth-changed'));
    } catch (error) {
      onAuthChange(false);
      setMessage(error instanceof Error ? error.message : 'Невалиден имейл или парола.');
    } finally {
      setIsLoggingIn(false);
    }
  }

  function handleLogout() {
    signOutAdmin();
    onAuthChange(false);
    setMessage('Излязохте от админ панела.');
    window.dispatchEvent(new CustomEvent('racketpoint:auth-changed'));
  }

  function updateProductField(field: keyof Product, value: string) {
    if (!selectedProduct) {
      return;
    }

    const updatedProducts = snapshot.products.map((product) =>
      product.sku === selectedProduct.sku
        ? {
            ...product,
            [field]: field === 'badges'
              ? value.split(',').map((item) => item.trim()).filter(Boolean)
              : field === 'priceEur' || field === 'costEur' || field === 'weightGrams' || field === 'salePriceEur' || field === 'originalPriceEur'
                ? (Number.isFinite(Number.parseFloat(value)) ? Number.parseFloat(value) : undefined)
                : field === 'stock'
                  ? (Number.isFinite(Number.parseInt(value, 10)) ? Number.parseInt(value, 10) : undefined)
                  : value || undefined,
          }
        : product,
    );

    persistAndSelect({ ...snapshot, products: updatedProducts }, 'Продуктът е записан.');
  }

  function patchSelectedProduct(patch: Partial<Product>, statusMessage = 'Продуктът е записан.') {
    if (!selectedProduct) {
      return;
    }

    const updatedProducts = snapshot.products.map((product) =>
      product.sku === selectedProduct.sku ? { ...product, ...patch } : product,
    );

    persistAndSelect({ ...snapshot, products: updatedProducts }, statusMessage);
  }

  function toggleSelectedBadge(badge: string) {
    if (!selectedProduct) {
      return;
    }

    const hasBadge = selectedProduct.badges.includes(badge);
    const nextBadges = hasBadge
      ? selectedProduct.badges.filter((item) => item !== badge)
      : [...selectedProduct.badges, badge];

    if (badge === 'SALE' && hasBadge) {
      patchSelectedProduct({
        badges: nextBadges,
        salePriceEur: undefined,
        originalPriceEur: undefined,
      });
      return;
    }

    patchSelectedProduct({ badges: nextBadges });
  }

  function applySelectedSalePrice(sale: number | undefined) {
    if (!selectedProduct) {
      return;
    }

    const regular = typeof selectedProduct.priceEur === 'number'
      ? selectedProduct.priceEur
      : parsePriceValue(selectedProduct.price);
    const onSale = typeof sale === 'number' && sale > 0 && sale < regular;
    const nextBadges = selectedProduct.badges.filter((item) => item !== 'SALE');

    patchSelectedProduct({
      salePriceEur: onSale ? sale : undefined,
      originalPriceEur: onSale ? regular : undefined,
      badges: onSale ? [...nextBadges, 'SALE'] : nextBadges,
    });
  }

  function updateCategoryField(field: keyof Category, value: string) {
    if (!selectedCategory) {
      return;
    }

    const updatedCategories = snapshot.categories.map((category) =>
      category.slug === selectedCategory.slug
        ? {
            ...category,
            [field]: field === 'focus' ? value.split(',').map((item) => item.trim()).filter(Boolean) : value,
          }
        : category,
    );

    persistAndSelect({ ...snapshot, categories: updatedCategories }, 'Секцията е записана.');
  }

  function updateBrandField(field: keyof Brand, value: string) {
    if (!selectedBrand) {
      return;
    }

    const updatedBrands = snapshot.brands.map((brand) =>
      brand.name === selectedBrand.name
        ? {
            ...brand,
            [field]: field === 'categorySlugs' ? value.split(',').map((item) => item.trim()).filter(Boolean) as CategorySlug[] : value,
          }
        : brand,
    );

    persistAndSelect({ ...snapshot, brands: updatedBrands }, 'Марката е записана.');
  }

  function toggleQuickBadge(badge: string) {
    setQuickBadges((prevBadges) => prevBadges.includes(badge)
      ? prevBadges.filter((item) => item !== badge)
      : [...prevBadges, badge]);
  }

  async function handleQuickCreateProduct() {
    if (!quickName.trim()) {
      setMessage('Въведи име на продукта за бързо добавяне.');
      return;
    }

    const normalizedSku = `${quickSportSlug.slice(0, 2).toUpperCase()}-${quickProductType.slice(0, 2).toUpperCase()}-${Date.now().toString(36).slice(-4).toUpperCase()}`;
    const numericPrice = parsePriceInputToEuros(quickPriceEur);
    const safePrice = numericPrice ?? 0;
    const numericSale = parsePriceInputToEuros(quickSaleEur);
    const onSale = numericSale != null && numericSale > 0 && numericSale < safePrice;
    const nextBadges = (quickBadges.length > 0 ? [...quickBadges] : ['NEW'])
      .filter((badge) => badge !== 'SALE');

    const draft: Product = {
      sku: normalizedSku,
      name: quickName.trim(),
      categorySlug: quickSportSlug,
      type: quickProductType,
      brand: quickBrand.trim() || 'Karakal',
      price: `€${safePrice.toFixed(2)}`,
      priceEur: safePrice,
      salePriceEur: onSale ? numericSale ?? undefined : undefined,
      originalPriceEur: onSale ? safePrice : undefined,
      details: `${quickProductType} for ${quickSportSlug} category.`,
      badges: onSale ? [...nextBadges, 'SALE'] : nextBadges,
      imageUrl: createProductArtwork(quickBrand.trim() || 'Racketpoint', quickName.trim(), '#36cfc9'),
    };

    try {
      const nextSnapshot = await createProductApi(draft);
      onSnapshotChange(nextSnapshot);
      setMessage(`Добавен е продукт: ${quickName.trim()}.`);
      setQuickName('');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Бързото добавяне не успя.');
    }
  }

  function handleCreateCategory() {
    const nextSnapshot = createCategory({
      ...newCategory,
      slug: `${newCategory.slug}-${Date.now().toString(36).slice(-4).toLowerCase()}`,
    });
    persistAndSelect(nextSnapshot, 'Секцията е създадена.');
  }

  function handleCreateBrand() {
    const nextSnapshot = createBrand({
      ...newBrand,
      name: `${newBrand.name} ${Date.now().toString(36).slice(-3).toUpperCase()}`,
    });
    persistAndSelect(nextSnapshot, 'Марката е създадена.');
  }

  async function handleDeleteProduct() {
    if (!selectedProduct) {
      return;
    }

    try {
      const nextSnapshot = await deleteProductApi(selectedProduct.sku);
      onSnapshotChange(nextSnapshot);
      setMessage('Продуктът е изтрит.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Изтриването не успя.');
    }
  }

  function handleDeleteCategory() {
    if (!selectedCategory) {
      return;
    }

    const nextSnapshot = deleteCategory(selectedCategory.slug);
    persistAndSelect(nextSnapshot, 'Секцията е изтрита.');
  }

  function handleDeleteBrand() {
    if (!selectedBrand) {
      return;
    }

    const nextSnapshot = deleteBrand(selectedBrand.name);
    persistAndSelect(nextSnapshot, 'Марката е изтрита.');
  }

  async function handleBoricaAction(action: 'status' | 'reversal') {
    if (!selectedOrder) {
      return;
    }

    setBoricaBusy(action);
    try {
      const result = await boricaOrderAction(selectedOrder.reference, action);
      const nextSnapshot = await loadStoreSnapshot();
      onSnapshotChange(nextSnapshot);
      const rc = result.rc ? ` RC ${result.rc}` : '';
      setMessage(action === 'reversal'
        ? `Сторното е изпратено.${rc}`
        : `Статусът е проверен при BORICA.${rc}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'BORICA заявката не успя.');
    } finally {
      setBoricaBusy(null);
    }
  }

  async function handleUpdateSelectedOrderStatus(nextStatus: OrderRecord['status']) {
    if (!selectedOrder) {
      return;
    }

    try {
      const nextSnapshot = await updateOrderStatus(selectedOrder.reference, nextStatus);
      onSnapshotChange(nextSnapshot);
      setMessage(`Статусът е обновен: ${nextStatus}.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Обновяването на статуса не успя.');
    }
  }

  async function handleToggleProductHidden() {
    if (!selectedProduct) {
      return;
    }

    const nextHidden = selectedProduct.hidden !== true;
    const nextProduct = { ...selectedProduct, hidden: nextHidden };

    try {
      await updateProductApi(selectedProduct.sku, nextProduct);
      onSnapshotChange({
        ...snapshot,
        products: snapshot.products.map((product) => (
          product.sku === selectedProduct.sku ? nextProduct : product
        )),
      });
      setMessage(nextHidden ? 'Продуктът е скрит от магазина.' : 'Продуктът отново е видим в магазина.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Промяната на видимостта не успя. Приложи миграцията за hidden, ако колоната още я няма.');
    }
  }

  async function handleSaveSelectedProduct() {
    if (!selectedProduct) {
      return;
    }

    try {
      const nextSnapshot = await updateProductApi(selectedProduct.sku, selectedProduct);
      onSnapshotChange(nextSnapshot);
      setMessage('Продуктът е обновен.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Записът не успя.');
    }
  }

  function openSoldOnsiteDialog() {
    if (!selectedProduct) {
      return;
    }

    setSoldOnsiteQty('1');
    setSoldOnsitePrice(getEffectiveUnitPrice(selectedProduct).toFixed(2));
    setSoldOnsiteNote('onsite');
    setSoldOnsiteOpen(true);
    setMessage('');
  }

  function closeSoldOnsiteDialog() {
    if (isSoldOnsiteSubmitting) {
      return;
    }

    setSoldOnsiteOpen(false);
  }

  async function handleConfirmSoldOnsite() {
    if (!selectedProduct) {
      return;
    }

    const quantity = Number.parseInt(soldOnsiteQty, 10);
    if (!Number.isFinite(quantity) || quantity < 1) {
      setMessage('Количеството трябва да е поне 1.');
      return;
    }

    const availableStock = typeof selectedProduct.stock === 'number' ? selectedProduct.stock : 0;
    if (availableStock < quantity) {
      setMessage(`Няма достатъчна наличност (налични: ${availableStock}).`);
      return;
    }

    const sessionUser = getSessionUser();
    const adminEmail = sessionUser?.email?.trim() || email.trim();
    if (!adminEmail) {
      setMessage('Липсва админ имейл за поръчката.');
      return;
    }

    const unitPrice = parsePositivePriceEuros(soldOnsitePrice);
    if (unitPrice == null) {
      setMessage('Цената трябва да е по-голяма от 0.');
      return;
    }

    const note = soldOnsiteNote.trim() || 'onsite';

    setIsSoldOnsiteSubmitting(true);
    setMessage('');

    try {
      const { reference } = await submitOrderRequest({
        fullName: sessionUser?.name?.trim() || 'Onsite sale',
        email: adminEmail,
        items: [{
          sku: selectedProduct.sku,
          quantity,
          priceEur: unitPrice,
        }],
        paymentMethod: 'cash_on_delivery',
        notes: note,
        billingAddress: {
          city: 'Sofia',
          address: 'Onsite / Double Yellow',
          phone: '-',
        },
      });

      await updateOrderStatus(reference, 'Delivered');

      const nextSnapshot = await loadStoreSnapshot();
      onSnapshotChange(nextSnapshot);
      setSelectedOrderReference(reference);

      const movementsResponse = await fetch('/api/admin/stock-movements', { headers: getAuthHeaders() });
      if (movementsResponse.ok) {
        const payload = await movementsResponse.json();
        setStockMovements(Array.isArray(payload) ? payload as StockMovementRecord[] : []);
      }

      setSoldOnsiteOpen(false);
      await refreshAdminStats();
      setMessage(`Sold onsite: ${selectedProduct.name} × ${quantity} → ${reference} (Delivered). Stock −${quantity}.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Sold onsite не успя.');
    } finally {
      setIsSoldOnsiteSubmitting(false);
    }
  }

  function handleImport() {
    try {
      const parsed = JSON.parse(importText) as StoreSnapshot;

      if (!parsed.categories || !parsed.brands || !parsed.products) {
        throw new Error('Invalid export payload.');
      }

      const nextSnapshot: StoreSnapshot = {
        categories: parsed.categories,
        brands: parsed.brands,
        products: parsed.products,
        orders: parsed.orders ?? snapshot.orders,
      };

      importStoreSnapshot(nextSnapshot);
      onSnapshotChange(nextSnapshot);
      setMessage('Съдържанието е импортирано успешно.');
    } catch {
      setMessage('Импортът не успя. Постави JSON експорт от тази CMS.');
    }
  }

  async function handleCatalogFileUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.currentTarget.value = '';

    if (!file) {
      return;
    }

    setIsCatalogSyncing(true);

    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<StoreSnapshot>;
      if (!Array.isArray(parsed.products) || parsed.products.length === 0) {
        throw new Error('Каталог файлът трябва да съдържа масив products.');
      }

      const syncResult = await syncCatalogProductsApi({ products: parsed.products });
      const mergedCategories = mergeCategories(snapshot.categories, parsed.categories, parsed.products);
      const mergedBrands = mergeBrands(snapshot.brands, parsed.brands, parsed.products);
      const refreshed = await loadStoreSnapshot();

      const nextSnapshot: StoreSnapshot = {
        categories: mergedCategories,
        brands: mergedBrands,
        products: refreshed.products,
        orders: refreshed.orders,
      };

      saveStoreSnapshot({
        categories: mergedCategories,
        brands: mergedBrands,
        products: refreshed.products,
      });

      onSnapshotChange(nextSnapshot);
      setMessage(`Каталогът е синхронизиран. Нови: ${syncResult.inserted}, обновени: ${syncResult.updated}, общо: ${syncResult.totalProducts}.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Каталог синхронизацията не успя.');
    } finally {
      setIsCatalogSyncing(false);
    }
  }

  async function handleSeedStarterCatalog() {
    try {
      const nextSnapshot = await seedStarterCatalog();
      onSnapshotChange(nextSnapshot);
      setMessage(`Starter catalog seeded. Products in view: ${nextSnapshot.products.length}.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Catalog seeding failed.');
    }
  }

  function handleReset() {
    if (!window.confirm('Това връща каталога към началните данни. Продължавате ли?')) {
      return;
    }

    resetStoreSnapshot();
    const nextSnapshot = {
      ...snapshot,
      ...JSON.parse(exportStoreSnapshot()),
    } as StoreSnapshot;
    onSnapshotChange(nextSnapshot);
    setMessage('Каталогът е върнат към началните данни.');
  }

  if (!isAuthenticated) {
    return (
      <div className="page-shell admin-shell">
        <section className="admin-login-card">
          <BrandLogo compact subtitle="Админ" />
          <h1>Вход за персонала</h1>
          <p className="intro">Въведи служебния имейл и парола. Магазинът остава недостъпен без тях.</p>
          <form className="admin-login" onSubmit={handleLogin}>
            <label>
              Имейл
              <input
                type="email"
                autoComplete="username"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
            </label>
            <label>
              Парола
              <input
                type="password"
                autoComplete="current-password"
                minLength={8}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </label>
            <button className="button button-primary" type="submit" disabled={isLoggingIn}>
              {isLoggingIn ? 'Влизане...' : 'Вход'}
            </button>
          </form>
          {message ? <p className="form-status">{message}</p> : null}
          <a className="admin-login-back" href="/">Обратно към магазина</a>
        </section>
      </div>
    );
  }

  return (
    <div className="page-shell admin-shell" data-tab={adminTab}>
      <header className="hero admin-hero">
        <div className="topbar">
          <div>
            <BrandLogo compact subtitle="Админ" />
            <h1>Управление на магазина</h1>
          </div>
          <a className="nav-cta" href="/">
            Към магазина
          </a>
        </div>

        <nav className="admin-tabs" aria-label="Админ раздели">
          <button className={adminTab === 'products' ? 'admin-tab active' : 'admin-tab'} type="button" onClick={() => setAdminTab('products')}>Продукти</button>
          <button className={adminTab === 'orders' ? 'admin-tab active' : 'admin-tab'} type="button" onClick={() => setAdminTab('orders')}>Поръчки</button>
          <button className={adminTab === 'catalog' ? 'admin-tab active' : 'admin-tab'} type="button" onClick={() => setAdminTab('catalog')}>Каталог</button>
          <button className={adminTab === 'dashboard' ? 'admin-tab active' : 'admin-tab'} type="button" onClick={() => setAdminTab('dashboard')}>Табло</button>
        </nav>

        <div className="admin-actions">
          <button className="button button-secondary" type="button" onClick={handleLogout}>
            Изход
          </button>
        </div>

        {message ? <p className="form-status">{message}</p> : null}
      </header>

      <main className="admin-layout">
        <aside className="admin-sidebar">
          <section className="admin-list-card admin-pane-products">
            <p className="eyebrow">Продукти ({snapshot.products.length})</p>
            <input
              className="admin-search"
              type="search"
              value={productQuery}
              onChange={(event) => setProductQuery(event.target.value)}
              placeholder="Търси по име, SKU или марка"
            />
            {filteredProducts.map((product) => (
              <button
                key={product.sku}
                className={product.sku === selectedProductSku ? 'admin-list-item active' : 'admin-list-item'}
                type="button"
                onClick={() => setSelectedProductSku(product.sku)}
              >
                <strong>
                  {product.name}
                  {product.hidden ? <span className="admin-hidden-badge">Hidden</span> : null}
                </strong>
                <span>
                  {product.brand}
                  {typeof product.salePriceEur === 'number' && typeof product.originalPriceEur === 'number' && product.salePriceEur < product.originalPriceEur
                    ? ` · ${formatEur(product.originalPriceEur)} → ${formatEur(product.salePriceEur)}`
                    : ` · ${formatEur(product.priceEur ?? parsePriceValue(product.price))}`}
                  {product.badges.includes('HOT') || product.badges.includes('Хит') ? ' · HOT' : ''}
                  {product.badges.includes('SALE') ? ' · SALE' : ''}
                  {` · ${getProductSupplierSource(product)}`}
                </span>
              </button>
            ))}
            {filteredProducts.length === 0 ? <p className="admin-empty">Няма продукти по това търсене.</p> : null}
            {productQuery.trim() === '' && snapshot.products.length > filteredProducts.length ? (
              <p className="admin-empty">Показани са първите {filteredProducts.length}. Използвай търсенето за останалите.</p>
            ) : null}
          </section>

          <section className="admin-list-card admin-pane-catalog">
            <p className="eyebrow">Категории</p>
            {snapshot.categories.map((category) => (
              <button
                key={category.slug}
                className={category.slug === selectedCategorySlug ? 'admin-list-item active' : 'admin-list-item'}
                type="button"
                onClick={() => setSelectedCategorySlug(category.slug)}
              >
                <strong>{category.name}</strong>
                <span>{category.slug}</span>
              </button>
            ))}
            <div className="admin-create-stack">
              <input value={newCategory.slug} onChange={(event) => setNewCategory({ ...newCategory, slug: event.target.value as CategorySlug })} placeholder="slug на категория" />
              <input value={newCategory.name} onChange={(event) => setNewCategory({ ...newCategory, name: event.target.value })} placeholder="Име на категория" />
              <button className="button button-primary" type="button" onClick={handleCreateCategory}>
                Добави категория
              </button>
            </div>
          </section>

          <section className="admin-list-card admin-pane-catalog">
            <p className="eyebrow">Марки</p>
            {snapshot.brands.map((brand) => (
              <button
                key={brand.name}
                className={brand.name === selectedBrandName ? 'admin-list-item active' : 'admin-list-item'}
                type="button"
                onClick={() => setSelectedBrandName(brand.name)}
              >
                <strong>{brand.name}</strong>
                <span>{brand.categorySlugs.join(', ')}</span>
              </button>
            ))}
            <div className="admin-create-stack">
              <input value={newBrand.name} onChange={(event) => setNewBrand({ ...newBrand, name: event.target.value })} placeholder="Име на марка" />
              <button className="button button-primary" type="button" onClick={handleCreateBrand}>
                Добави марка
              </button>
            </div>
          </section>

          <section className="admin-list-card admin-pane-orders">
            <p className="eyebrow">Поръчки</p>
            {visibleOrders.length > 0 ? (
              visibleOrders.map((order) => (
                <button
                  key={order.reference}
                  className={order.reference === selectedOrderReference ? 'admin-list-item active' : 'admin-list-item'}
                  type="button"
                  onClick={() => setSelectedOrderReference(order.reference)}
                >
                  <strong>{order.reference}</strong>
                  <span>{order.fullName} · {order.status} · {getPaymentStatusLabel(order)}</span>
                </button>
              ))
            ) : (
              <p className="admin-empty">Все още няма заявки.</p>
            )}
          </section>
        </aside>

        <section className="admin-editor">
          <article className="admin-panel admin-pane-products">
            <p className="eyebrow">Цена, акция и акцент</p>
            {selectedProduct ? (
              <div className="admin-form-grid">
                <label className="full-width">
                  Име
                  <input value={selectedProduct.name} onChange={(event) => updateProductField('name', event.target.value)} />
                </label>
                <label>
                  Марка
                  <input value={selectedProduct.brand} onChange={(event) => updateProductField('brand', event.target.value)} />
                </label>
                <label className="admin-checkbox-option">
                  <input
                    type="checkbox"
                    checked={selectedProduct.hidden === true}
                    onChange={handleToggleProductHidden}
                  />
                  <span>Скрит от магазина</span>
                  {selectedProduct.hidden ? <span className="admin-hidden-badge">Hidden</span> : null}
                </label>
                <label>
                  Цена EUR
                  <AdminMoneyInput
                    valueEur={selectedProduct.priceEur}
                    onCommit={(euros) => {
                      if (euros == null) {
                        return;
                      }

                      patchSelectedProduct({
                        priceEur: euros,
                        price: `€${euros.toFixed(2)}`,
                        originalPriceEur: typeof selectedProduct.salePriceEur === 'number' ? euros : selectedProduct.originalPriceEur,
                      });
                    }}
                  />
                </label>
                <label>
                  Промо цена EUR
                  <AdminMoneyInput
                    valueEur={selectedProduct.salePriceEur}
                    allowEmpty
                    placeholder="Празно = без акция"
                    onCommit={applySelectedSalePrice}
                  />
                </label>

                <div className="full-width admin-checkbox-group">
                  <strong>Main sport (tick one)</strong>
                  <div className="admin-checkbox-list">
                    {mainSportOptions.map((option) => (
                      <label key={option.slug} className="admin-checkbox-option">
                        <input
                          type="checkbox"
                          checked={selectedProduct.categorySlug === option.slug}
                          onChange={() => updateProductField('categorySlug', option.slug)}
                        />
                        <span>{option.label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="full-width admin-checkbox-group">
                  <strong>Product class (tick one)</strong>
                  <div className="admin-checkbox-list">
                    {quickAddProductTypes.map((type) => (
                      <label key={type} className="admin-checkbox-option">
                        <input
                          type="checkbox"
                          checked={selectedProduct.type === type}
                          onChange={() => updateProductField('type', type)}
                        />
                        <span>{type}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="full-width admin-checkbox-group">
                  <strong>Badges</strong>
                  <div className="admin-checkbox-list">
                    {productBadges.map((badge) => (
                      <label key={badge} className="admin-checkbox-option">
                        <input
                          type="checkbox"
                          checked={selectedProduct.badges.includes(badge)}
                          onChange={() => toggleSelectedBadge(badge)}
                        />
                        <span>{badge}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <p className="full-width admin-section-label">Корекция след импорт</p>
                <label className="full-width">
                  Доставчик / откъде да купя
                  <input
                    value={getProductSupplierSource(selectedProduct)}
                    onChange={(event) => updateProductField('supplierSource', event.target.value)}
                    placeholder="Напр. Tecnifibre - https://www.tecnifibre.com/"
                  />
                </label>
                <label>
                  Себестойност EUR
                  <AdminMoneyInput
                    valueEur={selectedProduct.costEur}
                    allowEmpty
                    onCommit={(euros) => patchSelectedProduct({ costEur: euros })}
                  />
                </label>
                <label>
                  Наличност (бр.)
                  <input value={selectedProduct.stock?.toString() ?? ''} onChange={(event) => updateProductField('stock', event.target.value)} />
                </label>
                <div className="full-width admin-onsite-sale-row">
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={openSoldOnsiteDialog}
                    disabled={!selectedProduct || (typeof selectedProduct.stock === 'number' && selectedProduct.stock < 1)}
                  >
                    Sold onsite
                  </button>
                  <span className="admin-onsite-sale-hint">
                    Създава COD поръчка → stock −1 и P&amp;L. Не редактира само наличността.
                  </span>
                </div>
                <label>
                  Цвят
                  <input value={selectedProduct.color ?? ''} onChange={(event) => updateProductField('color', event.target.value)} placeholder="black / blue / red" />
                </label>
                <label>
                  Head shape
                  <select value={selectedProduct.headShape ?? ''} onChange={(event) => updateProductField('headShape', event.target.value)}>
                    <option value="">--</option>
                    <option value="Teardrop">Teardrop</option>
                    <option value="Round">Round</option>
                    <option value="Hybrid">Hybrid</option>
                  </select>
                </label>
                <label>
                  Balance
                  <select value={selectedProduct.balance ?? ''} onChange={(event) => updateProductField('balance', event.target.value)}>
                    <option value="">--</option>
                    <option value="Head-heavy">Head-heavy</option>
                    <option value="Balanced">Balanced</option>
                    <option value="Head-light">Head-light</option>
                  </select>
                </label>
                <label>
                  Weight (g)
                  <input value={selectedProduct.weightGrams?.toString() ?? ''} onChange={(event) => updateProductField('weightGrams', event.target.value)} />
                </label>
                <label className="full-width">
                  Детайли
                  <textarea rows={3} value={selectedProduct.details} onChange={(event) => updateProductField('details', event.target.value)} />
                </label>
                <label className="full-width">
                  Image URL
                  <input value={selectedProduct.imageUrl} onChange={(event) => updateProductField('imageUrl', event.target.value)} />
                </label>

                <div className="full-width admin-inline-actions">
                  <button className="button button-primary" type="button" onClick={handleSaveSelectedProduct}>Запази</button>
                  <button className="button button-secondary" type="button" onClick={handleDeleteProduct}>Изтрий</button>
                </div>
              </div>
            ) : (
              <p className="admin-empty">Избери продукт.</p>
            )}
          </article>

          <article className="admin-panel admin-pane-catalog">
            <p className="eyebrow">Редакция на категория</p>
            {selectedCategory ? (
              <div className="admin-form-grid">
                <label>
                  Име
                  <input value={selectedCategory.name} onChange={(event) => updateCategoryField('name', event.target.value)} />
                </label>
                <label>
                  Slug
                  <input value={selectedCategory.slug} onChange={(event) => updateCategoryField('slug', event.target.value)} />
                </label>
                <label className="full-width">
                  Описание
                  <textarea rows={3} value={selectedCategory.description} onChange={(event) => updateCategoryField('description', event.target.value)} />
                </label>
                <label className="full-width">
                  Заглавие
                  <input value={selectedCategory.heroTitle} onChange={(event) => updateCategoryField('heroTitle', event.target.value)} />
                </label>
                <label className="full-width">
                  Текст на hero секцията
                  <textarea rows={4} value={selectedCategory.heroCopy} onChange={(event) => updateCategoryField('heroCopy', event.target.value)} />
                </label>
                <label>
                  Акцент
                  <input value={selectedCategory.accent} onChange={(event) => updateCategoryField('accent', event.target.value)} />
                </label>
                <label className="full-width">
                  Фокус елементи, разделени със запетая
                  <input value={selectedCategory.focus.join(', ')} onChange={(event) => updateCategoryField('focus', event.target.value)} />
                </label>
                <div className="full-width admin-inline-actions">
                  <button className="button button-primary" type="button" onClick={() => persistAndSelect(snapshot, 'Категорията е обновена.')}>Запази</button>
                  <button className="button button-secondary" type="button" onClick={handleDeleteCategory}>Изтрий</button>
                </div>
              </div>
            ) : (
              <p className="admin-empty">Избери категория.</p>
            )}
          </article>

          <article className="admin-panel admin-pane-catalog">
            <p className="eyebrow">Редакция на марка</p>
            {selectedBrand ? (
              <div className="admin-form-grid">
                <label>
                  Име
                  <input value={selectedBrand.name} onChange={(event) => updateBrandField('name', event.target.value)} />
                </label>
                <label className="full-width">
                  Бележки
                  <textarea rows={3} value={selectedBrand.note} onChange={(event) => updateBrandField('note', event.target.value)} />
                </label>
                <label className="full-width">
                  Slugs на категории, разделени със запетая
                  <input
                    value={selectedBrand.categorySlugs.join(', ')}
                    onChange={(event) => updateBrandField('categorySlugs', event.target.value)}
                  />
                </label>
                <div className="full-width admin-inline-actions">
                  <button className="button button-primary" type="button" onClick={() => persistAndSelect(snapshot, 'Марката е обновена.')}>Запази</button>
                  <button className="button button-secondary" type="button" onClick={handleDeleteBrand}>Изтрий</button>
                </div>
              </div>
            ) : (
              <p className="admin-empty">Избери марка.</p>
            )}
          </article>

          <article className="admin-panel admin-pane-products">
            <p className="eyebrow">Бързо добавяне</p>
            <div className="admin-form-grid">
              <label className="full-width">
                Product name
                <input value={quickName} onChange={(event) => setQuickName(event.target.value)} placeholder="Example: Karakal Team Court Shoe" />
              </label>

              <label>
                Brand
                <input value={quickBrand} onChange={(event) => setQuickBrand(event.target.value)} />
              </label>
              <label>
                Price EUR
                <input value={quickPriceEur} onChange={(event) => setQuickPriceEur(event.target.value)} />
              </label>
              <label>
                Sale price EUR
                <input value={quickSaleEur} onChange={(event) => setQuickSaleEur(event.target.value)} placeholder="Optional" />
              </label>

              <div className="full-width admin-checkbox-group">
                <strong>Main sport (tick one)</strong>
                <div className="admin-checkbox-list">
                  {mainSportOptions.map((option) => (
                    <label key={option.slug} className="admin-checkbox-option">
                      <input
                        type="checkbox"
                        checked={quickSportSlug === option.slug}
                        onChange={() => setQuickSportSlug(option.slug as CategorySlug)}
                      />
                      <span>{option.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="full-width admin-checkbox-group">
                <strong>Product class (tick one)</strong>
                <div className="admin-checkbox-list">
                  {quickAddProductTypes.map((type) => (
                    <label key={type} className="admin-checkbox-option">
                      <input
                        type="checkbox"
                        checked={quickProductType === type}
                        onChange={() => setQuickProductType(type)}
                      />
                      <span>{type}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="full-width admin-checkbox-group">
                <strong>Badges</strong>
                <div className="admin-checkbox-list">
                  {productBadges.map((badge) => (
                    <label key={badge} className="admin-checkbox-option">
                      <input
                        type="checkbox"
                        checked={quickBadges.includes(badge)}
                        onChange={() => toggleQuickBadge(badge)}
                      />
                      <span>{badge}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="full-width admin-inline-actions">
                <button className="button button-primary" type="button" onClick={handleQuickCreateProduct}>
                  Add product from tick-boxes
                </button>
              </div>
            </div>
          </article>

          <article className="admin-panel admin-pane-dashboard">
            <p className="eyebrow">Статистика на продажбите</p>
            {adminStats ? (
              <div className="admin-stats-grid">
                <article className="admin-stat-card">
                  <h3>Users (API)</h3>
                  <strong>{adminStats.users}</strong>
                </article>
                <article className="admin-stat-card">
                  <h3>Products (API)</h3>
                  <strong>{adminStats.products}</strong>
                </article>
                <article className="admin-stat-card">
                  <h3>Orders (API)</h3>
                  <strong>{adminStats.orders}</strong>
                </article>
                <article className="admin-stat-card">
                  <h3>Revenue (API)</h3>
                  <strong>{formatEur(adminStats.revenueEur)}</strong>
                </article>
              </div>
            ) : null}

            <div className="admin-stats-grid">
              <article className="admin-stat-card">
                <h3>Items sold</h3>
                <strong>{dashboardSales.itemsSold}</strong>
              </article>
              <article className="admin-stat-card">
                <h3>Revenue</h3>
                <strong>{formatEur(dashboardSales.revenue)}</strong>
              </article>
              <article className="admin-stat-card">
                <h3>Cost</h3>
                <strong>{formatEur(dashboardSales.cost)}</strong>
              </article>
              <article className="admin-stat-card">
                <h3>Profit</h3>
                <strong>{formatEur(dashboardSales.profit)}</strong>
              </article>
            </div>

            <div className="admin-stats-grid">
              <article className="admin-stat-card">
                <h3>BORICA approved</h3>
                <strong>{paymentStats.approvedCardOrders}</strong>
              </article>
              <article className="admin-stat-card">
                <h3>BORICA volume</h3>
                <strong>{formatEur(paymentStats.approvedVolume)}</strong>
              </article>
              <article className="admin-stat-card">
                <h3>Cash on delivery</h3>
                <strong>{paymentStats.cashOnDeliveryOrders}</strong>
              </article>
            </div>

            <div className="admin-stats-grid">
              <article className="admin-stat-card">
                <h3>Bestsellers</h3>
                {dashboardSales.bestsellers.length > 0 ? (
                  <ul className="admin-stat-list">
                    {dashboardSales.bestsellers.map((item) => (
                      <li key={item.sku}>{item.name} ({item.quantity})</li>
                    ))}
                  </ul>
                ) : (
                  <p className="admin-empty">Няма достатъчно данни.</p>
                )}
              </article>
              <article className="admin-stat-card">
                <h3>Monthly profit</h3>
                {dashboardSales.monthlyProfit.length > 0 ? (
                  <ul className="admin-stat-list">
                    {dashboardSales.monthlyProfit.map((item) => (
                      <li key={item.month}>{item.month}: {formatEur(item.profit)}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="admin-empty">Няма месечни продажби.</p>
                )}
              </article>
            </div>

            {dashboardSales.soldWithoutCost > 0 ? (
              <p className="form-status">{dashboardSales.soldWithoutCost} продадени артикула са без въведена себестойност и изкривяват печалбата.</p>
            ) : null}
          </article>

          <article className="admin-panel admin-pane-catalog">
            <p className="eyebrow">Импорт и експорт</p>
            <label>
              Качи catalog JSON (offline файл)
              <input type="file" accept=".json,application/json" onChange={handleCatalogFileUpload} disabled={isCatalogSyncing} />
            </label>
            <p className="admin-empty">Поддържа products upsert и добавяне на нови категории/марки от файла.</p>
            <textarea
              className="admin-import"
              rows={10}
              value={importText}
              onChange={(event) => setImportText(event.target.value)}
              placeholder="Постави JSON експорт тук, за да импортираш каталога."
            />
            <div className="admin-actions">
              <button className="button button-primary" type="button" onClick={handleImport}>
                Импортирай JSON
              </button>
              <button className="button button-secondary" type="button" onClick={() => setImportText(exportStoreSnapshot())}>
                Зареди JSON експорт
              </button>
              <button className="button button-secondary" type="button" onClick={handleSeedStarterCatalog}>
                Зареди стартов каталог
              </button>
              <button className="button button-secondary" type="button" onClick={handleReset}>
                Нулирай каталога
              </button>
            </div>
          </article>

          <article className="admin-panel admin-pane-orders">
            <p className="eyebrow">Входящи заявки</p>
            {selectedOrder ? (
              <div className="admin-order-detail">
                <h3>{selectedOrder.reference}</h3>
                <p>{selectedOrder.fullName}</p>
                <p>{selectedOrder.email}</p>
                <p>{selectedOrder.createdAt}</p>
                <label>
                  Order status
                  <select value={selectedOrder.status} onChange={(event) => handleUpdateSelectedOrderStatus(event.target.value as OrderRecord['status'])}>
                    <option value="Pending">Pending</option>
                    <option value="Shipped">Shipped</option>
                    <option value="Delivered">Delivered</option>
                    <option value="Cancelled">Cancelled</option>
                    <option value="Refunded">Refunded</option>
                  </select>
                </label>
                <p className="admin-payment-pill">{getPaymentStatusLabel(selectedOrder)}</p>
                {selectedOrder.paymentMethod === 'card' ? (
                  <div className="admin-inline-actions">
                    <button
                      className="button button-secondary"
                      type="button"
                      disabled={boricaBusy !== null}
                      onClick={() => handleBoricaAction('status')}
                    >
                      {boricaBusy === 'status' ? 'Проверка...' : 'Провери статус (TRTYPE 90)'}
                    </button>
                    <button
                      className="button button-secondary"
                      type="button"
                      disabled={boricaBusy !== null || selectedOrder.payment?.status !== 'approved'}
                      onClick={() => handleBoricaAction('reversal')}
                    >
                      {boricaBusy === 'reversal' ? 'Сторниране...' : 'Сторнирай (TRTYPE 24)'}
                    </button>
                  </div>
                ) : null}
                <p>{selectedOrder.notes || 'Няма бележки.'}</p>
                <p>
                  Артикули:{' '}
                  {selectedOrder.items.map((item) => `${item.sku} x${item.quantity}`).join(', ')}
                </p>
                {selectedOrder.payment ? (
                  <div className="admin-payment-detail-grid">
                    <span>Provider: {selectedOrder.payment.provider ?? 'manual'}</span>
                    <span>Status: {selectedOrder.payment.status ?? 'n/a'}</span>
                    <span>Gateway order: {selectedOrder.payment.gatewayOrder ?? 'n/a'}</span>
                    <span>RRN: {selectedOrder.payment.rrn ?? 'n/a'}</span>
                    <span>INT_REF: {selectedOrder.payment.intRef ?? 'n/a'}</span>
                    <span>Amount: {typeof selectedOrder.payment.amountEur === 'number' ? formatEur(selectedOrder.payment.amountEur) : 'n/a'}</span>
                    <span>Currency: {selectedOrder.payment.currency ?? 'n/a'}</span>
                    <span>RC/ACTION: {selectedOrder.payment.rc ?? 'n/a'} / {selectedOrder.payment.action ?? 'n/a'}</span>
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="admin-empty">Няма избрана заявка.</p>
            )}
          </article>

          <article className="admin-panel admin-pane-dashboard">
            <p className="eyebrow">Движения по склад</p>
            {stockMovements.length > 0 ? (
              <div className="admin-order-list">
                {stockMovements.slice(0, 30).map((movement) => (
                  <article className="admin-order-card" key={movement.id}>
                    <h3>{movement.productTitle || movement.sku}</h3>
                    <p>SKU: {movement.sku}</p>
                    <p>Delta: {movement.deltaQuantity > 0 ? `+${movement.deltaQuantity}` : movement.deltaQuantity}</p>
                    <p>Reason: {movement.reason}</p>
                    <p>Order: {movement.orderId || 'n/a'}</p>
                    <p>Actor: {movement.actor || 'system'}</p>
                    <p>{new Date(movement.createdAt).toLocaleString()}</p>
                  </article>
                ))}
              </div>
            ) : (
              <p className="admin-empty">No stock movements yet.</p>
            )}
          </article>
        </section>
      </main>

      {soldOnsiteOpen && selectedProduct ? (
        <div className="admin-confirm-overlay" role="presentation" onClick={closeSoldOnsiteDialog}>
          <div
            className="admin-confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sold-onsite-title"
            onClick={(event) => event.stopPropagation()}
          >
            <p className="eyebrow">Sold onsite</p>
            <h2 id="sold-onsite-title">{selectedProduct.name}</h2>
            <p className="admin-confirm-copy">
              Създава нормална COD поръчка: stock −qty и печалбата в таблото. Можеш да въведеш друга цена.
            </p>
            <div className="admin-form-grid">
              <label>
                Количество
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={soldOnsiteQty}
                  onChange={(event) => setSoldOnsiteQty(event.target.value)}
                  disabled={isSoldOnsiteSubmitting}
                />
              </label>
              <label>
                Цена EUR
                <input
                  inputMode="decimal"
                  value={soldOnsitePrice}
                  onChange={(event) => setSoldOnsitePrice(event.target.value)}
                  disabled={isSoldOnsiteSubmitting}
                />
              </label>
              <label className="full-width">
                Бележка
                <input
                  value={soldOnsiteNote}
                  onChange={(event) => setSoldOnsiteNote(event.target.value)}
                  placeholder="onsite"
                  disabled={isSoldOnsiteSubmitting}
                />
              </label>
            </div>
            {typeof selectedProduct.costEur !== 'number' ? (
              <p className="form-status">Предупреждение: липсва себестойност — печалбата няма да е точна.</p>
            ) : null}
            {message && soldOnsiteOpen ? <p className="form-status">{message}</p> : null}
            <div className="admin-inline-actions">
              <button
                className="button button-primary"
                type="button"
                onClick={handleConfirmSoldOnsite}
                disabled={isSoldOnsiteSubmitting}
              >
                {isSoldOnsiteSubmitting ? 'Запис...' : 'Потвърди продажба'}
              </button>
              <button
                className="button button-secondary"
                type="button"
                onClick={closeSoldOnsiteDialog}
                disabled={isSoldOnsiteSubmitting}
              >
                Отказ
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default AdminPage;
