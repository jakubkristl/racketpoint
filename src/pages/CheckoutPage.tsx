import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import ProductImage from '../components/ProductImage';
import type { Product } from '../data/catalog';
import { findProductBySku, submitOrderRequest } from '../data/store';

type CartLine = {
  sku: string;
  quantity: number;
};

type CheckoutPageProps = {
  products: Product[];
  lines: CartLine[];
  onIncrement: (sku: string) => void;
  onDecrement: (sku: string) => void;
  onRemove: (sku: string) => void;
  onClear: () => void;
};

const deliveryChoices = [
  { value: 'pickup', title: 'Вземане от магазин', badge: 'София', note: 'Вземане от ул. „Любен Русев“ 6, 1113 София.' },
  {
    value: 'courier',
    title: 'Куриер',
    badge: 'Безплатно',
    note: 'Безплатна доставка — ще се свържем с вас за адрес след поръчката.',
  },
] as const;

const paymentChoices = [
  { value: 'card', title: 'Карта', badge: 'BORICA', note: 'Дебитна или кредитна карта. Наличността се приспада след потвърдено плащане.' },
  { value: 'cash_on_delivery', title: 'Наложен платеж', badge: 'COD', note: 'Плащане при получаване на поръчката.' },
] as const;

function parsePrice(price: string) {
  const normalized = price.replace(/[^\d,.-]/g, '').replace(',', '.');
  const numeric = Number(normalized);
  return Number.isFinite(numeric) ? numeric : 0;
}

function formatCurrency(value: number) {
  return new Intl.NumberFormat('bg-BG', {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 2,
  }).format(value);
}

