import assert from 'node:assert/strict';
import test from 'node:test';
import { sourceTimeoutFor } from '../app/api/mcp-transport/tools/utils.ts';

test('payment calls to a store get longer than ordinary calls', () => {
  assert.equal(sourceTimeoutFor('query GetCart($id: ID!) { cart(id: $id) { id } }'), 8_000);
  assert.equal(sourceTimeoutFor('mutation InitiatePaymentSession($cartId: ID!) { x }'), 20_000);
  assert.equal(sourceTimeoutFor('mutation CompleteActiveCart($cartId: ID!) { x }'), 20_000);
  assert.equal(sourceTimeoutFor('mutation MarketplaceCompleteRestaurantCart($cartId: ID!) { x }'), 20_000);
  assert.equal(sourceTimeoutFor('{ __typename }'), 8_000);
});
