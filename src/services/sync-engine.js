// จัดการคิวซิงก์ข้อมูลธุรกิจ (รูปสินค้าเก็บใน IndexedDB ของแต่ละอุปกรณ์เท่านั้น)
import { getSupabase } from '../data/supabase.js';
import { getState, saveState } from '../data/repository.js';
import { queueAdd, queueDelete, queueList, queueUpdate } from '../data/idb.js';
import { describeSyncError, isRetryableSyncError } from './sync-policy.js';

let running = false;
let again = false;
let lastError = '';
export async function enqueueOperation(operation) { return queueAdd(operation); }

const one = row => (row ? [row] : []);

const CHUNK = 100;
const chunksOf = (rows, size = CHUNK) => Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, i * size + size));

async function upsertChunks(client, table, rows, onSaved) {
  for (const chunk of chunksOf(rows)) {
    const query = client.from(table).upsert(chunk, { onConflict: 'id' });
    const { data, error } = await (onSaved ? query.select('id,updated_at') : query);
    if (error) throw error;
    if (onSaved) await onSaved(data || []);
  }
}

async function readVersions(client, table, ids) {
  const versions = new Map();
  for (const chunk of chunksOf(ids)) {
    const { data, error } = await client.from(table).select('id,updated_at').in('id', chunk);
    if (error) throw error;
    for (const row of data || []) versions.set(row.id, row.updated_at);
  }
  return versions;
}

