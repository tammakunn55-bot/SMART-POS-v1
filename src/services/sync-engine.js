// จัดการคิวซิงก์ข้อมูลธุรกิจ (รูปสินค้าเก็บใน IndexedDB ของแต่ละอุปกรณ์เท่านั้น)
import { getSupabase } from '../data/supabase.js';
import { getState, saveState } from '../data/repository.js';
import { queueAdd, queueDelete, queueList, queueUpdate } from '../data/idb.js';
import { FIELDS, mergeFields, mergeGroups, pick, productConflict, productDef, productUnchanged } from './merge.js';
import { groupsDirty, groupsFromRows, readGroupBase, readGroups, writeGroups } from './group-store.js';
import { describeSyncError, getSyncRetryDelay, isRetryableSyncError } from './sync-policy.js';

let running = false;
let again = false;
let lastError = '';
const pauseWaiters = [];
const SYNC_CHUNK_SIZE = 100;
const CIRCUIT_THRESHOLD = 5;
const CIRCUIT_COOLDOWN_MS = 180000;
let consecutiveTransientFailures = 0;
let circuitUntil = 0;
let retryTimer = null;

function scheduleRetry(delayMs) {
  if (retryTimer) clearTimeout(retryTimer);
  if (!Number.isFinite(delayMs) || delayMs < 0) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (navigator.onLine && !getState().syncPaused) flushSync().catch(() => {});
  }, delayMs);
}

export async function enqueueOperation(operation) { return queueAdd(operation); }

const one = row => (row ? [row] : []);
const groupBy = (rows, key) => {
  const grouped = new Map();
  for (const row of rows) {
    const value = row[key];
    if (!grouped.has(value)) grouped.set(value, []);
    grouped.get(value).push(row);
  }
  return grouped;
};

async function upsertChunks(client, table, rows, conflict = 'id') {
  for (let i = 0; i < rows.length; i += SYNC_CHUNK_SIZE) {
    const { error } = await client.from(table).upsert(rows.slice(i, i + SYNC_CHUNK_SIZE), { onConflict: conflict });
    if (error) throw error;
  }
}

async function fetchUpdatedAt(client, table, ids) {
  const versions = new Map();
  for (let i = 0; i < ids.length; i += SYNC_CHUNK_SIZE) {
    const { data, error } = await client.from(table).select('id,updated_at').in('id', ids.slice(i, i + SYNC_CHUNK_SIZE));
    if (error) throw error;
    for (const row of data || []) versions.set(row.id, row.updated_at);
  }
  return versions;
}

async function fetchRows(client, table, column, ids) {
  const rows = [];
  for (let i = 0; i < ids.length; i += 50) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await client.from(table).select('*').in(column, ids.slice(i, i + 50))
        .order(table === 'product_categories' ? 'category_id' : 'id').order(column).range(from, from + 999);
      if (error) throw error;
      rows.push(...(data || []));
      if ((data?.length || 0) < 1000) break;
    }
  }
  return rows;
}

