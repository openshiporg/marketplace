import assert from 'node:assert/strict';
import test from 'node:test';
import { directDiscoveryRequestForUserText, productMatchesDiscoveryQuery } from '../lib/marketplace-discovery.ts';

// When the assistant cannot answer, a typed message is turned into a store search without a model.
test('a typed product search becomes a keyword search of the shops', () => {
  const request = directDiscoveryRequestForUserText('Find me a t-shirt under $50');
  assert.equal(request?.toolName, 'discoverProducts');
  assert.deepEqual(request?.input, { query: 't-shirt' });
  assert.equal(productMatchesDiscoveryQuery({ title: 'Penrose Triangle T-Shirt' }, request?.input.query), true);
});

test('restaurant messages search menus, and a named dish is the keyword', () => {
  assert.deepEqual(directDiscoveryRequestForUserText('Show me restaurant menus I can order from')?.input, {});
  const burger = directDiscoveryRequestForUserText('I want a burger for dinner');
  assert.equal(burger?.toolName, 'discoverRestaurantMenus');
  assert.deepEqual(burger?.input, { query: 'burger' });
});

test('an item the router does not know still searches the shops', () => {
  const request = directDiscoveryRequestForUserText('do you have a mug?');
  assert.equal(request?.toolName, 'discoverProducts');
  assert.deepEqual(request?.input, { query: 'mug' });
});

test('cart, payment and account messages are not turned into a search', () => {
  for (const text of ['pay for my cart', 'change my shipping address', 'sign in', 'what is your return policy', '', 'hello']) {
    assert.equal(directDiscoveryRequestForUserText(text), null, text);
  }
});