// ส่งข้อมูลหลักที่แก้ในเครื่องขึ้นเซิร์ฟเวอร์ แล้วบันทึกเฉพาะแถวที่สถานะเปลี่ยน
// คืนค่า true ถ้ามีการส่งอะไรขึ้นไปจริง
async function syncMasterData(client) {
  const state = getState();
  let sentAny = false;
  const errors = [];
  // แต่ละประเภทแยกกัน: ข้อมูลเสียประเภทหนึ่งไม่หยุดประเภทอื่น
  const step = async (label, run) => {
    try { await run(); }
    catch (error) { errors.push(`${label}: ${describeSyncError(error)}`); }
  };
  const dirtyCategories = state.categories.filter(c => c.dirty || !c.serverSynced).sort((a, b) => Number(!!a.parentId) - Number(!!b.parentId));
  const dirtyProducts = state.products.filter(p => (p.dirty || !p.serverSynced) && !p.syncConflict);
  const dirtyCustomers = state.customers.filter(c => c.dirty || !c.serverSynced);
  const dirtySuppliers = state.suppliers.filter(s => s.dirty || !s.serverSynced);

  await step('หมวดหมู่', async () => {
  if (dirtyCategories.length) {
    const sent = new Map(dirtyCategories.map(row => [row, JSON.stringify(row)]));
    const rows = dirtyCategories.map((c, i) => ({ id: c.id, parent_id: c.parentId || null, name: c.name, icon: c.icon || '📁', color: c.color || '#4f46e5', display_order: c.displayOrder ?? i + 1 }));
    await upsertChunks(client, 'categories', rows);
    for (const category of dirtyCategories) { category.dirty = JSON.stringify(category) !== sent.get(category); category.serverSynced = true; }
    await saveState({ categories: dirtyCategories, meta: false });
    sentAny = true;
  }
  });
  await step('สินค้า', async () => {
  if (dirtyProducts.length) {
    // ส่ง snapshot คงที่: ถ้าผู้ใช้แก้สินค้าในระหว่างซิงก์ จะไม่ปะปนข้อมูลคนละรุ่นในคำขอเดียว
    const sentSnapshots = new Map(dirtyProducts.map(product => [product, structuredClone(product)]));
    const sentRevisions = new Map(dirtyProducts.map(product => [product, product.editRev || 0]));
    const products = dirtyProducts.map(product => {
      const snapshot = sentSnapshots.get(product);
      return {
        id:snapshot.id, sku:snapshot.code || null, name:snapshot.name,
        min_stock_alert:Number(snapshot.minStockAlert || 0), is_active:snapshot.active !== false
      };
    });
    // รูปสินค้าเป็นข้อมูลเฉพาะอุปกรณ์: ไม่ส่งข้อมูลรูปไปยัง Supabase
    const byProductId = new Map(dirtyProducts.map(product => [product.id, product]));
    // บันทึกเวลาของเซิร์ฟเวอร์ทันทีทีละชุด ถ้าขั้นต่อไปล้ม จะไม่ตีความการเขียนของเครื่องตัวเองเป็น conflict
    await upsertChunks(client, 'products', products, async rows => {
      const saved = [];
      for (const row of rows) {
        const product = byProductId.get(row.id);
        if (!product) continue;
        product.serverSynced = true; product.serverUpdatedAt = row.updated_at; saved.push(product);
      }
      await saveState({ products:saved, meta:false });
    });

    // ลบ+ใส่ลิงก์หมวดหมู่ใหม่ใน RPC เดียวต่อชุด; ใช้ snapshot ไม่อ่านค่าที่ผู้ใช้อาจเพิ่งแก้ระหว่างส่ง
    for (const chunk of chunksOf(dirtyProducts)) {
      const { error } = await client.rpc('replace_product_links', {
        p_product_ids: chunk.map(product => product.id),
        p_links: chunk.flatMap(product => (sentSnapshots.get(product).categoryIds || []).map(categoryId => ({ product_id:product.id, category_id:categoryId })))
      });
      if (error) throw error;
    }
    const variants = dirtyProducts.flatMap(product => (sentSnapshots.get(product).variants || []).map(variant => ({
      id:variant.id, product_id:product.id, variant_name:variant.name || 'ปกติ', barcode:variant.barcode || null,
      sku:variant.sku || null, price:Number(variant.price || 0),
      ...(!variant.stockSeeded || variant.costEdited ? { cost_price:Number(variant.stockSeeded ? variant.costPrice : (variant.openingCostPrice ?? variant.costPrice ?? 0)) } : {}),
      is_active:variant.active !== false
    })));
    await upsertChunks(client, 'product_variants', variants.filter(row => 'cost_price' in row));
    await upsertChunks(client, 'product_variants', variants.filter(row => !('cost_price' in row)));

    // หน่วยย่อย: แทนที่ทั้งชุดต่อรุ่น เพื่อให้รายการที่ลบในเครื่องถูกลบบนเซิร์ฟเวอร์ด้วย
    for (const chunk of chunksOf(dirtyProducts)) {
      const sent = chunk.flatMap(product => sentSnapshots.get(product).variants || []);
      if (!sent.length) continue;
      const { error } = await client.rpc('replace_product_fractions', {
        p_variant_ids: sent.map(variant => variant.id),
        p_fractions: sent.flatMap(variant => (variant.fractions || []).map(fraction => ({
          id:fraction.id, variant_id:variant.id, fraction_name:fraction.name, quantity_ratio:Number(fraction.ratio), price:Number(fraction.price || 0), barcode:fraction.barcode || null
        })))
      });
      if (error) throw error;
    }

    // อ่านเวลาล่าสุดหลังขั้นตอนลูกทั้งหมด (ลิงก์หมวด/หน่วยย่อยขยับ updated_at ได้)
    const productUpdated = await readVersions(client, 'products', dirtyProducts.map(product => product.id));
    const variantUpdated = await readVersions(client, 'product_variants', variants.map(variant => variant.id));
    for (const product of dirtyProducts) {
      if (productUpdated.has(product.id)) product.serverUpdatedAt = productUpdated.get(product.id);
      for (const variant of product.variants || []) if (variantUpdated.has(variant.id)) variant.updatedAt = variantUpdated.get(variant.id);
    }

    for (const product of dirtyProducts) {
      product.dirty = (product.editRev || 0) !== sentRevisions.get(product);
      product.serverSynced = true;
      // ไม่แก้ imageUrl/imageLocalData ที่อยู่ในเครื่อง และไม่เก็บ URL รูปจากเซิร์ฟเวอร์
      product.imageRemoteUrl = '';
      if (!product.dirty) for (const variant of product.variants || []) delete variant.costEdited;
    }
    await saveState({ products:dirtyProducts, meta:false });
    sentAny = true;
  }
  });
  await step('ลูกค้า', async () => {
  if (dirtyCustomers.length) {
    const sent = new Map(dirtyCustomers.map(row => [row, JSON.stringify(row)]));
    await upsertChunks(client, 'customers', dirtyCustomers.map(c => ({ id: c.id, name: c.name, phone: c.phone || null, address: c.address || null, credit_limit: Number(c.creditLimit || 0), is_active: c.active !== false })));
    for (const customer of dirtyCustomers) { customer.dirty = JSON.stringify(customer) !== sent.get(customer); customer.serverSynced = true; }
    await saveState({ customers: dirtyCustomers, meta: false });
    sentAny = true;
  }
  });
  await step('ยอดหนี้ยกมา', async () => {
  const unseededCustomers = state.customers.filter(customer => !customer.debtSeeded);
  if (unseededCustomers.length) {
    const { error } = await client.rpc('seed_customer_debt', { p_items: unseededCustomers.map(customer => ({ customer_id: customer.id, debt: Number(customer.openingDebt ?? customer.debt ?? 0) })) });
    if (error) throw error;
    for (const customer of unseededCustomers) customer.debtSeeded = true;
    await saveState({ customers: unseededCustomers, meta: false });
    sentAny = true;
  }
  });
  await step('ผู้จำหน่าย', async () => {
  if (dirtySuppliers.length) {
    const sent = new Map(dirtySuppliers.map(row => [row, JSON.stringify(row)]));
    await upsertChunks(client, 'suppliers', dirtySuppliers.map(s => ({ id: s.id, name: s.name, phone: s.phone || null, address: s.address || null })));
    for (const supplier of dirtySuppliers) { supplier.dirty = JSON.stringify(supplier) !== sent.get(supplier); supplier.serverSynced = true; }
    await saveState({ suppliers: dirtySuppliers, meta: false });
    sentAny = true;
  }
  });
  await step('สต็อกเริ่มต้น', async () => {
  const seedProducts = state.products.filter(p => p.serverSynced && !p.syncConflict && !p.dirty && (p.variants || []).some(v => !v.stockSeeded));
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
  });
  return { sentAny, error: errors.length ? new Error(errors.join(' | ')) : null };
}

