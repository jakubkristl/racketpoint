import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import HomePage from './pages/HomePage';
import CategoryPage from './pages/CategoryPage';
import { isProductHidden, type CategorySlug } from './data/catalog';
import AdminPage from './pages/AdminPage';
import { findProductBySku, getStoreSnapshot, loadStoreSnapshot, saveStoreSnapshot, type StoreSnapshot } from './data/store';
import { isAdminAuthenticated } from './data/adminAuth';
import BrandLogo from './components/BrandLogo';
import CartDrawer from './components/CartDrawer';
import PaymentResultPage from './pages/PaymentResultPage';
import AccountPage from './pages/AccountPage';
import ForgotPasswordPage from './pages/ForgotPasswordPage';
import ResetPasswordPage from './pages/ResetPasswordPage';
import VerifyEmailPage from './pages/VerifyEmailPage';
import ContactPage from './pages/ContactPage';
import CookieConsent from './components/CookieConsent';
import StoreFooter from './components/StoreFooter';
import StoreHeader from './components/StoreHeader';
import LegalPage from './pages/LegalPage';
import ReturnPolicyPage from './pages/ReturnPolicyPage';
import ProductDetailPage from './pages/ProductDetailPage';
import FavoritesPage from './pages/FavoritesPage';
import CheckoutPage from './pages/CheckoutPage';

type CartLine = {
  sku: string;
  quantity: number;
};

const cartStorageKey = 'racketpoint-cart-v1';

function loadCartLines(): CartLine[] {
  if (typeof window === 'undefined') {
    return [];
  }

  const rawValue = window.localStorage.getItem(cartStorageKey);

  if (!rawValue) {
    return [];
  }

  try {
    const parsed = JSON.parse(rawValue) as CartLine[];
    return parsed.filter((line) => line.sku && line.quantity > 0);
  } catch {
    return [];
  }
}

function normalizeSnapshot(snapshot: StoreSnapshot): StoreSnapshot {
  return {
    categories: snapshot.categories,
    brands: snapshot.brands,
    products: snapshot.products,
    orders: snapshot.orders,
  };
}

function CategoryRoute({
  snapshot,
  onAddToCart,
}: {
  snapshot: StoreSnapshot;
  onAddToCart: (sku: string) => void;
}) {
  const { slug } = useParams();
  const categoryBySlug = new Map(snapshot.categories.map((category) => [category.slug, category] as const));

  if (!slug || !categoryBySlug.has(slug as CategorySlug)) {
    return <Navigate replace to="/" />;
  }

  const category = categoryBySlug.get(slug as CategorySlug)!;
  const relatedBrands = snapshot.brands.filter((brand) => brand.categorySlugs.includes(category.slug));
  const productsForCategory = snapshot.products.filter((product) => product.categorySlug === category.slug && !isProductHidden(product));

  return (
    <CategoryPage
      category={category}
      products={productsForCategory}
      brands={relatedBrands}
      onAddToCart={onAddToCart}
    />
  );
}

function ProductRoute({
  snapshot,
  catalogReady,
  onAddToCart,
}: {
  snapshot: StoreSnapshot;
  catalogReady: boolean;
  onAddToCart: (sku: string) => void;
}) {
  const { sku } = useParams();
  const product = snapshot.products.find((item) => item.sku === sku);

  // The squashpoint catalog arrives after the first paint. Redirecting before that
  // sends a real product URL back to the homepage.
  if (!product && !catalogReady) {
    return <main className="page-shell"><p>Зареждане...</p></main>;
  }

  if (!product || isProductHidden(product)) {
    return (
      <main className="page-shell">
        <div className="hero">
          <h1>Продуктът не е намерен.</h1>
          <p className="intro">Този артикул не е в магазина.</p>
          <div className="hero-actions">
            <Link className="button button-primary" to="/">Начало</Link>
          </div>
        </div>
      </main>
    );
  }

  return <ProductDetailPage product={product} onAddToCart={onAddToCart} />;
}