// ตรวจกับเซิร์ฟเวอร์ก่อนส่ง: คืนเฉพาะสินค้าที่ส่งได้โดยไม่ทับการแก้ของเครื่องอื่น
async function checkProducts(client, candidates) {
  const known = candidates.filter(p => p.serverSynced);
  if (!known.length) return candidates;
  const ids = known.map(p => p.id);
  const rows = await fetchRows(client, 'products', 'id', ids);
  const variants = await fetchRows(client, 'product_variants', 'product_id', ids);
  const links = await fetchRows(client, 'product_categories', 'product_id', ids);
  const fractions = variants.length ? await fetchRows(client, 'product_fractions', 'variant_id', variants.map(v => v.id)) : [];
  const byId = new Map(rows.map(r => [r.id, r]));
  const variantsByProduct = groupBy(variants, 'product_id');
  const linksByProduct = groupBy(links, 'product_id');
  const fractionsByVariant = groupBy(fractions, 'variant_id');
  const ready = candidates.filter(p => !p.serverSynced);
  const touched = [];
  for (const local of known) {
    const row = byId.get(local.id);
    if (!row) { local.dirty = false; touched.push(local); continue; } // ถูกลบจากเครื่องอื่น: ไม่สร้างกลับ
    const server = {
      ...local, name: row.name, code: row.sku || '', minStockAlert: Number(row.min_stock_alert || 0), active: row.is_active !== false,
      categoryIds: (linksByProduct.get(row.id) || []).map(l => l.category_id), tags: Array.isArray(row.tags) ? row.tags : [],
      variants: (variantsByProduct.get(row.id) || []).map(v => ({
        id: v.id, name: v.variant_name, barcode: v.barcode || '', sku: v.sku || '', price: Number(v.price), costPrice: Number(v.cost_price),
        active: v.is_active !== false, stock: Number(v.stock_quantity), stockSeeded: !!v.stock_seeded, updatedAt: v.updated_at,
        fractions: (fractionsByVariant.get(v.id) || []).map(f => ({ id: f.id, name: f.fraction_name, ratio: Number(f.quantity_ratio), price: Number(f.price), barcode: f.barcode || '' }))
      })),
      dirty: false, serverUpdatedAt: row.updated_at
    };
    delete server.syncConflict;
    server.syncBase = productDef(server);
    // ข้อมูลจากรุ่นเก่าที่ยังไม่มี base: ใช้เวลาแก้ไขของแถวสินค้าแทน
    const legacyConflict = !local.syncBase && local.serverUpdatedAt && local.serverUpdatedAt !== row.updated_at;
    if (legacyConflict || productConflict(local.syncBase, local, server)) {
      local.syncConflict = { kind: 'product', detectedAt: Date.now(), remoteServerUpdatedAt: row.updated_at, remote: server };
      touched.push(local);
    } else if (productUnchanged(local.syncBase, local)) { local.dirty = false; touched.push(local); }
    else ready.push(local);
  }
  if (touched.length) await saveState({ products: touched, meta: false });
  return ready;
}

// รวมค่าที่แก้ในเครื่องกับค่าล่าสุดบนเซิร์ฟเวอร์ ก่อนส่งหมวดหมู่/ลูกค้า/ผู้จำหน่าย
async function mergeWithServer(client, table, rows, fromRow) {
  const known = rows.filter(r => r.serverSynced);
  if (!known.length) return rows;
  const server = new Map((await fetchRows(client, table, 'id', known.map(r => r.id))).map(r => [r.id, fromRow(r)]));
  return rows.filter(local => {
    if (!local.serverSynced) return true;
    const remote = server.get(local.id);
    if (!remote) { local.dirty = false; return false; }
    Object.assign(local, mergeFields(local.syncBase, local, remote, FIELDS[table]));
    return true;
  });
}

async function syncGroups(client) {
  if (!groupsDirty()) return false; // ไม่ได้แก้ = ไม่ส่ง กันเครื่องที่ข้อมูลเก่า/ว่างไปทับ
  const sent = readGroups();
  const read = async (table, order) => {
    const rows = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await client.from(table).select('*').order(order).range(from, from + 999);
      if (error) throw error;
      rows.push(...(data || []));
      if ((data?.length || 0) < 1000) return rows;
    }
  };
  const remote = groupsFromRows(await read('product_groups', 'id'), await read('product_group_items', 'product_id'));
  const merged = mergeGroups(readGroupBase(), sent, remote);
  const onServer = new Set(remote.flatMap(g => g.productIds));
  for (const p of getState().products) if (p.serverSynced) onServer.add(p.id);
  const waiting = new Set(getState().products.filter(p => !p.serverSynced).map(p => p.id));
  const payload = merged.map(g => ({ id: g.id, name: g.name.trim(), cover_image: g.imageUrl || null, product_ids: g.productIds.filter(id => onServer.has(id)) }));
  const { error } = await client.rpc('replace_product_groups', { p_groups: payload });
  if (error) throw error;
  const pushed = payload.map(g => ({ id: g.id, name: g.name, imageUrl: g.cover_image || '', productIds: g.product_ids }));
  const current = readGroups(); // ผู้ใช้อาจแก้ระหว่างส่ง
  const next = mergeGroups(sent, current, merged);
  const pending = JSON.stringify(current) !== JSON.stringify(sent) || merged.some(g => g.productIds.some(id => waiting.has(id)));
  writeGroups(next, { base: pushed, dirty: pending });
  return true;
}

