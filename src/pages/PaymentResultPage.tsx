import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import BrandLogo from '../components/BrandLogo';

type PaymentState = 'success' | 'failed' | 'pending' | 'reversed' | 'unknown' | 'loading';

type PaymentView = {
  state: PaymentState;
  reference?: string;
  amount?: string;
  currency?: string;
  rc?: string | null;
  action?: string | null;
};

const copy = {
  success: {
    bgTitle: 'Плащането е успешно',
    bgBody: 'Поръчката е платена и записана. Ще я подготвим за вземане или доставка.',
    enTitle: 'Payment successful',
    enBody: 'The order is paid and recorded. We will prepare it for pickup or delivery.',
  },
  failed: {
    bgTitle: 'Плащането е отказано',
    bgBody: 'Сумата не е удържана и наличността не е променена. Можете да опитате отново.',
    enTitle: 'Payment declined',
    enBody: 'The amount was not taken and stock was not changed. You can try again.',
  },
  pending: {
    bgTitle: 'Плащането се потвърждава',
    bgBody: 'Все още няма окончателен резултат от BORICA. Поръчката не е маркирана като платена и наличността не е приспадната.',
    enTitle: 'Payment is pending',
    enBody: 'BORICA has not sent a final result yet. The order is not marked paid and stock has not been deducted.',
  },
  reversed: {
    bgTitle: 'Плащането е сторнирано',
    bgBody: 'Сумата по тази поръчка е върната чрез BORICA.',
    enTitle: 'Payment reversed',
    enBody: 'The amount for this order was reversed through BORICA.',
  },
  unknown: {
    bgTitle: 'Няма резултат от плащането',
    bgBody: 'Не открихме потвърдена поръчка за този адрес. Ако плащането е минало, проверете пощата си или се свържете с магазина.',
    enTitle: 'No payment result',
    enBody: 'We could not find a confirmed order for this address. If the payment went through, check your email or contact the shop.',
  },
  loading: {
    bgTitle: 'Проверяваме плащането',
    bgBody: 'Зареждаме резултата от BORICA.',
    enTitle: 'Checking the payment',
    enBody: 'Loading the BORICA result.',
  },
} as const;

type PaymentResultPageProps = {
  onPaid: () => void;
};

function PaymentResultPage({ onPaid }: PaymentResultPageProps) {
  const [searchParams] = useSearchParams();
  const ref = searchParams.get('ref') ?? '';
  const [view, setView] = useState<PaymentView>({ state: 'loading' });
  const [checking, setChecking] = useState(false);
  const onPaidRef = useRef(onPaid);
  onPaidRef.current = onPaid;

  useEffect(() => {
    let canceled = false;

    async function load() {
      if (!ref) {
        setView({ state: 'unknown' });
        return;
      }

      try {
        const response = await fetch(`/api/payments/borica/result?ref=${encodeURIComponent(ref)}`);
        const payload = await response.json() as PaymentView;
        if (canceled) {
          return;
        }
        const state = payload.state === 'success' || payload.state === 'failed' || payload.state === 'pending' || payload.state === 'reversed'
          ? payload.state
          : 'unknown';
        setView({ ...payload, state });
        if (state === 'success') {
          onPaidRef.current();
        }
      } catch {
        if (!canceled) {
          setView({ state: 'unknown' });
        }
      }
    }

    load();
    return () => {
      canceled = true;
    };
  }, [ref]);

  async function checkStatus() {
    if (!ref) {
      return;
    }
    setChecking(true);
    try {
      const response = await fetch('/api/payments/borica/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref }),
      });
      const payload = await response.json() as PaymentView & { error?: string };
      if (!response.ok) {
        return;
      }
      const state = payload.state === 'success' || payload.state === 'failed' || payload.state === 'pending' || payload.state === 'reversed'
        ? payload.state
        : 'unknown';
      setView({ ...payload, state });
      if (state === 'success') {
        onPaidRef.current();
      }
    } finally {
      setChecking(false);
    }
  }

  const text = copy[view.state];

  return (
    <div className="page-shell">
      <main>
        <section className="section category-mood-banner static-banner">
          <img src="https://images.pexels.com/photos/7648078/pexels-photo-7648078.jpeg?auto=compress&cs=tinysrgb&w=1800" alt="" loading="lazy" />
          <div className="category-mood-overlay">
            <p className="eyebrow">Плащане / Payment</p>
            <h2>{text.bgTitle}</h2>
          </div>
        </section>

        <header className="hero">
          <BrandLogo compact subtitle="BORICA" />
          <h1>{text.bgTitle}</h1>
          <p className="intro">{text.bgBody}</p>
          <h2>{text.enTitle}</h2>
          <p className="support-copy">{text.enBody}</p>

          <div className="payment-result-meta">
            {view.reference ? <span>Поръчка / Order: {view.reference}</span> : null}
            {view.amount ? <span>{view.amount} {view.currency || 'EUR'}</span> : null}
            {view.rc ? <span>RC: {view.rc}</span> : null}
            {view.action ? <span>ACTION: {view.action}</span> : null}
          </div>

          <div className="hero-actions">
            <Link className="button button-primary" to="/">
              Начало / Home
            </Link>
            {view.state === 'pending' ? (
              <button className="button button-secondary" type="button" onClick={checkStatus} disabled={checking}>
                {checking ? 'Проверка... / Checking...' : 'Провери статуса / Check status'}
              </button>
            ) : null}
            {view.state === 'failed' || view.state === 'unknown' ? (
              <Link className="button button-secondary" to="/checkout">
                Към касата / Back to checkout
              </Link>
            ) : null}
          </div>
        </header>
      </main>
    </div>
  );
}

export default PaymentResultPage;