function CheckoutPage({ products, lines, onIncrement, onDecrement, onRemove, onClear }: CheckoutPageProps) {
  const location = useLocation();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [city, setCity] = useState('');
  const [address, setAddress] = useState('');
  const [deliveryOption, setDeliveryOption] = useState<'pickup' | 'courier'>('pickup');
  const [paymentOption, setPaymentOption] = useState<'card' | 'cash_on_delivery'>('cash_on_delivery');
  const [notes, setNotes] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const shippingEur = 0;

  const cartItems = useMemo(() => {
    const items: Array<{ sku: string; quantity: number; product: Product; lineTotal: number }> = [];

    for (const line of lines) {
      const product = findProductBySku(products, line.sku);
      if (!product) {
        continue;
      }
      const price = product.priceEur || parsePrice(product.price || '0');
      items.push({
        sku: product.sku,
        quantity: line.quantity,
        product,
        lineTotal: price * line.quantity,
      });
    }

    return items;
  }, [lines, products]);

  const totalItems = cartItems.reduce((sum, item) => sum + item.quantity, 0);
  const totalPrice = cartItems.reduce((sum, item) => sum + item.lineTotal, 0);

  useEffect(() => {
    if (location.search.includes('checkout=retry')) {
      setStatus('Плащането не беше завършено. Прегледайте поръчката и опитайте отново.');
    }
  }, [location.search]);

  async function handleCheckoutSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (cartItems.length === 0) {
      setStatus('Добавете поне един продукт, преди да направите поръчка.');
      return;
    }

    if (!acceptedTerms) {
      setStatus('Моля, приемете общите условия и политиката за връщане.');
      return;
    }

    const deliveryLabel = deliveryOption === 'courier' ? 'Куриер (безплатна доставка)' : 'Вземане от магазин';
    const paymentLabel = paymentOption === 'card' ? 'Карта (BORICA)' : 'Наложен платеж';
    const paymentMethod = paymentOption === 'card' ? 'card' as const : 'cash_on_delivery' as const;

    const orderNotes = [
      `Телефон: ${phone}`,
      `Град: ${city}`,
      `Адрес: ${address}`,
      `Опция за доставка: ${deliveryLabel}`,
      `Опция за плащане: ${paymentLabel}`,
      `Доставка EUR: ${shippingEur.toFixed(2)}`,
      notes ? `Бележки: ${notes}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    setSubmitting(true);
    try {
      if (paymentMethod === 'card') {
        const response = await fetch('/api/payments/borica/init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName,
            email,
            phone,
            city,
            address,
            notes,
            deliveryOption,
            idempotencyKey: crypto.randomUUID(),
            items: cartItems.map((item) => ({ sku: item.sku, quantity: item.quantity })),
          }),
        });
        const payload = await response.json() as { error?: string; actionUrl?: string; fields?: Record<string, string> };
        if (!response.ok || !payload.actionUrl || !payload.fields) {
          throw new Error(payload.error || 'Плащането с карта не може да започне.');
        }

        const form = document.createElement('form');
        form.method = 'POST';
        form.action = payload.actionUrl;
        form.acceptCharset = 'UTF-8';
        for (const [name, value] of Object.entries(payload.fields)) {
          const input = document.createElement('input');
          input.type = 'hidden';
          input.name = name;
          input.value = value;
          form.appendChild(input);
        }
        document.body.appendChild(form);
        form.submit();
        return;
      }

      const result = await submitOrderRequest({
        fullName,
        email,
        items: cartItems.map((item) => ({
          sku: item.sku,
          quantity: item.quantity,
          priceEur: item.product.priceEur,
        })),
        billingAddress: { city, address, phone },
        paymentMethod,
        notes: orderNotes,
        payment: {
          status: 'cash_on_delivery',
        },
      });
      setStatus(`Поръчката е създадена успешно: ${result.reference}.`);
      setFullName('');
      setEmail('');
      setPhone('');
      setCity('');
      setAddress('');
      setNotes('');
      setDeliveryOption('pickup');
      setPaymentOption('cash_on_delivery');
      setAcceptedTerms(false);
      onClear();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Неуспешно създаване на поръчката.';
      setStatus(message);
      setSubmitting(false);
    }
  }

  return (
    <div className="page-shell">
      <main>
        <section className="section category-mood-banner static-banner">
          <img src="https://images.pexels.com/photos/209977/pexels-photo-209977.jpeg?auto=compress&cs=tinysrgb&w=1800" alt="Тенис корт преди поръчка" loading="lazy" />
          <div className="category-mood-overlay">
            <p className="eyebrow">Сигурно плащане</p>
            <h2>Последна стъпка преди следващата ти тренировка.</h2>
          </div>
        </section>

        <section className="checkout-page-layout">
        <section className="checkout-items-panel">
          <div className="section-heading split">
            <div>
              <p className="eyebrow">Артикули</p>
              <h2>Твоята количка</h2>
            </div>
            <p className="support-copy">{totalItems} артикул{totalItems === 1 ? '' : 'а'}</p>
          </div>

          <div className="checkout-lines-list">
            {cartItems.length > 0 ? cartItems.map((item) => (
              <article key={item.sku} className="checkout-line-row">
                <div className="checkout-line-product">
                  <ProductImage className="checkout-line-thumb" product={item.product} loading="lazy" />
                  <div>
                    <p className="product-category">{item.product.brand}</p>
                    <h3>{item.product.name}</h3>
                    <p className="support-copy">{formatCurrency(item.product.priceEur || parsePrice(item.product.price || '0'))}</p>
                  </div>
                </div>
                <div className="checkout-line-controls">
                  <button type="button" className="qty-btn" onClick={() => onDecrement(item.sku)}>-</button>
                  <span className="qty-value">{item.quantity}</span>
                  <button type="button" className="qty-btn" onClick={() => onIncrement(item.sku)}>+</button>
                </div>
                <strong className="checkout-line-price">{formatCurrency(item.lineTotal)}</strong>
                  <button type="button" className="button button-secondary cart-remove-btn" onClick={() => onRemove(item.sku)}>
                  Премахни
                </button>
              </article>
            )) : (
              <article className="empty-state">
                <h3>Количката е празна.</h3>
                <p>Добавете продукти и се върнете към поръчката.</p>
                <Link className="button button-primary" to="/">Към магазина</Link>
              </article>
            )}
          </div>

          <div className="cart-total checkout-total-box">
            <div className="checkout-total-lines">
              <div className="checkout-total-row">
                <span>Продукти</span>
                <span>{formatCurrency(totalPrice)}</span>
              </div>
              <div className="checkout-total-row">
                <span>Доставка</span>
                <span>Безплатно</span>
              </div>
            </div>
            <div className="checkout-total-row checkout-total-grand">
              <strong>Общо</strong>
              <strong>{formatCurrency(totalPrice + shippingEur)}</strong>
            </div>
          </div>
        </section>

        <section className="checkout-form-panel">
          <form className="checkout-form" onSubmit={handleCheckoutSubmit}>
            <p className="eyebrow">Заявка за поръчка</p>
            <label>
              Пълно име
              <input value={fullName} onChange={(event) => setFullName(event.target.value)} required />
            </label>
            <label>
              Имейл
              <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
            </label>
            <label>
              Телефон
              <input value={phone} onChange={(event) => setPhone(event.target.value)} required />
            </label>
            <label>
              Град
              <input value={city} onChange={(event) => setCity(event.target.value)} required />
            </label>
            <label>
              Адрес
              <textarea value={address} onChange={(event) => setAddress(event.target.value)} rows={2} required />
            </label>
            <fieldset className="checkout-choice-group">
              <legend>Опция за доставка</legend>
              <div className="checkout-choice-grid">
                {deliveryChoices.map((choice) => (
                  <label key={choice.value} className={deliveryOption === choice.value ? 'checkout-choice-card active' : 'checkout-choice-card'}>
                    <input
                      type="radio"
                      name="deliveryOption"
                      value={choice.value}
                      checked={deliveryOption === choice.value}
                      onChange={() => setDeliveryOption(choice.value)}
                    />
                    <div className="checkout-choice-top">
                      <strong>{choice.title}</strong>
                      <span className="checkout-choice-badge">{choice.badge}</span>
                    </div>
                    <span>{choice.note}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="checkout-choice-group">
              <legend>Опция за плащане</legend>
              <div className="checkout-choice-grid">
                {paymentChoices.map((choice) => (
                  <label key={choice.value} className={paymentOption === choice.value ? 'checkout-choice-card active' : 'checkout-choice-card'}>
                    <input
                      type="radio"
                      name="paymentOption"
                      value={choice.value}
                      checked={paymentOption === choice.value}
                      onChange={() => setPaymentOption(choice.value)}
                    />
                    <div className="checkout-choice-top">
                      <strong>{choice.title}</strong>
                      <span className="checkout-choice-badge">{choice.badge}</span>
                    </div>
                    <span>{choice.note}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <label>
              Бележки
              <textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={2} />
            </label>
            <label className="checkout-legal-accept">
              <input
                type="checkbox"
                checked={acceptedTerms}
                onChange={(event) => setAcceptedTerms(event.target.checked)}
                required
              />
              <span>
                Съгласен съм с <Link to="/terms">Общите условия</Link>, <Link to="/return-policy">Политиката за връщане</Link> и <Link to="/privacy">Политиката за поверителност</Link>.
              </span>
            </label>
            <button className="button button-primary" type="submit" disabled={cartItems.length === 0 || submitting}>
              {submitting ? 'Изпращане...' : paymentOption === 'card' ? 'Плати с карта' : 'Изпрати поръчка'}
            </button>
            {status ? <p className="form-status">{status}</p> : null}
          </form>
        </section>
        </section>
      </main>
    </div>
  );
}

export default CheckoutPage;
