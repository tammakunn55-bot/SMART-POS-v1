// สองอุปกรณ์ ใช้ sync-engine + repository ตัวจริง กับเซิร์ฟเวอร์จำลองในหน่วยความจำ
import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

Object.defineProperty(globalThis, 'navigator', { value:{ onLine:true }, configurable:true });
let tick = 0;
const stamp = () => new Date(Date.UTC(2026, 0, 1) + (++tick) * 600000).toISOString();

function makeServer() {
  const db = Object.fromEntries(['categories','products','product_variants','product_fractions','product_categories','product_deletions','product_groups','product_group_items','customers','suppliers'].map(n => [n, []]));
  const from = table => ({
    upsert: async rows => {
      for (const row of rows) {
        const old = db[table].find(r => r.id === row.id);
        if (old) Object.assign(old, row, { updated_at:stamp() });
        else db[table].push({ is_active:true, stock_quantity:0, cost_price:0, debt:0, ...row, updated_at:stamp() });
      }
      return { error:null };
    },
    select: () => {
      let rows = [...db[table]], range = null;
      const q = {
        in:(c, v) => { rows = rows.filter(r => v.includes(r[c])); return q; },
        gte:(c, v) => { rows = rows.filter(r => r[c] >= v); return q; },
        order:() => q, range:(a, b) => { range = [a, b]; return q; },
        then:(ok, no) => Promise.resolve({ data:structuredClone(range ? rows.slice(range[0], range[1] + 1) : rows), count:rows.length, error:null }).then(ok, no)
      };
      return q;
    }
  });
  const rpc = async (name, a) => {
    if (name === 'replace_product_groups') {
      db.product_groups = a.p_groups.map(g => ({ id:g.id, name:g.name, cover_image:g.cover_image }));
      db.product_group_items = a.p_groups.flatMap(g => g.product_ids.map(product_id => ({ group_id:g.id, product_id })));
    }
    if (name === 'replace_product_fractions') db.product_fractions = [...db.product_fractions.filter(f => !a.p_variant_ids.includes(f.variant_id)), ...a.p_fractions];
    return { data:{}, error:null };
  };
  return { db, client:{ from, rpc } };
}

async function makeDevice(server) {
  const root = await mkdtemp(join(tmpdir(), 'pos-device-'));
  await cp(fileURLToPath(new URL('../src', import.meta.url)), root, { recursive:true });
  await writeFile(join(root, 'package.json'), '{"type":"module"}');
  const id = root, store = new Map();
  globalThis.queues ||= {}; globalThis.queues[id] = []; globalThis.server = server;
  await writeFile(join(root, 'data/supabase.js'), 'export const getSupabase = async () => globalThis.server.client;');
  await writeFile(join(root, 'data/idb.js'), `const q = () => globalThis.queues[${JSON.stringify(id)}];
export const TABLES = { products:'id', customers:'id', categories:'id', suppliers:'id' };
export const queueList = async () => [...q()]; export const queueAdd = async x => x; export const queueUpdate = async () => {};
export const queueDelete = async () => {}; export const idbWrite = async () => {}; export const stateGet = async () => null;
export const stateDelete = async () => {}; export const readAllLocal = async () => ({ meta:{} });`);
  const load = path => import(pathToFileURL(join(root, path)));
  const repo = await load('data/repository.js'), sync = await load('services/sync-engine.js'), groups = await load('services/group-store.js');
  const use = () => { globalThis.localStorage = { getItem:k => store.get(k) ?? null, setItem:(k, v) => store.set(k, String(v)), removeItem:k => store.delete(k) }; };
  const state = repo.getState();
  return {
    state, groups, use,
    push:async () => { use(); await sync.flushSync(); },
    pull:async () => { use(); await repo.pullMasterData(); },
    edit:(change, i = 0) => { const p = state.products[i]; change(p); p.dirty = true; }
  };
}

