import { Tool } from '@modelcontextprotocol/sdk/types.js';
import { createUIResource, SourceGraphQLError } from './utils';
import { errorCardHtml } from '../../../../mcp-ui/server/cards';
import { getPlatformAdapter } from '../adapters';
import { parseStoreConfigs } from '../types/store-config';
import {
  getRestaurantCheckoutIssues,
  restaurantCheckoutIssueMessage,
} from '@/lib/restaurant-checkout';

/** One cart line holds a whole quantity from 1 to this bound; sources reject anything else. */
export const MAX_LINE_QUANTITY = 1000;

async function resolveAdapter(storeId: string, customConfig?: any[]) {
  const stores = parseStoreConfigs(customConfig);
  const store = stores.find(s => s.id === storeId);
  if (!store) throw new Error(`Unknown store: ${storeId}. Available stores: ${stores.map(s => s.id).join(', ')}`);
  const adapter = await getPlatformAdapter(store);
  return { store, adapter } as const;
}

type ResolvedStore = ReturnType<typeof parseStoreConfigs>[number];
type ResolvedAdapter = Awaited<ReturnType<typeof getPlatformAdapter>>;

function normalizeCartId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cartId = value.trim();
  return cartId && cartId !== 'undefined' && cartId !== 'null' ? cartId : undefined;
}

function scopedCartProof(
  storeId: string,
  cartId: unknown,
  cartIds: Record<string, string> | undefined,
  cartProofs: Record<string, string> | undefined,
): string | undefined {
  const requestedCartId = normalizeCartId(cartId);
  const canonicalCartId = normalizeCartId(cartIds?.[storeId]);
  if (requestedCartId && canonicalCartId && requestedCartId !== canonicalCartId) {
    return undefined;
  }
  return typeof cartProofs?.[storeId] === 'string' ? cartProofs[storeId] : undefined;
}

function saveCartClientAction(storeId: string, cartId: string, cartProof?: string) {
  return {
    type: 'saveCartId',
    storeId,
    cartId,
    ...(cartProof ? { cartProof } : {}),
  };
}

function marketplaceClientMeta(clientAction: Record<string, unknown>) {
  return { marketplace: { clientAction } };
}

function publicCartSummary(cart: any) {
  const lineItems = Array.isArray(cart?.lineItems) ? cart.lineItems.slice(0, 100) : [];
  return {
    id: typeof cart?.id === 'string' ? cart.id.slice(0, 200) : undefined,
    itemCount: lineItems.length,
    items: lineItems.map((item: any) => ({
      title: typeof item?.productTitle === 'string' ? item.productTitle.slice(0, 160) : 'Item',
      quantity: Number.isSafeInteger(item?.quantity) ? Math.max(1, Math.min(99, item.quantity)) : 1,
    })),
    currency: typeof cart?.currency === 'string' && /^[A-Z]{3}$/.test(cart.currency) ? cart.currency : undefined,
    status: ['active', 'completed', 'cancelled'].includes(cart?.status) ? cart.status : 'unknown',
  };
}

async function resolveActiveCart({
  store,
  adapter,
  candidateCartId,
  countryCode,
  cookie,
  ctoken,
  cartProof,
}: {
  store: ResolvedStore;
  adapter: ResolvedAdapter;
  candidateCartId?: string;
  countryCode: string;
  cookie: string;
  ctoken?: string;
  cartProof?: string;
}) {
  const existingCartId = normalizeCartId(candidateCartId);
  const canReadExistingCart = !existingCartId || store.platform !== 'openfront' || Boolean(ctoken || cartProof);

  if (existingCartId && canReadExistingCart) {
    try {
      const existingCart = await adapter.getCartRaw({
        store,
        cartId: existingCartId,
        cookie,
        ctoken,
        cartProof,
      });
      if (existingCart?.id && existingCart.status !== 'completed') {
        return {
          cart: existingCart,
          cartId: existingCart.id,
          cartProof,
          isNewCart: false,
        };
      }
    } catch (error) {
      // Only a source-declared GraphQL cart rejection is replaceable. Network,
      // timeout, configuration, and programming failures must not churn carts.
      if (!(error instanceof SourceGraphQLError)) throw error;
    }
  }

  const createdCart = await adapter.createCart({ store, countryCode, cookie, ctoken });
  const createdCartProof = createdCart.cartProof;
  const cart = await adapter.getCartRaw({
    store,
    cartId: createdCart.id,
    cookie,
    ctoken,
    cartProof: createdCartProof,
  });

  if (!cart?.id) {
    throw new Error('Created cart could not be loaded');
  }

  return {
    cart,
    cartId: cart.id,
    cartProof: createdCartProof,
    isNewCart: true,
  };
}


