import { orderAheadFor, scheduledLabel } from '@/lib/order-ahead';
import { safeHttpUrl } from '@/lib/safe-content';
import { getStoreLogoHue, storeLogoDataUri } from '@/lib/store-logo';
import { getRestaurantCheckoutIssues, restaurantCheckoutIssueMessage } from '@/lib/restaurant-checkout';
import type { StoreMark, CardPayload, CartData, ConflictData, ErrorData, LoginData, PaymentChoice, ProductData } from '../types';
import { slimProduct, toDollars } from './slim';
import { renderMcpCard } from './shell';

const ZERO_DECIMAL = ['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'];
const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const clean = (record: Record<string, unknown>) => Object.fromEntries(Object.entries(record).map(([k, v]) => [k, str(v)]).filter(([, v]) => v));

/**
 * Payment methods offered inside the chat. PayPal is left out: on live (11-22) its sandbox guest checkout refused
 * PayPal's own test cards, so an order could not be finished in the chat. Shoppers still reach it through
 * "Pay on the store checkout". Add 'paypal' back once a PayPal order is proven end to end here.
 */
const IN_CHAT_PROVIDERS = ['stripe'];

export function storeMark(storeInfo: any): StoreMark | undefined {
  const src = storeLogoDataUri(storeInfo?.logoIcon);
  return src ? { src, hue: getStoreLogoHue(storeInfo?.logoColor) } : undefined;
}

export const productCardHtml = (storeId: string, countryCode: string, product: any, baseUrl?: string, storeInfo?: any) =>
  renderMcpCard({ kind: 'product', data: { storeId, countryCode, product: slimProduct(product, baseUrl), storeName: str(storeInfo?.name).trim() || undefined, logo: storeMark(storeInfo) } satisfies ProductData }, str(product.title));

export const loginCardHtml = (data: LoginData) => renderMcpCard({ kind: 'login', data }, 'Sign in');
export const conflictCardHtml = (data: ConflictData) => renderMcpCard({ kind: 'conflict', data }, 'Email already in use');
export const errorCardHtml = (data: ErrorData) => renderMcpCard({ kind: 'error', data }, data.title);
export const cartCardHtml = (data: CartData) => renderMcpCard({ kind: 'cart', data }, 'Cart');

/** Cart payload for an OpenFront (retail) cart. Source totals arrive as formatted strings; parse them to dollars. */
export function retailCartData(params: { storeId: string; cartId: string; cart: any; storeInfo: any; shippingOptions: any[] }): CartData {
  const { storeId, cartId, cart, storeInfo, shippingOptions } = params;
  const currency = cart.region?.currencyCode || cart.region?.currency?.code || 'USD';
  const num = (v: unknown) => (typeof v === 'string' ? toDollars(v) : toDollars(v));
  const items = (cart.lineItems ?? []).map((item: any) => ({
    id: str(item.id),
    label: str(item.title || item.productVariant?.product?.title),
    detail: str(item.productVariant?.title) || undefined,
    image: safeHttpUrl(item.thumbnail || item.productVariant?.product?.thumbnail, storeInfo?.url) || undefined,
    amount: num(item.unitPrice) ?? 0,
    quantity: Number.isSafeInteger(item.quantity) ? Math.max(1, Math.min(99, item.quantity)) : 1,
  }));
  const fees = [
    cart.shipping ? { label: 'Shipping', amount: num(cart.shipping) ?? 0 } : null,
    cart.tax ? { label: 'Taxes', amount: num(cart.tax) ?? 0 } : null,
    cart.discount ? { label: 'Discount', amount: -Math.abs(num(cart.discount) ?? 0) } : null,
  ].filter(Boolean) as CartData['fees'];
  const issues = [
    ...(!cart.lineItems?.length ? ['Add at least one item to the cart'] : []),
    ...(!cart.shippingAddress ? ['Add a shipping address'] : []),
    ...(!cart.shippingMethods?.length ? ['Select a shipping method'] : []),
  ];
  const lockTarget = !cart.lineItems?.length ? { tab: 'cart', label: 'Review cart' }
    : !cart.shippingAddress ? { tab: 'address', label: 'Add shipping address' }
    : { tab: 'shipping', label: 'Choose shipping method' };
  const providers: PaymentChoice[] = [
    ...(storeInfo?.paymentProviders ?? []).map((p: any) => p.provider).filter((p: string) => IN_CHAT_PROVIDERS.includes(p)),
    'checkout',
  ];
  const a = cart.shippingAddress ?? {};
  const selected = (cart.shippingMethods ?? []).map((m: any) => m.shippingOption?.id).find(Boolean);
  return {
    kind: 'retail', storeId, cartId, storeName: str(storeInfo?.name).trim() || 'Checkout', logo: storeMark(storeInfo), currency, items, fees,
    total: num(cart.total) ?? items.reduce((n: number, i: any) => n + i.amount * i.quantity, 0),
    issues, lockTarget, providers,
    countryCode: str(cart.region?.countries?.[0]?.iso2 || 'us'),
    retail: {
      address: clean({ email: cart.email, firstName: a.firstName, lastName: a.lastName, address1: a.address1, city: a.city, province: a.province, postalCode: a.postalCode, countryCode: a.country?.iso2, phone: a.phone, company: a.company }),
      countries: (cart.region?.countries ?? [])
        .map((c: any) => ({ code: str(c.iso2).toLowerCase(), name: str(c.displayName || c.name || c.iso2) }))
        .filter((c: { code: string }) => /^[a-z]{2}$/.test(c.code)),
      shippingOptions: shippingOptions.map((o: any) => ({
        id: str(o.id), name: str(o.name),
        price: str(o.calculatedAmount) || (typeof o.amount === 'number' ? new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(o.amount / 100) : ''),
      })),
      selectedShippingId: selected ? str(selected) : undefined,
    },
  };
}