async function twoDevices() {
  const server = makeServer();
  server.db.products.push({ id:'p1', name:'ท่อ', sku:'A', min_stock_alert:0, is_active:true, updated_at:stamp() });
  server.db.product_variants.push({ id:'v1', product_id:'p1', variant_name:'ปกติ', price:10, cost_price:5, stock_quantity:9, stock_seeded:true, is_active:true, updated_at:stamp() });
  server.db.product_fractions.push({ id:'f1', variant_id:'v1', fraction_name:'ครึ่ง', quantity_ratio:2, price:6 });
  server.db.customers.push({ id:'c1', name:'ลูกค้า', phone:'1', credit_limit:100, debt:0, debt_seeded:true, is_active:true, updated_at:stamp() });
  server.db.product_groups.push({ id:'g1', name:'กลุ่มท่อ', cover_image:null });
  server.db.product_group_items.push({ group_id:'g1', product_id:'p1' });
  const a = await makeDevice(server), b = await makeDevice(server);
  await a.pull(); await b.pull();
  return { server, a, b };
}

test('a device with empty or stale groups cannot wipe the server groups', async () => {
  const { server, a } = await twoDevices();
  a.use(); a.groups.clearGroups();
  await a.push();
  assert.equal(server.db.product_groups.length, 1);
});

test('group edits from two devices are merged, and devices keep receiving updates', async () => {
  const { server, a, b } = await twoDevices();
  for (const [device, id] of [[a, 'ga'], [b, 'gb']]) {
    device.use();
    device.groups.writeGroups([...device.groups.readGroups(), { id, name:id, imageUrl:'', productIds:[] }], { dirty:true });
  }
  await a.push(); await b.push();
  assert.deepEqual(server.db.product_groups.map(g => g.id).sort(), ['g1','ga','gb']);
  await a.pull(); a.use();
  assert.equal(a.groups.readGroups().length, 3);
  assert.equal(a.groups.groupsDirty(), false);
});

test('a stale edit becomes a conflict instead of overwriting newer data', async () => {
  const { server, a, b } = await twoDevices();
  a.edit(p => { p.variants[0].price = 12; }); await a.push();
  b.edit(p => { p.variants[0].price = 11; }); await b.push();
  assert.equal(server.db.product_variants[0].price, 12);
  assert.ok(b.state.products[0].syncConflict);
});

test('a sale elsewhere (stock only) does not create a false conflict', async () => {
  const { server, a } = await twoDevices();
  Object.assign(server.db.product_variants[0], { stock_quantity:3, updated_at:stamp() });
  a.edit(p => { p.name = 'ท่อ PVC'; }); await a.push();
  assert.equal(server.db.products[0].name, 'ท่อ PVC');
  assert.equal(server.db.product_variants[0].stock_quantity, 3);
  assert.ok(!a.state.products[0].syncConflict);
});

test('consecutive edits on one device are all sent', async () => {
  const { server, a } = await twoDevices();
  for (const price of [20, 30]) { a.edit(p => { p.variants[0].price = price; }); await a.push(); await a.pull(); }
  assert.equal(server.db.product_variants[0].price, 30);
});

test('a removed fraction is removed on the server', async () => {
  const { server, a } = await twoDevices();
  a.edit(p => { p.variants[0].fractions = []; }); await a.push();
  assert.equal(server.db.product_fractions.length, 0);
});

test('customer edits on different fields are merged and debt follows the server', async () => {
  const { server, a, b } = await twoDevices();
  a.state.customers[0].creditLimit = 500; a.state.customers[0].dirty = true; await a.push();
  Object.assign(server.db.customers[0], { debt:40, updated_at:stamp() });
  b.state.customers[0].phone = '2'; b.state.customers[0].dirty = true; await b.push();
  assert.equal(server.db.customers[0].credit_limit, 500);
  assert.equal(server.db.customers[0].phone, '2');
  assert.equal(server.db.customers[0].debt, 40);
  await b.pull();
  assert.equal(b.state.customers[0].debt, 40);
});

test('stale device cannot overwrite a different product field changed on another device', async () => {
  const { server, a, b } = await twoDevices();
  a.edit(p => { p.name = 'สินค้าแก้จากเครื่อง A'; });
  await a.push();
  b.edit(p => { p.variants[0].price = 45; });
  await b.push();
  assert.equal(server.db.products[0].name, 'สินค้าแก้จากเครื่อง A');
  assert.equal(server.db.product_variants[0].price, 10);
  assert.ok(b.state.products[0].syncConflict);
});