function snapshotProductForSync(product) {
  return {
    id:product.id, code:product.code, name:product.name, minStockAlert:product.minStockAlert,
    active:product.active, tags:[...(product.tags || [])], categoryIds:[...(product.categoryIds || [])],
    variants:(product.variants || []).map(variant => ({
      id:variant.id, name:variant.name, barcode:variant.barcode, sku:variant.sku, price:variant.price,
      costPrice:variant.costPrice, openingCostPrice:variant.openingCostPrice, stockSeeded:variant.stockSeeded,
      costEdited:variant.costEdited, active:variant.active,
      fractions:(variant.fractions || []).map(fraction => ({
        id:fraction.id, name:fraction.name, ratio:fraction.ratio, price:fraction.price, barcode:fraction.barcode
      }))
    }))
  };
}

// ส่งข้อมูลหลักที่แก้ในเครื่องขึ้นเซิร์ฟเวอร์ แล้วบันทึกเฉพาะแถวที่สถานะเปลี่ยน
// คืนค่า true ถ้ามีการส่งอะไรขึ้นไปจริง
async function syncMasterData(client) {
  const state = getState();
  let sentAny = false;
  let categoryError = null;
  let dirtyCategories = state.categories.filter(c => c.dirty || !c.serverSynced).sort((a, b) => Number(!!a.parentId) - Number(!!b.parentId));
  let dirtyProducts = state.products.filter(p => (p.dirty || !p.serverSynced) && !p.syncConflict);
  let dirtyCustomers = state.customers.filter(c => c.dirty || !c.serverSynced);
  let dirtySuppliers = state.suppliers.filter(s => s.dirty || !s.serverSynced);

  if (dirtyCategories.length) {
    dirtyCategories = await mergeWithServer(client, 'categories', dirtyCategories, r => ({ name: r.name, parentId: r.parent_id, icon: r.icon, color: r.color, displayOrder: r.display_order }));
    const rows = dirtyCategories.map((c, i) => ({ id: c.id, parent_id: c.parentId || null, name: c.name, icon: c.icon || '📁', color: c.color || '#4f46e5', display_order: c.displayOrder ?? i + 1 }));
    try {
      await upsertChunks(client, 'categories', rows);
    } catch (error) {
      categoryError = new Error(`ซิงก์หมวดหมู่ไม่สำเร็จ: ${describeSyncError(error)}`);
    }
    if (!categoryError) {
      for (const category of dirtyCategories) { category.dirty = false; category.serverSynced = true; category.syncBase = pick(category, FIELDS.categories); }
      await saveState({ categories: dirtyCategories, meta: false });
      sentAny = true;
    }
  }
  dirtyProducts = await checkProducts(client, dirtyProducts);
  if (dirtyProducts.length) {
    // ส่ง snapshot คงที่: ถ้าผู้ใช้แก้สินค้าในระหว่างซิงก์ จะไม่ปะปนข้อมูลคนละรุ่นในคำขอเดียว
    const sentSnapshots = new Map(dirtyProducts.map(product => [product, snapshotProductForSync(product)]));
    const sentRevisions = new Map(dirtyProducts.map(product => [product, product.editRev || 0]));
    const products = dirtyProducts.map(product => {
      const snapshot = sentSnapshots.get(product);
      return {
        id:snapshot.id, sku:snapshot.code || null, name:snapshot.name,
        min_stock_alert:Number(snapshot.minStockAlert || 0), is_active:snapshot.active !== false, tags:snapshot.tags || []
      };
    });
    // รูปสินค้าเป็นข้อมูลเฉพาะอุปกรณ์: ไม่ส่งข้อมูลรูปไปยัง Supabase
    await upsertChunks(client, 'products', products);

    // เก็บ timestamp ของแถวแม่ทันทีหลัง upsert เพื่อไม่ตีความการเขียนของเครื่องตัวเองเป็น conflict
    const productIds = dirtyProducts.map(product => product.id);
    const productUpdated = await fetchUpdatedAt(client, 'products', productIds);
    for (const product of dirtyProducts) {
      product.serverSynced = true;
      if (productUpdated.has(product.id)) product.serverUpdatedAt = productUpdated.get(product.id);
    }
    await saveState({ products:dirtyProducts, meta:false });

    // ลบ+ใส่ลิงก์หมวดหมู่ใหม่ใน RPC เดียวต่อชุด; ใช้ snapshot ไม่อ่านค่าที่ผู้ใช้อาจเพิ่งแก้ระหว่างส่ง
    for (let i = 0; i < dirtyProducts.length; i += 100) {
      const chunk = dirtyProducts.slice(i, i + 100);
      const { error: linkError } = await client.rpc('replace_product_links', {
        p_product_ids: chunk.map(product => product.id),
        p_links: chunk.flatMap(product => (sentSnapshots.get(product).categoryIds || []).map(categoryId => ({ product_id:product.id, category_id:categoryId })))
      });
      if (linkError) throw linkError;
    }
    const variants = dirtyProducts.flatMap(product => (sentSnapshots.get(product).variants || []).map(variant => ({
      id:variant.id, product_id:product.id, variant_name:variant.name || 'ปกติ', barcode:variant.barcode || null,
      sku:variant.sku || null, price:Number(variant.price || 0),
      ...(!variant.stockSeeded || variant.costEdited ? { cost_price:Number(variant.stockSeeded ? variant.costPrice : (variant.openingCostPrice ?? variant.costPrice ?? 0)) } : {}),
      is_active:variant.active !== false
    })));
    await upsertChunks(client, 'product_variants', variants.filter(row => 'cost_price' in row));
    await upsertChunks(client, 'product_variants', variants.filter(row => !('cost_price' in row)));

    // เก็บ timestamp ของรุ่นสินค้าทันทีหลัง upsert เช่นกัน
    const variantIds = variants.map(variant => variant.id);
    const variantUpdated = await fetchUpdatedAt(client, 'product_variants', variantIds);
    for (const product of dirtyProducts) for (const variant of product.variants || []) {
      if (variantUpdated.has(variant.id)) variant.updatedAt = variantUpdated.get(variant.id);
    }
    await saveState({ products:dirtyProducts, meta:false });

    const fractions = dirtyProducts.flatMap(product => (sentSnapshots.get(product).variants || []).flatMap(variant => (variant.fractions || []).map(fraction => ({
      id:fraction.id, variant_id:variant.id, fraction_name:fraction.name, quantity_ratio:Number(fraction.ratio), price:Number(fraction.price || 0), barcode:fraction.barcode || null
    }))));
    // แทนที่หน่วยย่อยทั้งชุดของรุ่นที่ส่ง: หน่วยที่ลบในเครื่องจะถูกลบบนเซิร์ฟเวอร์ด้วย
    for (let i = 0; i < variantIds.length; i += 100) {
      const chunk = variantIds.slice(i, i + 100), wanted = new Set(chunk);
      const { error: fractionError } = await client.rpc('replace_product_fractions', { p_variant_ids: chunk, p_fractions: fractions.filter(f => wanted.has(f.variant_id)) });
      if (fractionError) throw fractionError;
    }

    for (const product of dirtyProducts) {
      product.dirty = (product.editRev || 0) !== sentRevisions.get(product);
      product.serverSynced = true;
      // ไม่แก้ imageUrl/imageLocalData ที่อยู่ในเครื่อง และไม่เก็บ URL รูปจากเซิร์ฟเวอร์
      product.imageRemoteUrl = '';
      product.syncBase = productDef(sentSnapshots.get(product));
      if (!product.dirty) for (const variant of product.variants || []) delete variant.costEdited;
    }
    await saveState({ products:dirtyProducts, meta:false });
    sentAny = true;
  }
  if (dirtyCustomers.length) {
    dirtyCustomers = await mergeWithServer(client, 'customers', dirtyCustomers, r => ({ name: r.name, phone: r.phone || '', address: r.address || '', creditLimit: Number(r.credit_limit), active: r.is_active !== false }));
    await upsertChunks(client, 'customers', dirtyCustomers.map(c => ({ id: c.id, name: c.name, phone: c.phone || null, address: c.address || null, credit_limit: Number(c.creditLimit || 0), is_active: c.active !== false })));
    for (const customer of dirtyCustomers) { customer.dirty = false; customer.serverSynced = true; customer.syncBase = pick(customer, FIELDS.customers); }
    await saveState({ customers: dirtyCustomers, meta: false });
    sentAny = true;
  }
  const unseededCustomers = state.customers.filter(customer => !customer.debtSeeded);
  if (unseededCustomers.length) {
    const { error } = await client.rpc('seed_customer_debt', { p_items: unseededCustomers.map(customer => ({ customer_id: customer.id, debt: Number(customer.openingDebt ?? customer.debt ?? 0) })) });
    if (error) throw error;
    for (const customer of unseededCustomers) customer.debtSeeded = true;
    await saveState({ customers: unseededCustomers, meta: false });
    sentAny = true;
  }
  if (dirtySuppliers.length) {
    dirtySuppliers = await mergeWithServer(client, 'suppliers', dirtySuppliers, r => ({ name: r.name, phone: r.phone || '', address: r.address || '' }));
    await upsertChunks(client, 'suppliers', dirtySuppliers.map(s => ({ id: s.id, name: s.name, phone: s.phone || null, address: s.address || null })));
    for (const supplier of dirtySuppliers) { supplier.dirty = false; supplier.serverSynced = true; supplier.syncBase = pick(supplier, FIELDS.suppliers); }
    await saveState({ suppliers: dirtySuppliers, meta: false });
    sentAny = true;
  }

  const seedProducts = state.products.filter(p => (p.variants || []).some(v => !v.stockSeeded));
  if (seedProducts.length) {
    const stockSeeds = seedProducts.flatMap(p => (p.variants || []).filter(v => !v.stockSeeded).map(v => ({ variant_id: v.id, stock: Number(v.openingStock ?? v.stock ?? 0) })));
    for (let i = 0; i < stockSeeds.length; i += 500) {
      const { error } = await client.rpc('seed_variant_stock', { p_items: stockSeeds.slice(i, i + 500) });
      if (error) throw error;
    }
    for (const p of seedProducts) for (const v of p.variants || []) if (!v.stockSeeded) v.stockSeeded = true;
    await saveState({ products: seedProducts, meta: false });
    sentAny = true;
  }
  if (await syncGroups(client)) sentAny = true;

  if (categoryError) throw categoryError;
  return sentAny;
}