export const cartTools: Tool[] = [
  {
    name: 'getOrCreateCart',
    description: 'Get existing active cart or create a new one. IMPORTANT: Always use this instead of creating a cart directly. This tool automatically checks if a cart already exists for this store (from the cart context provided in the system prompt) and reuses it if active. Only creates a new cart if no active cart exists.',
    inputSchema: {
      type: 'object',
      properties: {
        storeId: {
          type: 'string',
          description: 'Stable source ID returned by getAvailableStores'
        },
        countryCode: {
          type: 'string',
          description: 'Country code (e.g., "us", "ca", "gb")'
        }
      },
      required: ['storeId', 'countryCode']
    }
  },
  {
    name: 'createCart',
    description: 'DEPRECATED: Use getOrCreateCart instead. This creates a new cart without checking for existing carts.',
    inputSchema: {
      type: 'object',
      properties: {
        storeId: {
          type: 'string',
          description: 'Stable source ID returned by getAvailableStores'
        },
        countryCode: {
          type: 'string',
          description: 'Country code (e.g., "us", "ca", "gb")'
        },
      },
      required: ['storeId', 'countryCode']
    }
  },
  {
    name: 'getAvailablePaymentMethods',
    description: 'Get list of available payment methods for a region. Returns payment providers with id, name, code, and installation status. Use this before showing payment options to users.',
    inputSchema: {
      type: 'object',
      properties: {
        storeId: {
          type: 'string',
          description: 'Stable source ID returned by getAvailableStores'
        },
        regionId: {
          type: 'string',
          description: 'Region ID to get payment methods for'
        }
      },
      required: ['storeId', 'regionId']
    }
  },
  {
    name: 'viewCart',
    description: 'View cart with interactive UI showing items, prices, quantities, and totals. This returns a visual cart interface that users can interact with.',
    inputSchema: {
      type: 'object',
      properties: {
        storeId: {
          type: 'string',
          description: 'Stable source ID returned by getAvailableStores'
        },
        cartId: {
          type: 'string',
          description: 'Cart ID'
        },
      },
      required: ['storeId', 'cartId']
    }
  },
  {
    name: 'getCart',
    description: 'Get cart data as JSON (for programmatic access, not for display to users)',
    inputSchema: {
      type: 'object',
      properties: {
        storeId: {
          type: 'string',
          description: 'Stable source ID returned by getAvailableStores'
        },
        cartId: {
          type: 'string',
          description: 'Cart ID'
        },
      },
      required: ['storeId', 'cartId']
    }
  },
  {
    name: 'addToCart',
    description: 'Add a product variant or restaurant menu item to the cart. Restaurant menu items may include modifierIds, specialInstructions, and orderType.',
    inputSchema: {
      type: 'object',
      properties: {
        storeId: {
          type: 'string',
          description: 'Stable source ID returned by getAvailableStores'
        },
        cartId: {
          type: 'string',
          description: 'Optional cart ID. When omitted, the active cart for this store is reused or created automatically.'
        },
        variantId: {
          type: 'string',
          description: 'Product variant ID to add'
        },
        quantity: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_LINE_QUANTITY,
          description: 'Quantity to add: a whole number from 1 to 1000 (default: 1)'
        },
        modifierIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Restaurant modifier IDs selected for this menu item'
        },
        specialInstructions: {
          type: 'string',
          description: 'Restaurant preparation instructions for this line item'
        },
        orderType: {
          type: 'string',
          enum: ['pickup', 'delivery'],
          description: 'Restaurant order type (defaults to pickup)'
        },
      },
      required: ['storeId', 'variantId', 'quantity']
    }
  },
  {
    name: 'updateCartItem',
    description: 'Update quantity of an item in the cart',
    inputSchema: {
      type: 'object',
      properties: {
        storeId: {
          type: 'string',
          description: 'Stable source ID returned by getAvailableStores'
        },
        cartId: {
          type: 'string',
          description: 'Cart ID'
        },
        lineItemId: {
          type: 'string',
          description: 'Line item ID to update'
        },
        quantity: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_LINE_QUANTITY,
          description: 'New quantity: a whole number from 1 to 1000 (use removeCartItem to remove)'
        },
      },
      required: ['storeId', 'cartId', 'lineItemId', 'quantity']
    }
  },
  {
    name: 'removeCartItem',
    description: 'Remove an item from the cart',
    inputSchema: {
      type: 'object',
      properties: {
        storeId: {
          type: 'string',
          description: 'Stable source ID returned by getAvailableStores'
        },
        cartId: {
          type: 'string',
          description: 'Cart ID'
        },
        lineItemId: {
          type: 'string',
          description: 'Line item ID to remove'
        },
      },
      required: ['storeId', 'cartId', 'lineItemId']
    }
  },
  {
    name: 'setRestaurantFulfillment',
    description: `Set a Restaurant cart to pickup or delivery and save parsed customer details.

When the user pastes unstructured details from the Restaurant cart UI:
- Parse only the real information supplied by the user.
- For pickup, require customerName, email, and customerPhone.
- For delivery, also require deliveryAddress, deliveryCity, deliveryZip, and a two-letter deliveryCountryCode. Include deliveryAddress2 and deliveryState only when supplied or unambiguous.
- Never invent missing contact/address values. Ask the user for anything required that is missing instead of calling this tool.
- Preserve the orderType named in the request.

The Restaurant source validates delivery availability and delivery-zone eligibility.`,

    inputSchema: {
      type: 'object',
      properties: {
        storeId: { type: 'string', description: 'Stable Restaurant source ID' },
        cartId: { type: 'string', description: 'Restaurant cart ID' },
        orderType: { type: 'string', enum: ['pickup', 'delivery'] },
        email: { type: 'string', maxLength: 320 },
        customerName: { type: 'string', maxLength: 160 },
        customerPhone: { type: 'string', maxLength: 64 },
        deliveryAddress: { type: 'string', maxLength: 240 },
        deliveryAddress2: { type: 'string', maxLength: 120 },
        deliveryCity: { type: 'string', maxLength: 120 },
        deliveryState: { type: 'string', maxLength: 120 },
        deliveryZip: { type: 'string', maxLength: 32 },
        deliveryCountryCode: { type: 'string', pattern: '^[A-Za-z]{2}$' },
        scheduledFor: { type: ['string', 'null'], maxLength: 40, description: 'Order-ahead time as an ISO timestamp from the times the cart offers; null for as soon as possible. Omit to leave unchanged.' },
      },
      required: ['storeId', 'cartId', 'orderType'],
      additionalProperties: false,
    }
  },
  {
    name: 'setShippingAddress',
    description: `Set shipping address and email for the cart (creates guest user if needed).

CRITICAL WORKFLOW:
1. When user requests to add/set shipping address, you MUST first ask them for ALL required information:
   - Email address
   - First name and last name
   - Street address
   - City, state/province, and postal/ZIP code
   - Country
   - Phone number
   - Company (optional)

2. ONLY call this tool AFTER the user has provided their actual information. DO NOT call this tool immediately.

3. NEVER use sample, placeholder, or test data (like "sample@example.com", "Sample User", "123 Sample St", etc.)

4. If the email already has an account, this will return an email conflict UI with options for the user to handle it.`,
    inputSchema: {
      type: 'object',
      properties: {
        storeId: {
          type: 'string',
          description: 'Stable source ID returned by getAvailableStores'
        },
        cartId: {
          type: 'string',
          description: 'Cart ID'
        },
        email: {
          type: 'string',
          description: 'Customer email'
        },
        firstName: {
          type: 'string',
          description: 'First name'
        },
        lastName: {
          type: 'string',
          description: 'Last name'
        },
        address1: {
          type: 'string',
          description: 'Address line 1'
        },
        city: {
          type: 'string',
          description: 'City'
        },
        postalCode: {
          type: 'string',
          description: 'Postal/ZIP code'
        },
        countryCode: {
          type: 'string',
          description: 'Country code (e.g., "us", "ca", "gb")'
        },
        province: {
          type: 'string',
          description: 'State or Province'
        },
        company: {
          type: 'string',
          description: 'Company name'
        },
        phone: {
          type: 'string',
          description: 'Phone number'
        },
      },
      required: ['storeId', 'cartId', 'email', 'firstName', 'lastName', 'address1', 'city', 'postalCode', 'countryCode', 'province', 'company', 'phone']
    }
  },
  {
    name: 'setShippingMethod',
    description: 'Set the shipping method for the cart. Call this after the user selects their preferred shipping option.',
    inputSchema: {
      type: 'object',
      properties: {
        storeId: {
          type: 'string',
          description: 'Stable source ID returned by getAvailableStores'
        },
        cartId: {
          type: 'string',
          description: 'Cart ID'
        },
        shippingMethodId: {
          type: 'string',
          description: 'ID of the shipping method to set (from activeCartShippingOptions)'
        },
      },
      required: ['storeId', 'cartId', 'shippingMethodId']
    }
  },
  {
    name: 'getCheckoutLink',
    description: 'Generate a secure checkout link for cart completion. Use this tool whenever the user indicates they want to “check out on the store” or “go to the store website.” Return only the checkout URL as plain text (no markdown links). WARNING: For best customer experience, ensure cart has: 1) Products added, 2) Shipping address set, 3) Shipping method selected. The checkout page will guide the customer through any remaining steps.',
    inputSchema: {
      type: 'object',
      properties: {
        storeId: {
          type: 'string',
          description: 'Stable source ID returned by getAvailableStores'
        },
        cartId: {
          type: 'string',
          description: 'Cart ID to create checkout link for'
        },
        countryCode: {
          type: 'string',
          description: 'Country code for the checkout URL (e.g., "us", "ca", "gb")'
        },
      },
      required: ['storeId', 'cartId', 'countryCode']
    }
  },
  {
    name: 'validateCartForCheckout',
    description: 'PROACTIVE: Call this BEFORE initiating payment to check if cart is ready for checkout. Returns what is missing (items, address, shipping method, etc.) so you can guide the user to complete those steps first.',
    inputSchema: {
      type: 'object',
      properties: {
        storeId: {
          type: 'string',
          description: 'Stable source ID returned by getAvailableStores'
        },
        cartId: {
          type: 'string',
          description: 'Cart ID'
        }
      },
      required: ['storeId', 'cartId']
    }
  },
  {
    name: 'initiatePaymentSession',
    description: 'Initiate a payment session for Stripe or PayPal. Returns interactive UI for completing payment (Stripe card form or PayPal button). Call this when user wants to pay with a specific payment provider.',
    inputSchema: {
      type: 'object',
      properties: {
        storeId: {
          type: 'string',
          description: 'Stable source ID returned by getAvailableStores'
        },
        cartId: {
          type: 'string',
          description: 'Cart ID to initiate payment for'
        },
        paymentProvider: {
          type: 'string',
          description: 'Payment provider code (e.g., "stripe", "paypal")'
        }
      },
      required: ['storeId', 'cartId', 'paymentProvider']
    }
  },
  {
    name: 'completeCart',
    description: 'Complete the cart and create an order after payment has been confirmed. This is called automatically by the payment UI after successful Stripe/PayPal payment. Returns the completed order with ID and redirect URL.',
    inputSchema: {
      type: 'object',
      properties: {
        storeId: {
          type: 'string',
          description: 'Stable source ID returned by getAvailableStores'
        },
        cartId: {
          type: 'string',
          description: 'Cart ID to complete'
        },
        paymentSessionId: {
          type: 'string',
          description: 'Payment session ID from the payment confirmation (required for tracking payment)'
        }
      },
      required: ['storeId', 'cartId', 'paymentSessionId']
    }
  },
  {
    name: 'loginUser',
    description: `Show login UI for user authentication.

IMPORTANT: Call this tool when:
- User says they will provide login credentials (e.g., "I'll provide you my login credentials")
- User wants to sign in or log in
- Their email already has an account

DO NOT ask for credentials in text. Always show the login form UI so the user can securely enter their password.

Returns interactive login form that handles authentication and session management.`,
    inputSchema: {
      type: 'object',
      properties: {
        storeId: {
          type: 'string',
          description: 'Stable source ID returned by getAvailableStores'
        },
        email: {
          type: 'string',
          description: 'Pre-fill email address if known'
        },
        message: {
          type: 'string',
          description: 'Optional message to show user (e.g., "An account with this email already exists. Please login.")'
        },
        cartId: {
          type: 'string',
          description: 'Cart ID to connect after successful login'
        },
        addressData: {
          type: 'object',
          description: 'Address data to apply after successful login',
          properties: {
            firstName: { type: 'string' },
            lastName: { type: 'string' },
            address1: { type: 'string' },
            city: { type: 'string' },
            postalCode: { type: 'string' },
            countryCode: { type: 'string' },
            province: { type: 'string' },
            company: { type: 'string' },
            phone: { type: 'string' }
          },
          required: ['firstName', 'lastName', 'address1', 'city', 'postalCode', 'countryCode', 'province', 'company', 'phone'],
          additionalProperties: false
        }
      },
      required: ['storeId', 'email', 'message', 'cartId', 'addressData']
    }
  },
  {
    name: 'authenticateUser',
    description: 'Authenticate a user with email and password. This is called automatically when the user submits the login form. DO NOT call this tool directly - it is triggered by the loginUser UI form submission.',
    inputSchema: {
      type: 'object',
      properties: {
        storeId: {
          type: 'string',
          description: 'Stable source ID returned by getAvailableStores'
        },
        email: {
          type: 'string',
          description: 'User email'
        },
        password: {
          type: 'string',
          description: 'User password'
        },
        cartId: {
          type: 'string',
          description: 'Cart ID to connect after successful login'
        },
        addressData: {
          type: 'object',
          description: 'Address data to apply after successful login',
          properties: {
            firstName: { type: 'string' },
            lastName: { type: 'string' },
            address1: { type: 'string' },
            city: { type: 'string' },
            postalCode: { type: 'string' },
            countryCode: { type: 'string' },
            province: { type: 'string' },
            company: { type: 'string' },
            phone: { type: 'string' }
          },
          required: ['firstName', 'lastName', 'address1', 'city', 'postalCode', 'countryCode', 'province', 'company', 'phone'],
          additionalProperties: false
        }
      },
      required: ['storeId', 'email', 'password']
    }
  }
];

