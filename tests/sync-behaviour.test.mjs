import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { verifyPin } from '../src/features/pin.js';
import { hashOwnerPin } from '../src/data/supabase.js';
import { productDef } from '../src/services/merge.js';

// โหลด sync-engine ตัวจริง โดยแทนฐานข้อมูลและ IndexedDB ด้วยของจำลอง
const root = await mkdtemp(join(tmpdir(), 'pos-sync-'));
await mkdir(join(root, 'services')); await mkdir(join(root, 'data'));
for (const name of ['sync-engine.js', 'sync-policy.js', 'merge.js', 'group-store.js']) await copyFile(fileURLToPath(new URL(`../src/services/${name}`, import.meta.url)), join(root, 'services', name));
await writeFile(join(root, 'package.json'), '{"type":"module"}');
await writeFile(join(root, 'data/supabase.js'), 'export const getSupabase = async () => globalThis.fake.client;');
await writeFile(join(root, 'data/repository.js'), 'export const getState = () => globalThis.fake.state; export const saveState = async () => {};');
await writeFile(join(root, 'data/idb.js'), `export const queueList = async () => [...globalThis.fake.queue];
export const queueAdd = async x => x; export const queueUpdate = async () => {};
export const queueDelete = async id => { globalThis.fake.queue = globalThis.fake.queue.filter(x => x.id !== id); };`);
globalThis.localStorage = { getItem:() => null, setItem() {}, removeItem() {} };
Object.defineProperty(globalThis, 'navigator', { value:{ onLine:true }, configurable:true });
const { flushSync } = await import(pathToFileURL(join(root, 'services/sync-engine.js')));

function setup({ products = 0, failTable = null, paused = false, queue = [], serverRows = {} } = {}) {
  const calls = [];
  const client = {
    from: table => ({
      upsert: rows => {
        calls.push({ table, size:rows.length });
        const result = { data:rows.map(r => ({ id:r.id, updated_at:'t1' })), error: table === failTable ? { message:'bad row' } : null };
        return Object.assign(Promise.resolve(result), { select: async () => result });
      },
      select: () => {
        let column = 'id', ids = [];
        const query = {
          in: (name, values) => { column = name; ids = values; return query; },
          order:() => query,
          range:() => query,
          then: (resolve, reject) => {
            calls.push({ table, size:ids.length });
            const rows = serverRows[table];
            const data = rows
              ? rows.filter(row => ids.includes(row[column]))
              : ids.map(id => ({ id, updated_at:'t2' }));
            return Promise.resolve({ data, error:null }).then(resolve, reject);
          }
        };
        return query;
      }
    }),
    rpc: async name => { calls.push({ rpc:name }); return { data:{}, error:null }; }
  };
  const state = {
    syncPaused:paused, categories:failTable === 'categories' ? [{ id:'c', name:'x', dirty:true }] : [], customers:[], suppliers:[],
    products:Array.from({ length:products }, (_, i) => ({ id:`p${i}`, name:`n${i}`, dirty:true, categoryIds:[], variants:[{ id:`v${i}`, stockSeeded:true, fractions:[] }] })),
    bills:[], cashEntries:[], salesHistory:[], pendingReturns:[], purchaseHistory:[], payables:[]
  };
  globalThis.fake = { client, state, queue, serverRows };
  return { calls, state };
}

test('2,000 products are synced in requests of at most 100 rows', async () => {
  const { calls, state } = setup({ products:2000 });
  await flushSync();
  assert.ok(Math.max(...calls.filter(c => c.size).map(c => c.size)) <= 100);
  assert.ok(state.products.every(p => !p.dirty && p.serverUpdatedAt === 't2'));
});

test('master sync snapshots do not read device-local product images', async () => {
  const { state } = setup({ products:1 });
  Object.defineProperty(state.products[0], 'imageLocalData', {
    get() { throw new Error('device-local image must not be copied into a sync snapshot'); }
  });

  await flushSync();

  assert.equal(state.products[0].dirty, false);
});

test('known product sync groups remote child rows without creating false conflicts', async () => {
  const product = {
    id:'p1', name:'สินค้า', code:'SKU-1', minStockAlert:0, active:true, tags:['ขายดี'], categoryIds:['c1'],
    serverSynced:true, dirty:true,
    variants:[{
      id:'v1', name:'ปกติ', barcode:'B-1', sku:'', price:20, costPrice:10, stock:8, stockSeeded:true, active:true,
      fractions:[{ id:'f1', name:'ครึ่ง', ratio:2, price:12, barcode:'F-1' }]
    }]
  };
  product.syncBase = productDef(product);
  const serverRows = {
    products:[{ id:'p1', sku:'SKU-1', name:'สินค้า', min_stock_alert:0, is_active:true, tags:['ขายดี'], updated_at:'t1' }],
    product_variants:[{ id:'v1', product_id:'p1', variant_name:'ปกติ', barcode:'B-1', sku:null, price:20, cost_price:10, stock_quantity:8, stock_seeded:true, is_active:true, updated_at:'t1' }],
    product_categories:[{ product_id:'p1', category_id:'c1' }],
    product_fractions:[{ id:'f1', variant_id:'v1', fraction_name:'ครึ่ง', quantity_ratio:2, price:12, barcode:'F-1' }]
  };
  const { state } = setup({ serverRows });
  state.products.push(product);

  await flushSync();

  assert.equal(product.dirty, false);
  assert.equal(product.syncConflict, undefined);
});

test('a bad category does not block products or queued sales', async () => {
  const { state } = setup({ products:3, failTable:'categories', queue:[{ id:'q1', type:'sale', args:{} }] });
  await assert.rejects(flushSync(), /หมวดหมู่/);
  assert.ok(state.products.every(p => !p.dirty));
  assert.equal(globalThis.fake.queue.length, 0);
});

test('nothing is sent while sync is paused after a restore', async () => {
  const { calls } = setup({ products:3, paused:true });
  await flushSync();
  assert.equal(calls.length, 0);
});

test('owner PIN is verified against the stored hash', async () => {
  const stored = await hashOwnerPin('246810');
  assert.equal(await verifyPin('246810', stored), true);
  assert.equal(await verifyPin('000000', stored), false);
  assert.equal(await verifyPin('246810', ''), false);
});