export async function flushSync() {
  if (getState().syncPaused) return { sent: 0, pending: (await queueList()).length, paused: true };
  if (Date.now() < circuitUntil) return { sent: 0, pending: (await queueList()).length, coolingDown: true };
  if (running) again = true; // มีงานใหม่ระหว่างกำลังส่ง: ให้รอบที่วิ่งอยู่ส่งต่ออีกรอบ
  if (running || !navigator.onLine) return { sent: 0, pending: (await queueList()).length };
  running = true;
  let sent = 0;
  let masterSent = false;
  try {
    const client = await getSupabase();
    if (!client) return { sent: 0, pending: (await queueList()).length };
    // ข้อมูลหลักส่งไม่ผ่านต้องไม่ขวางบิลขายและรายการในคิว
    let masterError = null;
    try { masterSent = await syncMasterData(client); } catch (error) { masterError = error; }
    const state = getState();
    const queue = await queueList();
    for (const operation of queue) {
      if (operation.status === 'failed') continue;
      if (Number(operation.nextAttemptAt || 0) > Date.now()) {
        scheduleRetry(Number(operation.nextAttemptAt) - Date.now());
        break; // รักษาลำดับรายการธุรกรรม ไม่ข้ามงานก่อนหน้า
      }
      const args = operation.args || {};
      operation.tries = Number(operation.tries || 0) + 1;
      await queueUpdate(operation);
      try {
        if (operation.type === 'return') {
          const { data, error } = await client.rpc('process_return', args);
          if (error) throw error;
          const history = state.salesHistory.find(row => row.id === args.p_bill_id);
          const local = state.bills.find(row => row.serverId === args.p_bill_id);
          for (const bill of [history, local]) if (bill) { bill.lastReturnId = data?.return_id || null; bill.lastReturnTotal = data?.total || 0; }
          state.pendingReturns = state.pendingReturns.filter(row => row.returnRef !== args.p_return_ref);
          await saveState({ salesHistory: one(history), bills: one(local) });
        } else if (operation.type === 'adjust-stock') {
          const { error } = await client.rpc('adjust_stock', args);
          if (error) throw error;
        } else if (operation.type === 'customer-payment') {
          const { error } = await client.rpc('receive_customer_payment', args);
          if (error) throw error;
          const entry = state.cashEntries.find(row => row.id === operation.localId);
          if (entry) entry.syncStatus = 'synced';
          await saveState({ cashEntries: one(entry), meta: false });
        } else if (operation.type === 'pay-payable') {
          const { error } = await client.rpc('pay_payable', args);
          if (error) throw error;
          const payable = state.payables.find(row => row.id === args.p_payable_id);
          if (payable) payable.status = 'PAID';
          const entry = state.cashEntries.find(row => row.id === operation.localId);
          if (entry) entry.syncStatus = 'synced';
          await saveState({ payables: one(payable), cashEntries: one(entry), meta: false });
        } else if (operation.type === 'receive-goods') {
          const { data, error } = await client.rpc('receive_goods', args);
          if (error) throw error;
          const purchase = state.purchaseHistory.find(row => row.clientRef === args.p_client_ref);
          if (purchase) { purchase.syncStatus = 'synced'; purchase.serverId = data?.po_id || null; }
          await saveState({ purchaseHistory: one(purchase), meta: false });
        } else if (operation.type === 'cash-entry') {
          const { data, error } = await client.rpc('record_cash_entry', args);
          if (error) throw error;
          const entry = state.cashEntries.find(row => row.id === operation.localId);
          if (entry) { entry.syncStatus = 'synced'; entry.serverId = data?.entry_id || null; }
          await saveState({ cashEntries: one(entry), meta: false });
        } else if (operation.type === 'delete-entity') {
          const { error } = await client.rpc('delete_entity', args);
          if (error) throw error;
        } else if (operation.type === 'sale') {
          const { data, error } = await client.rpc('create_sale', args);
          if (error) throw error;
          const bill = state.bills.find(b => b.billNumber === operation.billNumber);
          if (bill) {
            bill.syncStatus = 'synced'; bill.serverId = data?.bill_id || null;
            for (const mapping of data?.bill_items || []) if (bill.items[mapping.index]) bill.items[mapping.index].serverItemId = mapping.id;
          }
          await saveState({ bills: one(bill), meta: false });
        } else {
          throw new Error(`ไม่รู้จักงานซิงก์ประเภท ${operation.type}`);
        }
        await queueDelete(operation.id);
        sent++;
      } catch (error) {
        operation.lastError = describeSyncError(error);
        lastError = operation.lastError;
        // เก็บคำขอที่ผลลัพธ์อาจยังไม่แน่ชัดไว้ลองใหม่; ข้อผิดพลาดข้อมูล/สิทธิ์ให้เจ้าของตรวจสอบ
        const retryable = masterError || isRetryableSyncError(error, operation.tries);
        operation.status = retryable ? 'pending' : 'failed';
        if (retryable) {
          consecutiveTransientFailures++;
          const delay = consecutiveTransientFailures >= CIRCUIT_THRESHOLD
            ? CIRCUIT_COOLDOWN_MS
            : getSyncRetryDelay(operation.tries);
          if (consecutiveTransientFailures >= CIRCUIT_THRESHOLD) circuitUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
          operation.nextAttemptAt = Date.now() + delay;
          await queueUpdate(operation);
          scheduleRetry(delay);
        } else {
          operation.nextAttemptAt = 0;
          await queueUpdate(operation);
        }
        if (retryable) break;
      }
    }
    if (masterError) throw masterError;
    lastError = '';
    if (sent > 0 || masterSent) { consecutiveTransientFailures = 0; circuitUntil = 0; }
    return { sent, masterSent, pending: (await queueList()).length };
  } catch (error) {
    lastError = String(error.message || error);
    if (navigator.onLine) {
      consecutiveTransientFailures++;
      const delay = consecutiveTransientFailures >= CIRCUIT_THRESHOLD ? CIRCUIT_COOLDOWN_MS : getSyncRetryDelay(consecutiveTransientFailures);
      if (consecutiveTransientFailures >= CIRCUIT_THRESHOLD) circuitUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
      scheduleRetry(delay);
    }
    throw error;
  } finally {
    running = false;
    for (const resolve of pauseWaiters.splice(0)) resolve();
    if (again) { again = false; scheduleRetry(1000); }
  }
}

export async function pauseSync() {
  getState().syncPaused = true;
  if (running) await new Promise(resolve => pauseWaiters.push(resolve));
}

export async function syncStatus() {
  const queue = await queueList();
  const state = getState();
  const conflicts = state.products.filter(product => !!product.syncConflict);
  return { pending: queue.filter(x => x.status !== 'failed').length, failed: queue.filter(x => x.status === 'failed').length, conflicts: conflicts.length, lastError };
}

export async function listQueuedOperations() { return queueList(); }
export async function retryQueuedOperation(id) {
  const item = (await queueList()).find(row => row.id === id);
  if (!item) throw new Error('ไม่พบรายการในคิว');
  item.status = 'pending'; item.lastError = null; item.tries = 0; item.nextAttemptAt = 0;
  await queueUpdate(item);
  return flushSync();
}
export async function removeQueuedOperation(id) { return queueDelete(id); }