/** Cart payload for an OpenFront Restaurant cart (all money in minor units). */
export function restaurantCartData(params: { storeId: string; cartId: string; cart: any; storeInfo: any; storeUrl: string }): CartData {
  const { storeId, cartId, cart, storeInfo, storeUrl } = params;
  const currency = cart.currencyCode || 'USD';
  const d = (minor: unknown) => (Number(minor) || 0) / 100;
  const orderType: 'pickup' | 'delivery' = cart.orderType === 'delivery' ? 'delivery' : 'pickup';
  const configured = (amount: unknown) => {
    const parsed = Number.parseFloat(str(amount) || '0');
    return Number.isFinite(parsed) ? (ZERO_DECIMAL.includes(currency.toUpperCase()) ? parsed / 100 : parsed) : 0;
  };
  const items = (Array.isArray(cart.items) ? cart.items : []).map((item: any) => {
    const mods = item.modifiers ?? [];
    const unit = (item.menuItem?.price || 0) + mods.reduce((n: number, m: any) => n + (m.priceAdjustment || 0), 0);
    const detail = [mods.map((m: any) => str(m.name)).join(' · '), str(item.specialInstructions)].filter(Boolean).join(' — ');
    return { id: str(item.id), label: str(item.menuItem?.name) || 'Menu item', detail: detail || undefined, image: safeHttpUrl(item.thumbnail || item.menuItem?.thumbnail, storeUrl) || undefined, amount: d(unit), quantity: Math.max(1, Number(item.quantity) || 1) };
  });
  const fees = [
    cart.pickupDiscount ? { label: 'Pickup discount', amount: -d(cart.pickupDiscount) } : null,
    cart.deliveryFee ? { label: 'Delivery', amount: d(cart.deliveryFee) } : null,
    { label: 'Taxes', amount: d(cart.tax) },
    cart.tip ? { label: 'Tip', amount: d(cart.tip) } : null,
  ].filter(Boolean) as CartData['fees'];
  const issueCodes = getRestaurantCheckoutIssues(cart);
  const ahead = orderAheadFor(storeInfo, orderType);
  const chosen = str(cart.scheduledFor);
  const chosenStillOffered = Boolean(chosen) && ahead.slots.some(slot => new Date(slot.value).getTime() === new Date(chosen).getTime());
  // A closed restaurant only takes the order with a time chosen; say so before the shopper reaches Pay.
  const needsTime = ahead.known && !ahead.openNow && !chosenStillOffered;
  const lockTarget = issueCodes.includes('empty_cart') ? { tab: 'cart', label: 'Review cart' }
    : issueCodes.includes('missing_contact') || issueCodes.includes('missing_delivery_address')
      ? { tab: 'details', label: `Complete ${orderType === 'delivery' ? 'delivery' : 'pickup'} details` }
      : needsTime ? { tab: 'fulfillment', label: `Choose a ${orderType === 'delivery' ? 'delivery' : 'pickup'} time` }
      : { tab: 'fulfillment', label: 'Review fulfillment' };
  const direct = (storeInfo?.paymentProviders ?? []).filter((p: any) => IN_CHAT_PROVIDERS.includes(p.provider) && p.publishableKey).map((p: any) => p.provider as PaymentChoice);
  const hasCash = (storeInfo?.paymentProviders ?? []).some((p: any) => ['cash', 'manual', 'pp_system_default'].includes(p.provider));
  const notes: string[] = [];
  if (orderType === 'delivery' && cart.deliveryMinimumNotMet) {
    notes.push(`Add ${new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(d(cart.deliveryMinimumShortfall))} more to reach the delivery minimum.`);
  }
  if (storeInfo?.deliveryEnabled !== true) notes.push('This restaurant is not delivering right now. Pickup is available.');
  const zones = Array.isArray(storeInfo?.deliveryPostalCodes) ? storeInfo.deliveryPostalCodes.filter(Boolean) : [];
  if (orderType === 'delivery' && zones.length) notes.push(`Delivers to postal codes: ${zones.join(', ')}`);
  return {
    kind: 'restaurant', storeId, cartId, storeName: str(storeInfo?.name).trim() || 'Restaurant', logo: storeMark(storeInfo), currency, items, fees,
    total: d(cart.total ?? cart.subtotal),
    issues: [
      ...issueCodes.map(restaurantCheckoutIssueMessage),
      ...(needsTime ? [ahead.slots.length
        ? `${str(storeInfo?.name).trim() || 'This restaurant'} is closed right now. Choose a ${orderType === 'delivery' ? 'delivery' : 'pickup'} time to order ahead.`
        : `${str(storeInfo?.name).trim() || 'This restaurant'} is closed right now and has no times to order ahead today or tomorrow.`] : []),
    ],
    lockTarget,
    providers: [...direct, 'checkout'], countryCode: str(cart.deliveryCountryCode || storeInfo?.countryCode || 'us').toLowerCase(),
    restaurant: {
      orderType, deliveryEnabled: storeInfo?.deliveryEnabled === true, deliveryFee: configured(storeInfo?.deliveryFee),
      contact: clean({ customerName: cart.customerName, email: cart.email, customerPhone: cart.customerPhone }),
      delivery: clean({ deliveryAddress: cart.deliveryAddress, deliveryAddress2: cart.deliveryAddress2, deliveryCity: cart.deliveryCity, deliveryState: cart.deliveryState, deliveryZip: cart.deliveryZip, deliveryCountryCode: cart.deliveryCountryCode }),
      pickupAddress: str(storeInfo?.address) || undefined, estimatedPickup: str(storeInfo?.estimatedPickup) || undefined,
      schedule: ahead.known ? {
        openNow: ahead.openNow, zoneLabel: ahead.zoneLabel, slots: ahead.slots,
        ...(chosen && chosenStillOffered ? { scheduledFor: new Date(chosen).toISOString(), scheduledLabel: scheduledLabel(chosen, storeInfo?.timezone) } : {}),
      } : undefined,
      notes,
      checkoutUrl: safeHttpUrl(`${storeUrl}/checkout?cart_id=${encodeURIComponent(cartId)}`),
      checkoutLabel: hasCash ? 'Cash or restaurant checkout' : `Checkout on ${str(storeInfo?.name) || 'restaurant'}`,
    },
  };
}

export type { CardPayload };