function FavoritesRoute({
  snapshot,
  onAddToCart,
}: {
  snapshot: StoreSnapshot;
  onAddToCart: (sku: string) => void;
}) {
  return <FavoritesPage products={snapshot.products.filter((product) => !isProductHidden(product))} onAddToCart={onAddToCart} />;
}

function App() {
  const [store, setStore] = useState<StoreSnapshot>(() => getStoreSnapshot());
  const storeLoadId = useRef(0);
  const [catalogReady, setCatalogReady] = useState(false);
  const [isAdminAuthed, setIsAdminAuthed] = useState(() => isAdminAuthenticated());
  const [cartLines, setCartLines] = useState<CartLine[]>(() => loadCartLines());
  const [cookieSettingsOpen, setCookieSettingsOpen] = useState(false);
  const location = useLocation();
  const checkoutRetryToken = location.search.includes('checkout=retry') ? location.search : '';
  const storefrontProducts = useMemo(
    () => store.products.filter((product) => !isProductHidden(product)),
    [store.products],
  );
  const isAdminRoute = location.pathname.startsWith('/admin');
  const isAccountRoute = location.pathname.startsWith('/account');
  const isPaymentResultRoute = location.pathname.startsWith('/payments/borica/result');
  const isCheckoutRoute = location.pathname.startsWith('/checkout');
  const isLegalRoute = ['/terms', '/returns', '/return-policy', '/cookies', '/privacy'].includes(location.pathname);
  const isNotFoundRoute = !['/', '/account', '/contact', '/forgot-password', '/reset-password', '/verify-email'].includes(location.pathname)
    && !isLegalRoute
    && !location.pathname.startsWith('/category/')
    && !location.pathname.startsWith('/product/')
    && !location.pathname.startsWith('/favorites')
    && !location.pathname.startsWith('/checkout');
  const showGlobalHeader = !isAdminRoute && !isAccountRoute && !isPaymentResultRoute && !isNotFoundRoute;
  const showStoreChrome = !isAdminRoute && !isPaymentResultRoute;
  const activeSportSlug = location.pathname.startsWith('/category/')
    ? decodeURIComponent(location.pathname.replace('/category/', '').split('/')[0] || '')
    : undefined;

  useEffect(() => {
    function handleAuthChanged() {
      setIsAdminAuthed(isAdminAuthenticated());
    }

    window.addEventListener('racketpoint:auth-changed', handleAuthChanged as EventListener);
    return () => window.removeEventListener('racketpoint:auth-changed', handleAuthChanged as EventListener);
  }, []);

  useEffect(() => {
    const loadId = ++storeLoadId.current;
    let canceled = false;

    loadStoreSnapshot()
      .then((snapshot) => {
        if (!canceled && loadId === storeLoadId.current) {
          setStore(snapshot);
          setCatalogReady(true);
        }
      })
      .catch(() => {
        if (!canceled && loadId === storeLoadId.current) {
          setCatalogReady(true);
        }
      });

    return () => {
      canceled = true;
    };
  }, [isAdminAuthed]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(cartStorageKey, JSON.stringify(cartLines));
    }
  }, [cartLines]);

  useEffect(() => {
    if (store.products.length === 0) {
      return;
    }

    setCartLines((prevLines) => prevLines.map((line) => {
      const product = findProductBySku(store.products, line.sku);
      return product && product.sku !== line.sku ? { ...line, sku: product.sku } : line;
    }));
  }, [store.products]);

  function handleSnapshotChange(nextSnapshot: StoreSnapshot) {
    storeLoadId.current += 1;
    const normalizedSnapshot = normalizeSnapshot(nextSnapshot);
    setStore(normalizedSnapshot);
    saveStoreSnapshot(normalizedSnapshot);
  }

  function handleAdminAuthChange(nextValue: boolean) {
    setIsAdminAuthed(nextValue);
  }

  function handleAddToCart(sku: string) {
    setCartLines((prevLines) => {
      const existingLine = prevLines.find((line) => line.sku === sku);

      if (!existingLine) {
        return [...prevLines, { sku, quantity: 1 }];
      }

      return prevLines.map((line) => (line.sku === sku ? { ...line, quantity: line.quantity + 1 } : line));
    });
  }

  function handleIncrementCartLine(sku: string) {
    setCartLines((prevLines) => prevLines.map((line) => (line.sku === sku ? { ...line, quantity: line.quantity + 1 } : line)));
  }

  function handleDecrementCartLine(sku: string) {
    setCartLines((prevLines) => prevLines
      .map((line) => (line.sku === sku ? { ...line, quantity: line.quantity - 1 } : line))
      .filter((line) => line.quantity > 0));
  }

  function handleRemoveCartLine(sku: string) {
    setCartLines((prevLines) => prevLines.filter((line) => line.sku !== sku));
  }

  function handleClearCart() {
    setCartLines([]);
  }

  return (
    <>
      {showGlobalHeader ? (
        <div className="page-shell global-header-shell">
          <StoreHeader activeSportSlug={activeSportSlug} />
        </div>
      ) : null}

      <Routes>
        <Route
          path="/"
          element={
            <HomePage
              categories={store.categories}
              products={storefrontProducts}
              onAddToCart={handleAddToCart}
            />
          }
        />
        <Route path="/category/:slug" element={<CategoryRoute snapshot={store} onAddToCart={handleAddToCart} />} />
        <Route path="/product/:sku" element={<ProductRoute snapshot={store} catalogReady={catalogReady} onAddToCart={handleAddToCart} />} />
        <Route path="/favorites" element={<FavoritesRoute snapshot={store} onAddToCart={handleAddToCart} />} />
        <Route
          path="/checkout"
          element={(
            <CheckoutPage
              products={storefrontProducts}
              lines={cartLines}
              onIncrement={handleIncrementCartLine}
              onDecrement={handleDecrementCartLine}
              onRemove={handleRemoveCartLine}
              onClear={handleClearCart}
            />
          )}
        />
        <Route path="/account" element={<AccountPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/verify-email" element={<VerifyEmailPage />} />
        <Route path="/contact" element={<ContactPage />} />
        <Route path="/terms" element={<LegalPage />} />
        <Route path="/returns" element={<Navigate replace to="/return-policy" />} />
        <Route path="/return-policy" element={<ReturnPolicyPage />} />
        <Route path="/cookies" element={<LegalPage />} />
        <Route path="/privacy" element={<LegalPage />} />
        <Route path="/payments/borica/result" element={<PaymentResultPage onPaid={handleClearCart} />} />
        <Route
          path="/admin"
          element={(
            <AdminPage
              snapshot={store}
              onSnapshotChange={handleSnapshotChange}
              isAuthenticated={isAdminAuthed}
              onAuthChange={handleAdminAuthChange}
            />
          )}
        />
        <Route
          path="*"
          element={
            <div className="page-shell">
              <div className="hero">
                <BrandLogo compact subtitle="Навигация" />
                <h1>Страницата не е намерена.</h1>
                <p className="intro">Използвай началната страница, за да разгледаш категориите и продуктите.</p>
                <div className="hero-actions">
                  <Link className="button button-primary" to="/">
                    Начало
                  </Link>
                </div>
              </div>
            </div>
          }
        />
      </Routes>

      {location.pathname !== '/admin' && !isCheckoutRoute && location.pathname !== '/payments/borica/result' ? (
        <CartDrawer
          products={storefrontProducts}
          lines={cartLines}
          autoOpenToken={checkoutRetryToken}
          onIncrement={handleIncrementCartLine}
          onDecrement={handleDecrementCartLine}
          onRemove={handleRemoveCartLine}
        />
      ) : null}

      {showStoreChrome ? (
        <>
          <StoreFooter onOpenCookieSettings={() => setCookieSettingsOpen(true)} />
          <CookieConsent
            forceOpen={cookieSettingsOpen}
            onCloseSettings={() => setCookieSettingsOpen(false)}
          />
        </>
      ) : null}
    </>
  );
}

export default App;