export async function handleCartTools(
  name: string,
  args: any,
  cookie: string,
  dataHasChanged: { value: boolean },
  ctoken?: string,
  cartIds?: Record<string, string>,
  cartProofs?: Record<string, string>,
  customMarketplaceConfig?: any[],
) {
  const cartProofFor = (storeId: string, cartId?: unknown) =>
    scopedCartProof(storeId, cartId, cartIds, cartProofs);

  if (name === 'getAvailablePaymentMethods') {
    const { storeId, regionId } = args;

    const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);
    const paymentMethods = await adapter.getAvailablePaymentMethods({ store, regionId, cookie, ctoken });

    return {
      jsonrpc: '2.0',
      result: {
        content: [{
          type: 'text',
          text: JSON.stringify({
            paymentMethods,
            totalMethods: paymentMethods.length,
            storeId,
            regionId
          }, null, 2),
        }],
      }
    };
  }

  if (name === 'getOrCreateCart') {
    const { storeId, countryCode } = args;

    const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);

    const resolved = await resolveActiveCart({
      store,
      adapter,
      candidateCartId: cartIds?.[storeId],
      countryCode,
      cookie,
      ctoken,
      cartProof: scopedCartProof(storeId, cartIds?.[storeId], cartIds, cartProofs),
    });

    const clientAction = saveCartClientAction(storeId, resolved.cartId, resolved.cartProof);
    return {
      jsonrpc: '2.0',
      result: {
        content: [{
          type: 'text',
          text: JSON.stringify({
            cart: publicCartSummary(resolved.cart),
            countryCode,
            storeId,
            message: resolved.isNewCart
              ? `Created new cart ${resolved.cartId} for ${countryCode.toUpperCase()}.`
              : `Using existing cart ${resolved.cartId}. Cart has ${resolved.cart.lineItems?.length || 0} items.`,
            instruction: resolved.isNewCart
              ? 'Use this cart ID with other cart operations (addToCart, setShippingAddress, etc.)'
              : 'Cart already exists and is active. Use this cart ID for cart operations.',
            isNewCart: resolved.isNewCart,
            isExistingCart: !resolved.isNewCart,
          }, null, 2),
        }],
        _meta: marketplaceClientMeta(clientAction),
      }
    };
  }

  if (name === 'createCart') {
    const { storeId, countryCode } = args;

    const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);
    const cart = await adapter.createCart({ store, countryCode, cookie, ctoken });
    const { cartProof, ...publicCart } = cart;

    const clientAction = saveCartClientAction(storeId, cart.id, cartProof);
    return {
      jsonrpc: '2.0',
      result: {
        content: [{
          type: 'text',
          text: JSON.stringify({
            cart: publicCartSummary(publicCart),
            countryCode,
            storeId,
            message: `Cart created successfully for ${countryCode.toUpperCase()}. Cart ID: ${cart.id}`,
            instruction: 'Use this cart ID with other cart operations (addToCart, setShippingAddress, etc.)',
          }, null, 2),
        }],
        _meta: marketplaceClientMeta(clientAction),
      }
    };
  }

  if (name === 'viewCart') {
    const { storeId, cartId } = args;

    const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);

    // Fetch store details using adapter
    const storeInfo = await adapter.getStoreInfo({ store, cookie, ctoken });

    // Fetch cart data and shipping options using only this store's proof.
    const cartProof = scopedCartProof(storeId, cartId, cartIds, cartProofs);
    const cart = await adapter.getCartRaw({ store, cartId, cookie, ctoken, cartProof });
    const shippingOptions = await adapter.getCartShippingOptions({ store, cartId, cookie, ctoken, cartProof });

    if (!cart) {
      throw new Error('Cart not found');
    }

    // Generate HTML using adapter UI method if available
    let htmlContent: string;
    if (adapter.generateCartUI) {
      htmlContent = await adapter.generateCartUI({
        store,
        cartId,
        storeInfo,
        cartData: cart,
        shippingOptions,
        cookie,
        ctoken
      });
    } else {
      throw new Error('Cart UI generation not supported for this platform');
    }

    // Use proper MCP UI format
    const uiResource = createUIResource({
      uri: `ui://marketplace/cart/${cartId}?store=${encodeURIComponent(storeId)}`,
      content: { type: 'rawHtml', htmlString: htmlContent },
      encoding: 'text',
    });

    return {
      jsonrpc: '2.0',
      result: {
        content: [uiResource],
      }
    };
  }

  if (name === 'getCart') {
    const { storeId, cartId } = args;

    const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);
    const cartProof = scopedCartProof(storeId, cartId, cartIds, cartProofs);
    const cart = await adapter.getCartRaw({ store, cartId, cookie, ctoken, cartProof });

    return {
      jsonrpc: '2.0',
      result: {
        content: [{ type: 'text', text: JSON.stringify({ cart, storeId }, null, 2) }],
      }
    };
  }

  if (name === 'addToCart') {
    const {
      storeId,
      cartId,
      variantId,
      quantity = 1,
      modifierIds,
      specialInstructions,
      orderType,
    } = args;

    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      return { jsonrpc: '2.0', result: { content: [{ type: 'text', text: JSON.stringify({ error: 'Invalid quantity', message: 'Quantity must be a whole number greater than 0', variantId, attemptedQuantity: quantity }, null, 2) }] } };
    }

    const MAX_QUANTITY = MAX_LINE_QUANTITY;
    if (quantity > MAX_QUANTITY) {
      return { jsonrpc: '2.0', result: { content: [{ type: 'text', text: JSON.stringify({ error: 'Quantity too large', message: `Quantity cannot exceed ${MAX_QUANTITY} items per line. For bulk orders, please contact support.`, variantId, attemptedQuantity: quantity, maxAllowed: MAX_QUANTITY }, null, 2) }] } };
    }

    const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);

    const candidateCartId = cartIds?.[storeId] || normalizeCartId(cartId);
    const resolved = await resolveActiveCart({
      store,
      adapter,
      candidateCartId,
      countryCode: args.countryCode || 'us',
      cookie,
      ctoken,
      cartProof: scopedCartProof(storeId, candidateCartId, cartIds, cartProofs),
    });
    let resolvedCart = resolved;
    const add = (target: { cartId: string; cartProof?: string }) => adapter.addToCart({
      store,
      cartId: target.cartId,
      variantId,
      quantity,
      modifierIds,
      specialInstructions,
      orderType,
      cookie,
      ctoken,
      cartProof: target.cartProof,
    });
    try {
      await add(resolvedCart);
    } catch (error) {
      // The pinned cart became an order outside this chat (E-commerce reads it without a status):
      // start a fresh cart at this shop instead of failing every add.
      if (!(error instanceof SourceGraphQLError) || !error.sourceCodes.includes('CART_COMPLETED') || resolvedCart.isNewCart) throw error;
      resolvedCart = await resolveActiveCart({ store, adapter, countryCode: args.countryCode || 'us', cookie, ctoken });
      await add(resolvedCart);
    }
    const resolvedFinal = resolvedCart;
    const finalCartId = resolvedFinal.cartId;
    const cart = await adapter.getCartRaw({
      store,
      cartId: finalCartId,
      cookie,
      ctoken,
      cartProof: resolvedFinal.cartProof,
    });

    dataHasChanged.value = true;

    const clientAction = saveCartClientAction(storeId, finalCartId, resolvedFinal.cartProof);
    return {
      jsonrpc: '2.0',
      result: {
        content: [{ type: 'text', text: JSON.stringify({ cart, message: `Added ${quantity} item(s) to cart`, addedVariantId: variantId, newItemCount: cart?.lineItems?.length || 0, storeId, __clientAction: saveCartClientAction(storeId, finalCartId) }, null, 2) }],
        _meta: marketplaceClientMeta(clientAction),
      }
    };
  }

  if (name === 'setShippingAddress') {
    const { storeId, cartId, email, firstName, lastName, address1, city, postalCode, countryCode, province, company, phone } = args;

    try {
      const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);
      const cartProof = cartProofFor(storeId, cartId);
      const updatedCart = await adapter.setShippingAddress({
        store,
        cartId,
        address: { firstName, lastName, address1, city, postalCode, countryCode, province, company, phone, email },
        cookie,
        ctoken,
        cartProof,
      });
      const sessionToken = typeof (updatedCart as any)?.__sessionToken === 'string'
        ? (updatedCart as any).__sessionToken
        : undefined;
      const sessionUser = (updatedCart as any)?.__sessionUser;
      const cart = await adapter.getCartRaw({
        store,
        cartId,
        cookie,
        ctoken: sessionToken || ctoken,
        cartProof,
      });
      const clientAction = sessionToken ? {
        type: 'saveSessionToken',
        storeId,
        sessionToken,
        email,
        userId: sessionUser?.id,
        activeCartId: cartId,
      } : undefined;
      dataHasChanged.value = true;
      return {
        jsonrpc: '2.0',
        result: {
          content: [{
            type: 'text',
            text: JSON.stringify({
              cart,
              message: 'Shipping address set successfully',
              email,
              storeId,
            }, null, 2),
          }],
          ...(clientAction ? { _meta: marketplaceClientMeta(clientAction) } : {}),
        }
      };

    } catch (error: any) {
      // Check if this is a "user already exists" error
      const errorMessage = error.message || String(error);
      const errorStr = JSON.stringify(error).toLowerCase();


      if (errorMessage.includes('Unique constraint') ||
          errorMessage.includes('already exists') ||
          errorMessage.includes('duplicate') ||
          errorMessage.toLowerCase().includes('unique') ||
          errorStr.includes('unique constraint') ||
          errorStr.includes('duplicate') ||
          errorStr.includes('email_unique')) {

        // Get store info and build platform-appropriate checkout link via adapter
        const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);
        const storeInfo = await adapter.getStoreInfo({ store, cookie, ctoken });
        const storeName = storeInfo?.name || 'the store';
        const checkoutUrl = await adapter.buildCheckoutLink({ store, cartId, countryCode, cartProof: cartProofFor(storeId, cartId) });

        // Generate HTML using adapter UI method if available
        let htmlContent: string;
        if (adapter.generateEmailConflictUI) {
          htmlContent = await adapter.generateEmailConflictUI({
            store,
            storeId,
            email,
            cartId,
            firstName,
            lastName,
            address1,
            city,
            postalCode,
            countryCode,
            province,
            company,
            phone,
            storeName,
            checkoutUrl
          });
        } else {
          throw new Error('Email conflict UI generation not supported for this platform');
        }

        const uiResource = createUIResource({
          uri: `ui://marketplace/email-conflict?store=${encodeURIComponent(storeId)}&cart=${encodeURIComponent(cartId)}`,
          content: { type: 'rawHtml', htmlString: htmlContent },
          encoding: 'text',
        });

        return {
          jsonrpc: '2.0',
          result: {
            content: [uiResource],
          }
        };
      }

      // Other errors
      throw error;
    }
  }

  if (name === 'updateCartItem') {
    const { storeId, cartId, lineItemId, quantity } = args;

    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      return { jsonrpc: '2.0', result: { content: [{ type: 'text', text: JSON.stringify({ error: 'Invalid quantity', message: 'Quantity must be a whole number greater than 0. To remove this item, use removeCartItem instead.', lineItemId, attemptedQuantity: quantity }, null, 2) }] } };
    }

    const MAX_QUANTITY = MAX_LINE_QUANTITY;
    if (quantity > MAX_QUANTITY) {
      return { jsonrpc: '2.0', result: { content: [{ type: 'text', text: JSON.stringify({ error: 'Quantity too large', message: `Quantity cannot exceed ${MAX_QUANTITY} items per line. For bulk orders, please contact support.`, lineItemId, attemptedQuantity: quantity, maxAllowed: MAX_QUANTITY }, null, 2) }] } };
    }

    const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);
    const cartProof = cartProofFor(storeId, cartId);
    await adapter.updateCartItemQuantity({ store, cartId, lineItemId, quantity, cookie, ctoken, cartProof });
    const cart = await adapter.getCartRaw({ store, cartId, cookie, ctoken, cartProof });

    dataHasChanged.value = true;

    return {
      jsonrpc: '2.0',
      result: {
        content: [{ type: 'text', text: JSON.stringify({ cart, message: `Updated item quantity to ${quantity}`, updatedLineItemId: lineItemId, storeId }, null, 2) }],
      }
    };
  }

  if (name === 'removeCartItem') {
    const { storeId, cartId, lineItemId } = args;

    const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);
    const cartProof = cartProofFor(storeId, cartId);
    await adapter.removeCartItem({ store, cartId, lineItemId, cookie, ctoken, cartProof });
    const cart = await adapter.getCartRaw({ store, cartId, cookie, ctoken, cartProof });

    dataHasChanged.value = true;

    return {
      jsonrpc: '2.0',
      result: {
        content: [{ type: 'text', text: JSON.stringify({ cart, message: 'Removed item from cart', removedLineItemId: lineItemId, newItemCount: cart?.lineItems?.length || 0, storeId }, null, 2) }],
      }
    };
  }

  if (name === 'setRestaurantFulfillment') {
    const {
      storeId,
      cartId,
      orderType,
      email,
      customerName,
      customerPhone,
      deliveryAddress,
      deliveryAddress2,
      deliveryCity,
      deliveryState,
      deliveryZip,
      deliveryCountryCode,
      scheduledFor,
    } = args;
    const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);
    if (store.platform !== 'openfront-restaurant' || !adapter.updateCartFulfillment) {
      throw new Error('Restaurant fulfillment is not supported for this source');
    }

    const cart = await adapter.updateCartFulfillment({
      store,
      cartId,
      orderType,
      email,
      customerName,
      customerPhone,
      deliveryAddress,
      deliveryAddress2,
      deliveryCity,
      deliveryState,
      deliveryZip,
      deliveryCountryCode,
      ...(scheduledFor === null || typeof scheduledFor === 'string' ? { scheduledFor } : {}),
      cookie,
      ctoken,
      cartProof: cartProofFor(storeId, cartId),
    });
    dataHasChanged.value = true;

    return {
      jsonrpc: '2.0',
      result: {
        content: [{
          type: 'text',
          text: JSON.stringify({
            cart,
            storeId,
            orderType: cart?.orderType || orderType,
            message: `Restaurant fulfillment updated to ${cart?.orderType || orderType}`,
          }, null, 2),
        }],
      }
    };
  }

  if (name === 'setShippingMethod') {
    const { storeId, cartId, shippingMethodId } = args;

    const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);
    const cartProof = cartProofFor(storeId, cartId);
    await adapter.setShippingMethod({ store, cartId, shippingMethodId, cookie, ctoken, cartProof });
    const cart = await adapter.getCartRaw({ store, cartId, cookie, ctoken, cartProof });
    const selectedMethod = cart?.shippingMethods?.find((m: any) => m.id === shippingMethodId);

    dataHasChanged.value = true;

    return {
      jsonrpc: '2.0',
      result: {
        content: [{ type: 'text', text: JSON.stringify({ cart, message: `Shipping method set to ${selectedMethod?.shippingOption?.name || 'selected option'}`, shippingMethodId, selectedShippingMethod: selectedMethod, storeId }, null, 2) }],
      }
    };
  }

  if (name === 'getCheckoutLink') {
    const { storeId, cartId, countryCode } = args;

    const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);
    const cart = await adapter.getCartRaw({
      store,
      cartId,
      cookie,
      ctoken,
      cartProof: cartProofFor(storeId, cartId),
    });

    if (!cart) {
      throw new Error(`Cart not found: ${cartId}`);
    }

    const warnings: string[] = [];
    const recommendations: string[] = [];
    const isRestaurantStore = store.platform === 'openfront-restaurant';

    if (isRestaurantStore) {
      for (const issue of getRestaurantCheckoutIssues(cart)) {
        warnings.push(`⚠️  ${restaurantCheckoutIssueMessage(issue)}`);
      }
      if (warnings.length > 0) {
        recommendations.push('Complete the Restaurant cart Fulfillment and Details tabs');
      }
    } else if (!cart.lineItems || cart.lineItems.length === 0) {
      warnings.push('⚠️  EMPTY CART: No products added to cart');
      recommendations.push('Use addToCart to add products before creating checkout link');
    }
    if (!isRestaurantStore && !cart.shippingAddress) {
      warnings.push('⚠️  MISSING SHIPPING: No shipping address set');
      recommendations.push('Use setShippingAddress to add customer details');
    }
    if (!isRestaurantStore && (!cart.shippingMethods || cart.shippingMethods.length === 0)) {
      warnings.push('⚠️  MISSING SHIPPING METHOD: No shipping method selected');
      recommendations.push('Use getShippingOptions and setShippingMethod');
    }
    if (!isRestaurantStore && !cart.email) {
      warnings.push('⚠️  MISSING EMAIL: No customer email provided');
      recommendations.push('Customer email is set via setShippingAddress');
    }

    const isComplete = warnings.length === 0;
    const status = isComplete ? 'READY' : 'INCOMPLETE';

    const checkoutUrl = await adapter.buildCheckoutLink({ store, cartId, countryCode, cartProof: cartProofFor(storeId, cartId) });

    return {
      jsonrpc: '2.0',
      result: {
        content: [
          // Per project memory: return a plain URL (no markdown) by default
          { type: 'text', text: checkoutUrl },
          // Secondary payload with structured info (helpful for logs/diagnostics)
          { type: 'text', text: JSON.stringify({ checkoutUrl, cartId, status, isComplete, storeId, message: isComplete ? '✅ Checkout link ready! Cart is complete and ready for payment.' : '⚠️  Checkout link created, but cart needs completion. Customer will need to fill missing information.', warnings: warnings.length > 0 ? warnings : null, recommendations: recommendations.length > 0 ? recommendations : null, instructions: isComplete ? 'Cart is ready! Customer can proceed directly to payment.' : 'Customer will be guided through missing steps during checkout.', cartSummary: { itemCount: cart.lineItems?.length || 0, hasShippingAddress: !!cart.shippingAddress, hasShippingMethod: !!(cart.shippingMethods && cart.shippingMethods.length > 0), hasEmail: !!cart.email, total: cart.total || '$0.00' } }, null, 2) }
        ],
      }
    };
  }

  if (name === 'validateCartForCheckout') {
    const { storeId, cartId } = args;

    const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);
    const cart = await adapter.getCartRaw({
      store,
      cartId,
      cookie,
      ctoken,
      cartProof: cartProofFor(storeId, cartId),
    });

    const issues: string[] = [];
    let isReady = true;

    if (!cart) {
      return { jsonrpc: '2.0', result: { content: [{ type: 'text', text: JSON.stringify({ isReady: false, error: 'Cart not found', cartId }, null, 2) }] } };
    }

    const isRestaurantStore = store.platform === 'openfront-restaurant';
    if (isRestaurantStore) {
      issues.push(...getRestaurantCheckoutIssues(cart).map(restaurantCheckoutIssueMessage));
      isReady = issues.length === 0;
    } else {
      if (!cart.lineItems || cart.lineItems.length === 0) { issues.push('Add products to the cart'); isReady = false; }
      if (!cart.shippingAddress) { issues.push('No shipping address set - add a shipping address in the cart'); isReady = false; }
      if (!cart.shippingMethods || cart.shippingMethods.length === 0) { issues.push('Choose a shipping method or call setShippingMethod'); isReady = false; }
    }

    return {
      jsonrpc: '2.0',
      result: {
        content: [{ type: 'text', text: JSON.stringify({ isReady, issues: issues.length > 0 ? issues : undefined, message: isReady ? 'Cart is ready for payment' : `Cart is not ready for checkout. ${issues.join('. ')}.`, cart: { hasItems: cart.lineItems?.length > 0, hasAddress: !!cart.shippingAddress, hasShippingMethod: !!(cart.shippingMethods && cart.shippingMethods.length > 0), subtotal: cart.subtotal } }, null, 2) }],
      }
    };
  }

  if (name === 'initiatePaymentSession') {
    const { storeId, cartId, paymentProvider } = args;

    const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);

    // Fetch cart and validate readiness
    const cartProof = cartProofFor(storeId, cartId);
    const cart = await adapter.getCartRaw({ store, cartId, cookie, ctoken, cartProof });
    const isRestaurantStore = store.platform === 'openfront-restaurant';
    if (!cart || (!isRestaurantStore && !cart.region?.id)) {
      throw new Error('Cart or region not found');
    }

    const validationIssues: string[] = isRestaurantStore
      ? getRestaurantCheckoutIssues(cart).map(restaurantCheckoutIssueMessage)
      : [];
    if (!isRestaurantStore && (!cart.lineItems || cart.lineItems.length === 0)) validationIssues.push('Add products to the cart');
    if (!isRestaurantStore && !cart.shippingAddress) validationIssues.push('Add a shipping address first');
    if (!isRestaurantStore && (!cart.shippingMethods || cart.shippingMethods.length === 0)) validationIssues.push('Choose a shipping method');

    if (validationIssues.length > 0) {
      if (isRestaurantStore) {
        return {
          jsonrpc: '2.0',
          result: {
            content: [{
              type: 'text',
              text: JSON.stringify({
                error: 'Restaurant cart is not ready for payment',
                issues: validationIssues,
                storeId,
                cartId,
              }, null, 2),
            }],
          }
        };
      }

      // Return an error UI for the legacy retail payment flow.
      const errorHTML = await errorCardHtml({ title: 'Cart not ready for payment', message: 'Finish these steps first.', issues: validationIssues.map(String), action: validationIssues.some((i) => /shipping address/i.test(i)) ? { label: 'Add shipping address', storeId, cartId, tab: 'address' } : undefined });

      const errorResource = createUIResource({
        uri: `ui://marketplace/payment-error?cart=${encodeURIComponent(cartId)}&store=${encodeURIComponent(storeId)}`,
        content: { type: 'rawHtml', htmlString: errorHTML },
        encoding: 'text',
      });

      return {
        jsonrpc: '2.0',
        result: { content: [errorResource] }
      };
    }



    // Reuse existing selected session if it matches provider
    const existingSessions = cart.paymentCollection?.paymentSessions || [];
    const matchedExisting = existingSessions.find((s: any) => s.isSelected && (s.paymentProvider?.code?.toLowerCase().includes(paymentProvider.toLowerCase()) || s.paymentProvider?.name?.toLowerCase().includes(paymentProvider.toLowerCase())) && s.status !== 'error');
    if (matchedExisting) {
      const storeInfo = await adapter.getStoreInfo({ store, cookie, ctoken });
      const providerConfig = storeInfo?.paymentProviders?.find?.((p: any) => p.provider === paymentProvider);
      const amountInCents = matchedExisting.amount || cart.rawTotal || 0;
      return {
        jsonrpc: '2.0',
        result: { content: [{ type: 'text', text: JSON.stringify({
          paymentProvider,
          paymentSession: { id: matchedExisting.id, data: matchedExisting.data, amount: amountInCents },
          cart,
          publishableKey: providerConfig?.publishableKey,
          storeId,
          message: `Payment session ready for ${paymentProvider}`,
          __clientAction: { type: 'renderPaymentUI', paymentProvider, cartId }
        }, null, 2) }] }
      };
    }

    // Initiate new session via adapter (adapter will resolve provider code)
    const session = await adapter.initiatePaymentSession({
      store,
      cartId,
      paymentProviderCodeOrName: paymentProvider,
      cookie,
      ctoken,
      cartProof,
    });
    if (!session) throw new Error('Failed to initiate payment session');

    const storeInfo = await adapter.getStoreInfo({ store, cookie, ctoken });
    const providerConfig = storeInfo?.paymentProviders?.find?.((p: any) => p.provider === paymentProvider);

    return {
      jsonrpc: '2.0',
      result: { content: [{ type: 'text', text: JSON.stringify({
        paymentProvider,
        paymentSession: { id: session.id, data: session.data, amount: session.amount },
        cart,
        publishableKey: providerConfig?.publishableKey,
        storeId,
        message: `Payment session initiated for ${paymentProvider}`,
        __clientAction: { type: 'renderPaymentUI', paymentProvider, cartId }
      }, null, 2) }] }
    };
  }

  // END OF initiatePaymentSession

  if (name === 'completeCart') {
    const { storeId, cartId, paymentSessionId } = args;

    const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);
    const order = await adapter.completeCart({
      store,
      cartId,
      paymentSessionId,
      cookie,
      ctoken,
      cartProof: cartProofFor(storeId, cartId),
    });

    if (!order) {
      throw new Error('Failed to complete cart');
    }

    const secretKeyParam = order.secretKey ? `?secretKey=${order.secretKey}` : '';
    let redirectUrl: string;
    if (store.platform === 'openfront-restaurant') {
      redirectUrl = `${store.baseUrl}/order/confirmed/${order.id}${secretKeyParam}`;
    } else {
      const countryCode = order.shippingAddress?.country?.iso2?.toLowerCase();
      if (!countryCode) {
        throw new Error('No country code found in completed order');
      }
      redirectUrl = `${store.baseUrl}/${countryCode}/order/confirmed/${order.id}${secretKeyParam}`;
    }

    dataHasChanged.value = true;
    // The receipt in the chat names the store and the store's own order number.
    const storeName = String((await adapter.getStoreInfo({ store, cookie, ctoken }).catch(() => null))?.name || new URL(store.baseUrl).hostname).trim();
    const orderNumber = order.displayId ?? order.orderNumber ?? null;

    return {
      jsonrpc: '2.0',
      result: {
        content: [{
          type: 'text',
          text: JSON.stringify({
            success: true,
            orderId: order.id,
            orderNumber,
            storeName,
            redirectUrl,
            message: '✅ Order placed successfully!',
            clearCartId: true,
            storeId,
            order: {
              id: order.id,
              status: order.status,
              total: order.total,
              secretKey: order.secretKey
            }
          }, null, 2),
        }],
      }
    };
  }

  if (name === 'authenticateUser') {
    const { storeId, email, password, cartId, addressData } = args;

    try {
      const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);
      const auth = await adapter.authenticateUser({ store, email, password });
      const { sessionToken, user } = auth;

      let finalCartId = user.activeCartId;
      if (cartId && cartId !== user.activeCartId) {
        try {
          await adapter.connectCartToUser({
            store,
            cartId,
            userId: user.id,
            email: user.email,
            cookie,
            ctoken,
            cartProof: cartProofFor(storeId, cartId),
          });
          finalCartId = cartId;
        } catch (connectError: any) {
          console.error('[authenticateUser] Source cart association unavailable', {
            storeId,
            errorName: connectError instanceof Error ? connectError.name : 'UnknownError',
          });
        }
      }

      const clientAction = {
        type: 'saveSessionToken',
        storeId,
        sessionToken,
        email: user.email,
        userId: user.id,
        activeCartId: finalCartId,
      };
      const responseData: any = {
        message: `✅ Successfully logged in as ${user.email}! Your session has been saved.`,
        userId: user.id,
        email: user.email,
        activeCartId: finalCartId,
        storeId,
      };

      if (addressData && addressData.firstName && addressData.address1) {
        responseData.pendingAddressData = addressData;
      }

      return {
        jsonrpc: '2.0',
        result: {
          content: [{
            type: 'text',
            text: JSON.stringify(responseData, null, 2)
          }],
          _meta: marketplaceClientMeta(clientAction),
        }
      };
    } catch {
      return {
        jsonrpc: '2.0',
        result: {
          content: [{
            type: 'text',
            text: 'Login failed. Check the email and password and try again.'
          }]
        }
      };
    }
  }

  if (name === 'loginUser') {
    const { storeId, email, message, cartId, addressData } = args;

    const { store, adapter } = await resolveAdapter(storeId, customMarketplaceConfig);

    // Generate HTML using adapter UI method if available
    let htmlContent: string;
    if (adapter.generateLoginUI) {
      htmlContent = await adapter.generateLoginUI({
        store,
        storeId,
        email,
        message,
        cartId,
        addressData
      });
    } else {
      throw new Error('Login UI generation not supported for this platform');
    }

    const uiResource = createUIResource({
      uri: `ui://marketplace/login?store=${encodeURIComponent(storeId)}${cartId ? `&cart=${encodeURIComponent(cartId)}` : ''}`,
      content: { type: 'rawHtml', htmlString: htmlContent },
      encoding: 'text',
    });

    return {
      jsonrpc: '2.0',
      result: {
        content: [uiResource],
      }
    };
  }

  throw new Error(`Cart tool ${name} not found`);
}