export async function flushSync() {
  if (running) again = true; // มีงานใหม่ระหว่างกำลังส่ง: ให้รอบที่วิ่งอยู่ส่งต่ออีกรอบ
  if (running || !navigator.onLine || getState().syncPaused) return { sent: 0, pending: (await queueList()).length };
  const client = await getSupabase();
  if (!client) return { sent: 0, pending: (await queueList()).length };
  running = true;
  let sent = 0;
  let masterSent = false;
  try {
    // ข้อมูลหลักส่งไม่ผ่านต้องไม่ขวางบิลขายและรายการในคิว
    let masterError = null;
    try {
      const master = await syncMasterData(client);
      masterSent = master.sentAny; masterError = master.error;
    } catch (error) { masterError = error; }
    const state = getState();
    const queue = await queueList();
    for (const operation of queue) {
      if (operation.status === 'failed') continue;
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
        // เก็บคำขอที่ผลลัพธ์อาจยังไม่แน่ชัดไว้ลองใหม่; ข้อผิดพลาดข้อมูล/สิทธิ์ให้เจ้าของตรวจสอบ
        const retryable = isRetryableSyncError(error, operation.tries);
        // อาจรอข้อมูลหลักที่ยังส่งไม่ผ่าน: คงไว้ในคิว แต่ไม่ขวางรายการอื่น
        const waiting = !retryable && !!masterError && /ไม่พบ/.test(String(error.message || error));
        operation.status = retryable || waiting ? 'pending' : 'failed';
        await queueUpdate(operation);
        if (retryable) break;
      }
    }
    if (masterError) throw masterError;
    lastError = '';
    return { sent, masterSent, pending: (await queueList()).length };
  } catch (error) {
    lastError = String(error.message || error);
    throw error;
  } finally {
    running = false;
    if (again) { again = false; setTimeout(() => flushSync().catch(() => {}), 1000); }
  }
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
  item.status = 'pending'; item.lastError = null;
  await queueUpdate(item);
  return flushSync();
}
export async function removeQueuedOperation(id) { return queueDelete(id); }
