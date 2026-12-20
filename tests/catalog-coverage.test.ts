import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as discovery from '../lib/marketplace-discovery.ts';

// Exercise the real handler, filters and resource wrapper without loading a store or chat client.
const ts = createRequire(import.meta.url)('typescript');
const source = (name: string) => readFileSync('app/api/mcp-transport/tools/' + name + '.ts', 'utf8');
function compile(text: string, imports: Record<string, unknown>) {
  const result = ts.transpileModule(text, { reportDiagnostics: true, compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } });
  assert.deepEqual(result.diagnostics, []);
  const exports: any = {};
  Function('exports', 'require', 'console', result.outputText)(exports, (name: string) => {
    assert.ok(Object.hasOwn(imports, name), name); return imports[name];
  }, { error() {} });
  return exports;
}
const utils = source('utils');
const wrapper = utils.indexOf('export function createUIResource');
assert.ok(wrapper > 0);
const resources = compile(utils.slice(wrapper), {});
const failure = () => { throw new Error('private source diagnostic'); };
async function search(ids: string[], args: Record<string, unknown> = {}, restaurant = false) {
  const name = restaurant ? 'discoverRestaurantMenus' : 'discoverProducts';
  const platform = discovery.discoveryPlatformForTool(name);
  const calls: number[] = [];
  const tools = compile(source('product-tools'), {
    './utils': resources,
    '../../../../mcp-ui/server/shell': { renderMcpCard: async (card: unknown) => JSON.stringify(card) },
    '../../../../mcp-ui/server/cards': { storeMark: () => '' },
    '../../../../mcp-ui/server/slim': { slimProduct: (p: unknown) => p },
    '@/lib/marketplace-discovery': discovery,
    '../types/store-config': { parseStoreConfigs: () => ids.map(id => ({ id, platform })) },
    '../adapters': { getPlatformAdapter: async ({ id }: { id: string }) => ({
      getStoreInfo: async () => id === 'offline' ? failure() : { name: id },
      getAvailableCountries: async () => [{ code: 'us', currency: 'USD' }],
      searchProducts: async ({ skip, limit }: { skip: number; limit: number }) => {
        calls.push(skip);
        if (id === 'broken' || (id === 'late' && skip)) failure();
        if (id === 'match') return [{ title: 'Mug' }];
        if (id === 'empty') return [];
        return Array.from({ length: id === 'short' && skip === 950 ? limit - 1 : limit }, (_, index) =>
          ({ title: id === 'one' && !skip && !index ? 'Mug' : 'Shirt' }));
      },
    }) },
  });
  const { result } = await tools.handleProductTools(name, args, '');
  assert.ok(!JSON.stringify(result).includes('private source diagnostic'));
  const cards = result.content.filter((c: any) => c.type === 'resource').map((c: any) => JSON.parse(c.resource.text));
  const info = result.content.find((c: any) => c.type === 'text');
  return { cards, info: info && JSON.parse(info.text), calls };
}
for (const restaurant of [false, true]) {
  for (const id of ['offline', 'broken', 'late']) test((restaurant ? 'menu' : 'retail') + ': ' + id + ' is not an empty catalog', async () => {
    const { cards, info } = await search([id], { query: 'mug' }, restaurant);
    assert.equal(cards.length, 1); assert.equal(cards[0].data.title, 'Search incomplete');
    assert.equal(info.incomplete, true); assert.match(info.message, /could not be loaded/);
    assert.equal(info.vertical, restaurant ? 'restaurant' : 'retail');
  });
}
test('partial results keep the good catalog and disclose the failed one', async () => {
  const { cards, info } = await search(['broken', 'match']);
  assert.equal(cards[0].kind, 'discover'); assert.equal(cards[0].data.stores[0].storeId, 'match');
  assert.equal(cards[1].data.title, 'Search incomplete'); assert.equal(info.incomplete, true);
});
test('unselected failure and filtered countries are not outages', async () => {
  const ok = await search(['offline', 'match'], { storeIds: ['match'] });
  assert.equal(ok.cards.length, 1); assert.equal(ok.cards[0].kind, 'discover');
  const filtered = await search(['broken'], { countryCode: 'ca' });
  assert.equal(filtered.cards[0].data.title, 'No results'); assert.deepEqual(filtered.calls, []);
});
test('successful empty and no admitted stores stay distinct', async () => {
  assert.equal((await search(['empty'])).cards[0].data.title, 'No results');
  assert.equal((await search([])).cards[0].data.title, 'No stores available');
});
for (const id of ['full', 'one']) test('bounded search: ' + id + ' final page is not proof of exhaustion', async () => {
  const { calls, cards, info } = await search([id], { query: 'mug' });
  assert.equal(calls.length, 20); assert.equal(calls.at(-1), 950);
  assert.equal(cards.at(-1).data.title, 'Search incomplete'); assert.match(info.message, /1,000/);
  if (id === 'one') assert.equal(cards[0].data.stores[0].products.length, 1);
});
test('short final page or requested match count does not trigger truncation warning', async () => {
  const short = await search(['short'], { query: 'mug' });
  assert.equal(short.cards[0].data.title, 'No results'); assert.equal(short.calls.length, 20);
  const enough = await search(['one'], { query: 'mug', limit: 1 });
  assert.equal(enough.cards.length, 1); assert.equal(enough.cards[0].kind, 'discover'); assert.deepEqual(enough.calls, [0]);
});
