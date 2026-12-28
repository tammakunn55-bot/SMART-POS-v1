// ระบบจัดการสินค้าและหมวดหมู่สินค้า
import { showError } from '../services/error-log.js';
import { captureState } from '../data/state-rollback.js';
import { splitExistingNames, normalizeName } from './product-names.js';
import { repairProductWhitespace } from './product-health.js';
import { TABLE_COLUMNS as PRODUCT_COLUMNS, cellHtml, rowNotes, applyCellEdit } from './product-table.js';

export { repairProductWhitespace };

function parseCsv(text) {
  const rows = []; let row = [], field = '', quoted = false;
  const input = String(text || '').replace(/^\uFEFF/, '');
  for (let i=0; i<input.length; i++) {
    const char = input[i], next = input[i+1];
    if (char === '"' && quoted && next === '"') { field += '"'; i++; }
    else if (char === '"') quoted = !quoted;
    else if (char === ',' && !quoted) { row.push(field); field=''; }
    else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && next === '\n') i++;
      row.push(field); field='';
      if (row.some(value => value !== '')) rows.push(row);
      row=[];
    } else field += char;
  }
  if (quoted) throw new Error('CSV มีเครื่องหมายอัญประกาศที่ไม่ปิด');
  row.push(field); if (row.some(value => value !== '')) rows.push(row);
  return rows;
}

// Excel ภาษาไทยมักบันทึก CSV เป็น Windows-874 ไม่ใช่ UTF-8
export async function readCsvText(file) {
  const bytes = await file.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('windows-874').decode(bytes); }
}

export function parseProductCsv(text, existingProducts, makeId, roundMoneyValue) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('ไฟล์ CSV ไม่มีข้อมูลสินค้า');
  const headers = rows.shift().map(value => value.trim().toLocaleLowerCase('th'));
  const findIndex = (...names) => headers.findIndex(header => names.some(name => header === name.toLocaleLowerCase('th')));
  const idx = {
    name:findIndex('ชื่อสินค้า','name'), code:findIndex('รหัสสินค้า','รหัสสินค้า (auto-sku)','sku','code'), variant:findIndex('รุ่น','ขนาด/รุ่น','variant'),
    barcode:findIndex('บาร์โค้ด','barcode'), price:findIndex('ราคาขาย','price'), cost:findIndex('ราคาทุน','cost'), stock:findIndex('คงเหลือ','stock'),
    tags:findIndex('ป้ายกำกับ','tags'), category:findIndex('หมวดหมู่','หมวดหมู่หลัก','category'), subcategory:findIndex('หมวดหมู่รอง','subcategory'), minimum:findIndex('สต็อกขั้นต่ำ','minimum'), status:findIndex('สถานะ','status')
  };
  if (idx.name < 0) throw new Error('CSV ต้องมีคอลัมน์ ชื่อสินค้า');
  const grouped = new Map();
  const importedCodes = new Set();
  const importedBarcodes = new Set();
  const existingCodes = new Set(existingProducts.map(product => String(product.code || '').trim().toLocaleLowerCase('th')).filter(Boolean));
  const existingBarcodes = new Set(existingProducts.flatMap(product => (product.variants || []).flatMap(variant => [
    variant.barcode, variant.sku, ...(variant.fractions || []).map(fraction => fraction.barcode)
  ])).map(value => String(value || '').trim().toLocaleLowerCase('th')).filter(Boolean));
  const existingNames = new Set(existingProducts.map(product => normalizeName(product.name)));
  const number = text => Number(text.replaceAll(',', ''));
  let missingCostCount = 0, zeroPriceCount = 0;
  for (const [rowIndex, row] of rows.entries()) {
    const name = String(row[idx.name] || '').trim();
    if (!name) continue;
    const code = idx.code < 0 ? '' : String(row[idx.code] || '').trim();
    const key = `${code}::${name}`;
    const normalizedCode = code.toLocaleLowerCase('th');
    // ชื่อที่มีในระบบแล้วจะถูกข้ามภายหลัง จึงไม่ต้องตรวจรหัส/บาร์โค้ดซ้ำ (นำเข้าไฟล์เดิมซ้ำได้)
    const known = existingNames.has(normalizeName(name));
    if (!known && normalizedCode && !grouped.has(key)) {
      if (existingCodes.has(normalizedCode) || importedCodes.has(normalizedCode)) throw new Error(`รหัสสินค้าซ้ำในไฟล์หรือมีอยู่แล้วในระบบ: ${code} (แถว ${rowIndex + 2})`);
      importedCodes.add(normalizedCode);
    }
    if (!grouped.has(key)) grouped.set(key, { id:makeId(), code, name, imageUrl:'', imageLocalData:'', imageRemoteUrl:'', minStockAlert:0, active:true, dirty:true, serverSynced:false, categoryIds:[], variants:[] });
    const product = grouped.get(key);
    const cell = column => column < 0 ? '' : String(row[column] || '').trim();
    if (cell(idx.tags)) product.tags = [...new Set(cell(idx.tags).split(/[,，]/).map(t => t.trim()).filter(Boolean))];
    if (cell(idx.category)) product.categoryName = cell(idx.category);
    if (cell(idx.subcategory)) product.subCategoryName = cell(idx.subcategory);
    if (cell(idx.minimum)) {
      const minimum = number(cell(idx.minimum));
      if (!Number.isFinite(minimum) || minimum < 0) throw new Error(`สต็อกขั้นต่ำไม่ถูกต้อง: ${name}`);
      product.minStockAlert = minimum;
    }
    if (['เลิกขาย','ระงับการขาย','inactive'].includes(cell(idx.status).toLocaleLowerCase('th'))) product.active = false;
    const costText = idx.cost < 0 ? '' : String(row[idx.cost] || '').trim();
    const priceText = idx.price < 0 ? '' : String(row[idx.price] || '').trim();
    const stockText = idx.stock < 0 ? '' : String(row[idx.stock] || '').trim();
    const cost = costText ? number(costText) : 0;
    const price = priceText ? number(priceText) : cost;
    const stock = stockText ? number(stockText) : 0;
    if (!Number.isFinite(price) || price < 0 || !Number.isFinite(cost) || cost < 0 || !Number.isFinite(stock) || stock < 0) throw new Error(`ข้อมูลราคา/ทุน/สต็อกไม่ถูกต้อง: ${name}`);
    if (!costText) missingCostCount++;
    if (price === 0) zeroPriceCount++;
    const barcode = idx.barcode < 0 ? '' : String(row[idx.barcode] || '').trim();
    const normalizedBarcode = barcode.toLocaleLowerCase('th');
    if (!known && normalizedBarcode && (existingBarcodes.has(normalizedBarcode) || importedBarcodes.has(normalizedBarcode))) {
      throw new Error(`บาร์โค้ดซ้ำในไฟล์หรือมีอยู่แล้วในระบบ: ${barcode} (แถว ${rowIndex + 2})`);
    }
    if (!known && normalizedBarcode) importedBarcodes.add(normalizedBarcode);
    product.variants.push({ id:makeId(), name:idx.variant < 0 ? 'ปกติ' : String(row[idx.variant] || 'ปกติ').trim(), barcode, sku:'', price:roundMoneyValue(price), costPrice:cost, openingCostPrice:cost, stock, openingStock:stock, stockSeeded:false, active:true, fractions:[] });
  }
  if (!grouped.size) throw new Error('ไม่พบแถวสินค้าที่ถูกต้องในไฟล์');
  return { products:[...grouped.values()], missingCostCount, zeroPriceCount };
}

export function calculateSellingPrice(cost, profitPercent) {
  const costValue = Number(cost);
  const profitValue = Number(profitPercent);
  if (!Number.isFinite(costValue) || costValue < 0) throw new Error('ราคาทุนต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป');
  if (!Number.isFinite(profitValue) || profitValue < 0) throw new Error('กำไรต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป');
  return Math.round((costValue * (1 + profitValue / 100)) * 100) / 100;
}

import { requirePin } from './pin.js';

export function createProducts({
  $, esc, money, newId, roundMoney, debounce, state, addProduct, addCategory,
  saveState, bumpDataVersion, commitOperationState, listQueuedOperations,
  safeSync, refreshFromServer, renderCategories,
  renderSettings, renderSaleProducts, modalForm, getVariantRows, getProductGroups, saveProductGroups
}) {
  let productPage = 1;
  const picked = new Set();
  let pageIds = [], filteredIds = [];
  const columnStorageKey = 'smart-pos-product-columns-v106';
  const defaultColumns = ['image','name','variant','price','stock','status'];
  const savedColumns = localStorage.getItem(columnStorageKey);
  const parsedColumns = savedColumns?.split(',').filter(id => PRODUCT_COLUMNS.some(column => column.id === id)) || [];
  let visibleColumns = new Set(parsedColumns.length ? parsedColumns : defaultColumns);
  const savedSort = localStorage.getItem('smart-pos-product-sort');
  let sortColumn = ['name','code','price','stock'].includes(savedSort) ? savedSort : 'name';
  let sortDescending = localStorage.getItem('smart-pos-product-sort-direction') === 'desc';
  const sortCollator = new Intl.Collator('th', { numeric:true, sensitivity:'base' });

  function categoryFields(product = {}) {
    const ids = product.categoryIds || [];
    const legacy = ids.length > 1;
    return `<label class="stack">หมวดหมู่สินค้า (เลือก 1 หมวด)
      <select class="field" name="categoryChoice"><option value="${legacy ? '__keep' : ''}">${legacy ? 'คงหมวดเดิมหลายหมวด — กรุณาเลือกเมื่อพร้อม' : '— ยังไม่กำหนด —'}</option>${legacy ? '<option value="">— ไม่กำหนดหมวด —</option>' : ''}${state.categories.map(c => `<option value="${esc(c.id)}" ${!legacy && ids[0] === c.id ? 'selected' : ''}>${esc(categoryLabel(c))}</option>`).join('')}</select></label>
      <label class="stack">ป้ายกำกับ (คั่นด้วยจุลภาค เช่น TOA, ขายดี)<input class="field" name="tags" value="${esc((product.tags || []).join(', '))}"></label>`;
  }
  function readCategoryChoice(form, product = {}) {
    const value = form.get('categoryChoice');
    return value === '__keep' ? [...(product.categoryIds || [])] : value && state.categories.some(c => c.id === value) ? [value] : [];
  }
  function readTags(form) {
    return [...new Set(String(form.get('tags') || '').split(/[,，]/).map(t => t.trim()).filter(Boolean))];
  }
  function categoryLabel(category) {
    const parent = state.categories.find(item => item.id === category.parentId);
    return parent ? `${parent.name} › ${category.name}` : category.name;
  }

  function parseNonNegative(value, label, fallback = null) {
    if (value == null || String(value).trim() === '') {
      if (fallback !== null) return fallback;
      throw new Error(`กรุณาระบุ${label}`);
    }
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) throw new Error(`${label} ต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป`);
    return number;
  }

  function assertUniqueProductCode(code, exceptId = null) {
    const normalized = String(code || '').trim().toLocaleLowerCase('th');
    if (normalized && state.products.some(product => product.id !== exceptId && String(product.code || '').trim().toLocaleLowerCase('th') === normalized)) {
      throw new Error(`รหัสสินค้าซ้ำ: ${code}`);
    }
  }

  function assertUniqueBarcode(barcode, exceptProductId = null, exceptVariantId = null) {
    const normalized = String(barcode || '').trim().toLocaleLowerCase('th');
    if (!normalized) return;
    for (const product of state.products) for (const variant of product.variants || []) {
      const currentVariant = product.id === exceptProductId && variant.id === exceptVariantId;
      const values = currentVariant
        ? [variant.sku, ...(variant.fractions || []).map(fraction => fraction.barcode)]
        : [variant.barcode, variant.sku, ...(variant.fractions || []).map(fraction => fraction.barcode)];
      if (values
        .some(value => String(value || '').trim().toLocaleLowerCase('th') === normalized)) {
        throw new Error(`บาร์โค้ดซ้ำ: ${barcode}`);
      }
    }
  }

  function assertUniqueFractionBarcode(barcode, exceptProductId, exceptVariantId, exceptFractionId) {
    const normalized = String(barcode || '').trim().toLocaleLowerCase('th');
    if (!normalized) return;
    for (const product of state.products) for (const variant of product.variants || []) {
      if ([variant.barcode, variant.sku].some(value => String(value || '').trim().toLocaleLowerCase('th') === normalized)) {
        throw new Error(`บาร์โค้ดซ้ำ: ${barcode}`);
      }
      for (const fraction of variant.fractions || []) {
        if (product.id === exceptProductId && variant.id === exceptVariantId && fraction.id === exceptFractionId) continue;
        if (String(fraction.barcode || '').trim().toLocaleLowerCase('th') === normalized) throw new Error(`บาร์โค้ดซ้ำ: ${barcode}`);
      }
    }
  }

  function updateBulkBar() {
    $('bulk-count').textContent = `เลือก ${picked.size.toLocaleString('th-TH')} สินค้า`;
    $('bulk-page').checked = pageIds.length > 0 && pageIds.every(id => picked.has(id));
    const panel = document.querySelector('#page-products .product-bulk-panel');
    panel.hidden = picked.size === 0;
    panel.open = picked.size > 0;
  }

  async function applyBulk(change, newCategory = null) {
    const products = state.products.filter(product => picked.has(product.id));
    if (!products.length) throw new Error('ยังไม่ได้เลือกสินค้า');
    const rollback = captureState(...products, ...(newCategory ? [newCategory] : []));
    let count = 0;
    const touched = [];
    for (const product of products) if (change(product) !== false) { product.dirty = true; product.editRev = (product.editRev || 0) + 1; touched.push(product); count++; }
    bumpDataVersion();
    try { await saveState({ products: touched, categories: newCategory ? [newCategory] : [], meta: false }); }
    catch (error) { rollback(); bumpDataVersion(); throw error; }
    picked.clear();
    renderCategories(); renderSettings(); renderSaleProducts(); renderProducts();
    safeSync();
    alert(`แก้ไขแล้ว ${count} สินค้า${count < products.length ? ` (ข้าม ${products.length - count})` : ''}`);
  }

  async function setSelectedStock(value) {
    const products = state.products.filter(product => picked.has(product.id));
    const variants = products.flatMap(product => (product.variants || []).filter(variant => variant.active !== false).map(variant => ({ product, variant })));
    if (!variants.length) throw new Error('สินค้าที่เลือกไม่มีรุ่นที่เปิดใช้งาน');
    if (!await requirePin(state, `ตั้งสต็อก ${variants.length} รายการ`)) return;
    const rollback = captureState(...products);
    const operations = [];
    for (const { variant } of variants) {
      variant.stock = value;
      if (variant.stockSeeded) operations.push({ type:'adjust-stock', args:{ p_variant_id:variant.id, p_mode:'SET', p_value:value, p_reason:'ตั้งสต็อกหลายรายการ', p_op_ref:newId() } });
      else variant.openingStock = value;
    }
    try {
      if (operations.length) await commitOperationState(operations, { products, meta:false });
      else await saveState({ products, meta:false });
    } catch (error) { rollback(); throw error; }
    bumpDataVersion();
    picked.clear();
    renderProducts();
    renderSaleProducts();
    await safeSync();
    alert(`ตั้งสต็อกแล้ว ${variants.length} รุ่นสินค้า`);
  }

  async function setProductsAvailability(products, active, { redraw = true } = {}) {
    const rollback = captureState(...products);
    const operations = [];
    const queueDeleteIds = [];
    try {
      if (active) {
        const queued = await listQueuedOperations();
        const productIds = new Set(products.map(product => product.id));
        for (const operation of queued) {
          if (operation.type === 'delete-entity' && operation.args?.p_kind === 'product' && productIds.has(operation.args?.p_id)) queueDeleteIds.push(operation.id);
        }
      }
      for (const product of products) {
        if (active) {
          product.active = true;
          product.dirty = true;
          product.editRev = (product.editRev || 0) + 1;
          product.serverSynced = true;
        } else {
          product.active = false;
          product.dirty = false;
          product.serverSynced = true;
          operations.push({ type:'delete-entity', args:{ p_kind:'product', p_id:product.id, p_note:'ปิดใช้งานจากหน้าจัดการสินค้า' } });
        }
      }
      if (operations.length) await commitOperationState(operations, { products, meta:false });
      else if (queueDeleteIds.length) await commitOperationState(null, { products, meta:false, queueDelete:queueDeleteIds });
      else await saveState({ products, meta:false });
    } catch (error) { rollback(); throw error; }
    bumpDataVersion();
    if (redraw) renderProducts();
    renderSaleProducts();
    await safeSync();
  }

  async function deactivateSelectedProducts() {
    const products = state.products.filter(product => picked.has(product.id) && product.active !== false);
    if (!products.length) return alert('ไม่มีสินค้าที่กำลังขายในรายการที่เลือก');
    if (!confirm(`เลิกขายสินค้า ${products.length} รายการหรือไม่? ประวัติการขายเดิมจะยังคงอยู่`)) return;
    if (!await requirePin(state, 'เลิกขายสินค้า')) return;
    await setProductsAvailability(products, false);
    picked.clear();
    renderProducts();
    alert(`เลิกขายแล้ว ${products.length} สินค้า`);
  }

  async function openBulk(kind) {
    if (!picked.size) return alert('กรุณาติ๊กเลือกสินค้าก่อน');
    await refreshFromServer({ throttleMs: 0 });
    const options = list => list.map(category => `<option value="${esc(category.id)}">${esc(categoryLabel(category))}</option>`).join('');
    if (kind === 'product-group') {
      const groups = getProductGroups();
      const groupOptions = groups.map(group => `<option value="${esc(group.id)}">${esc(group.name)} (${(group.productIds || []).length})</option>`).join('');
      modalForm(`จัดกลุ่มสินค้า (${picked.size} รายการ)`, `
        <label class="stack">วิธีจัดกลุ่ม<select class="field" name="mode">
          <option value="create">สร้างกลุ่มใหม่จากสินค้าที่เลือก</option>
          <option value="add">เพิ่มสินค้าเข้าในกลุ่มเดิม</option>
          <option value="move">ย้ายสินค้าไปกลุ่มอื่น (นำออกจากกลุ่มเดิม)</option>
          <option value="remove">นำสินค้าออกจากทุกกลุ่ม</option>
        </select></label>
        <label class="stack" data-group-name-wrap>ชื่อกลุ่มใหม่<input class="field" name="name" placeholder="เช่น ข้อต่อ PVC"></label>
        <label class="stack" data-group-target-wrap>เลือกกลุ่ม<select class="field" name="target"><option value="">— เลือกกลุ่ม —</option>${groupOptions}</select></label>
        <label class="stack">URL รูปการ์ดกลุ่ม (ไม่บังคับ)<input class="field" name="imageUrl" placeholder="https://..."></label>\n        <div class="notice">กลุ่มสินค้าใช้รวมการ์ดหน้าขายเท่านั้น ไม่เปลี่ยนชื่อ SKU ขนาด ราคา หรือสต็อกของแต่ละรุ่น</div>`, async form => {
        const mode = String(form.get('mode') || 'create');
        let next = getProductGroups();
        const ids = [...picked];
        if (mode === 'remove') {
          next = next.map(group => ({ ...group, productIds:(group.productIds || []).filter(id => !ids.includes(id)) }));
        } else if (mode === 'create') {
          const name = String(form.get('name') || '').trim();
          if (!name) throw new Error('กรุณาระบุชื่อกลุ่ม');
          if (next.some(group => normalizeName(group.name) === normalizeName(name))) throw new Error('ชื่อกลุ่มนี้มีอยู่แล้ว');
          next = next.map(group => ({ ...group, productIds:(group.productIds || []).filter(id => !ids.includes(id)) }));
          next.push({ id:newId(), name, productIds:ids, imageUrl:String(form.get('imageUrl') || '').trim() });
        } else {
          const targetId = String(form.get('target') || '');
          const target = next.find(group => group.id === targetId);
          if (!target) throw new Error('กรุณาเลือกกลุ่มสินค้า');
          if (mode === 'move' || mode === 'add') next = next.map(group => group.id === targetId ? group : ({ ...group, productIds:(group.productIds || []).filter(id => !ids.includes(id)) }));
          const current = next.find(group => group.id === targetId);
          current.productIds = [...new Set([...(current.productIds || []), ...ids])];
        }
        saveProductGroups(next);
        picked.clear(); refreshProductGroupsBar(); renderProducts(); renderSaleProducts();
        await safeSync();
          alert(mode === 'remove' ? 'นำสินค้าออกจากกลุ่มแล้ว' : 'บันทึกการจัดกลุ่มสินค้าแล้ว');
      });
      return;
    } else if (kind === 'stock') {
      modalForm(`ตั้งจำนวนเริ่มต้น / คงเหลือ (${picked.size} สินค้า)`, `
        <div class="notice">สินค้าที่ตั้งสต็อกแล้วจะปรับยอดคงเหลือทันที ส่วนสินค้าที่เพิ่มใหม่จะบันทึกเป็นสต็อกเริ่มต้น</div>
        <label class="stack">จำนวน<input class="field" name="stock" type="number" min="0" step="any" required></label>`, async form => {
        const value = Number(form.get('stock'));
        if (!Number.isFinite(value) || value < 0) throw new Error('จำนวนสต็อกไม่ถูกต้อง');
        await setSelectedStock(value);
      });
    } else if (kind === 'deactivate') {
      await deactivateSelectedProducts();
    } else if (kind === 'category') {
      modalForm(`แก้ไข / ย้ายหมวดหมู่ (${picked.size} สินค้า)`, `
        <label class="stack">หมวดหมู่ที่มีอยู่<select class="field" name="target"><option value="">— สร้างใหม่ —</option>${options(state.categories)}</select></label>
        <label class="stack">ชื่อใหม่ (เมื่อสร้างใหม่)<input class="field" name="name"></label>
        <label class="stack">หมวดหมู่หลัก (กรณีสร้างใหม่)<select class="field" name="parent"><option value="">— ไม่มี (สร้างเป็นกลุ่มหลัก) —</option>${options(state.categories.filter(category => !category.parentId))}</select></label>
        <div class="notice">กำหนดหมวดเดียวให้สินค้าที่เลือก แทนหมวดเดิมทั้งหมด (ไม่กระทบกลุ่มการ์ด)</div>`, async form => {
        let id = form.get('target'), created = null;
        if (!id) { created = addCategory({ name: form.get('name'), parentId: form.get('parent') || null }); id = created.id; }
        await applyBulk(product => { product.categoryIds = [id]; }, created);
      });
    } else if (kind === 'min') {
      modalForm(`สต็อกขั้นต่ำ (${picked.size} สินค้า)`, '<label class="stack">จำนวนขั้นต่ำ<input class="field" name="min" type="number" min="0" step="any" required></label>', async form => {
        const min = Number(form.get('min'));
        if (!(min >= 0)) throw new Error('จำนวนไม่ถูกต้อง');
        await applyBulk(product => { product.minStockAlert = min; });
      });
    } else {
      modalForm(`เพิ่มหน่วยย่อย (${picked.size} สินค้า)`, `
        <label class="stack">ชื่อหน่วยย่อย<input class="field" name="name" required placeholder="เช่น เมตร"></label>
        <label class="stack">1 หน่วยหลัก แบ่งได้กี่หน่วยย่อย<input class="field" name="ratio" type="number" min="0" step="any" required></label>
        <label class="stack">ราคาต่อหน่วยย่อย (เว้นว่าง = ราคาหลัก ÷ จำนวน)<input class="field" name="price" type="number" min="0" step="0.01"></label>`, async form => {
        const name = String(form.get('name')).trim(), ratio = Number(form.get('ratio')), entered = String(form.get('price')).trim();
        if (!name || !(ratio > 0)) throw new Error('กรุณาระบุชื่อและจำนวนให้ถูกต้อง');
        await applyBulk(product => {
          const variants = (product.variants || []).filter(item => item.active !== false);
          if (!variants.length) return false;
          let added = false;
          for (const variant of variants) {
            if ((variant.fractions || []).some(fraction => normalizeName(fraction.name) === normalizeName(name))) continue;
            const price = entered ? Number(entered) : roundMoney(Number(variant.price) / ratio);
            if (!Number.isFinite(price) || price < 0) throw new Error('ราคาหน่วยย่อยไม่ถูกต้อง');
            variant.fractions = [...(variant.fractions || []), { id:newId(), name, ratio, price, barcode:'' }];
            added = true;
          }
          return added;
        });
      });
    }
  }

  function refreshProductGroupsBar() {
    const host = $('product-groups-bar');
    if (!host) return;
    const groups = getProductGroups();
    host.innerHTML = groups.length ? groups.map(group => {
      const count = (group.productIds || []).filter(id => state.products.some(p => p.id === id && p.active !== false)).length;
      return `<span class="product-group-pill"><b>${esc(group.name)}</b><small>${count} สินค้า</small><button type="button" class="btn small" data-group-edit="${esc(group.id)}">จัดการ</button></span>`;
    }).join('') : '<span class="muted">ยังไม่มีกลุ่มสินค้า</span>';
  }

  async function manageProductGroup(groupId) {
    const groups = getProductGroups();
    const group = groups.find(item => item.id === groupId);
    if (!group) return;
    const action = prompt(`จัดการกลุ่ม “${group.name}”\\nพิมพ์ 1 เปลี่ยนชื่อ, 2 นำสินค้าที่เลือกออกจากกลุ่ม, 3 ลบกลุ่ม (ไม่ลบสินค้า), 4 เปลี่ยน URL รูปการ์ด`);
    if (action === '1') {
      const name = prompt('ชื่อกลุ่มใหม่', group.name)?.trim();
      if (!name) return;
      if (groups.some(item => item.id !== groupId && normalizeName(item.name) === normalizeName(name))) throw new Error('ชื่อกลุ่มซ้ำ');
      group.name = name;
    } else if (action === '2') {
      if (!picked.size) return alert('เลือกสินค้าที่ต้องการนำออกจากกลุ่มก่อน');
      group.productIds = (group.productIds || []).filter(id => !picked.has(id));
    } else if (action === '4') {
      const url = prompt('URL รูปการ์ดกลุ่ม (เว้นว่างเพื่อใช้รูปสินค้า)', group.imageUrl || '');
      if (url === null) return;
      group.imageUrl = url.trim();
    } else if (action === '3') {
      if (!confirm(`ลบกลุ่ม “${group.name}” หรือไม่? สินค้าจะยังอยู่ในระบบ`)) return;
      saveProductGroups(groups.filter(item => item.id !== groupId));
      refreshProductGroupsBar(); renderSaleProducts(); await safeSync(); return;
    } else return;
    saveProductGroups(groups);
    renderSaleProducts(); refreshProductGroupsBar(); await safeSync();
  }

  function renderProductFilterOptions() {
    const groupFilter = $('product-group-filter');
    const categoryFilter = $('product-category-filter');
    const groupValue = groupFilter.value;
    const categoryValue = categoryFilter.value;
    const groups = getProductGroups();
    groupFilter.innerHTML = '<option value="">ทุกกลุ่ม</option>' + groups.map(category =>
      `<option value="${esc(category.id)}">${esc(category.name)}</option>`
    ).join('');
    categoryFilter.innerHTML = '<option value="">ทุกหมวดหมู่</option>' + state.categories.map(category =>
      `<option value="${esc(category.id)}">${esc(categoryLabel(category))}</option>`
    ).join('');
    groupFilter.value = groups.some(category => category.id === groupValue) ? groupValue : '';
    categoryFilter.value = state.categories.some(category => category.id === categoryValue) ? categoryValue : '';
  }

  function isMissingPrice(value) {
    const text = String(value ?? '').trim();
    return !text || !Number.isFinite(Number(text)) || Number(text) <= 0;
  }

  function renderColumnOptions() {
    $('product-column-options').innerHTML = PRODUCT_COLUMNS.map(column =>
      `<label><input type="checkbox" data-product-column="${column.id}" ${visibleColumns.has(column.id) ? 'checked' : ''}> ${esc(column.label)}</label>`
    ).join('');
  }

  function renderProductTableHead() {
    $('product-table-head').innerHTML = '<th><input type="checkbox" id="bulk-page" aria-label="เลือกทั้งหน้า" style="width:22px;height:22px"></th>' +
      PRODUCT_COLUMNS.filter(column => visibleColumns.has(column.id)).map(column => `<th>${esc(column.label)}</th>`).join('') +
      '<th>จัดการ</th>';
  }

  function renderProducts() {
    renderProductFilterOptions();
    renderProductTableHead();
    const query = ($('product-filter').value || '').trim().toLocaleLowerCase('th');
    const groupId = $('product-group-filter').value;
    const categoryId = $('product-category-filter').value;
    const statusFilter = $('product-status-filter').value;
    const priceFilter = $('product-price-filter').value;
    const costFilter = $('product-cost-filter').value;
    const imageFilter = $('product-image-filter').value;
    const groupProductIds = groupId ? new Set(getProductGroups().find(group => group.id === groupId)?.productIds || []) : null;
    const rows = state.products.flatMap(product => ((product.variants || []).length ? product.variants : [{ id:'', name:'', missing:true }]).map(variant => ({ product, variant }))).filter(({product,variant}) =>
      (!statusFilter || (statusFilter === 'active' ? product.active !== false : product.active === false)) &&
      (!query || [product.name,product.code,variant.name,variant.barcode,variant.sku,...(product.tags || [])].some(value => String(value || '').toLocaleLowerCase('th').includes(query))) &&
      (!groupProductIds || groupProductIds.has(product.id)) &&
      (!categoryId || (product.categoryIds || []).includes(categoryId)) &&
      (priceFilter !== 'missing' || isMissingPrice(variant.price)) &&
      (costFilter !== 'missing' || isMissingPrice(variant.costPrice)) &&
      (!imageFilter || (imageFilter === 'has-image' ? !!String(variant.imageUrl || variant.imageLocalData || product.imageUrl || product.imageLocalData || '').trim() : !String(product.imageUrl || '').trim()))
    );
    rows.sort((a, b) => {
      const getValue = row => sortColumn === 'name' ? row.product.name : sortColumn === 'code' ? row.product.code || row.variant.sku || row.variant.barcode : row.variant[sortColumn];
      const left = getValue(a), right = getValue(b);
      const comparison = sortColumn === 'price' || sortColumn === 'stock'
        ? Number(left || 0) - Number(right || 0)
        : sortCollator.compare(String(left || ''), String(right || ''));
      return (sortDescending ? -comparison : comparison);
    });
    const pageSize = Number($('product-page-size').value || 25);
    const pageCount = Math.max(1,Math.ceil(rows.length / pageSize));
    productPage = Math.min(productPage,pageCount);
    const visible = rows.slice((productPage-1)*pageSize,productPage*pageSize);
    $('product-table').innerHTML = visible.map(row => row.variant.missing ? `<tr><td class="col-pick"><input type="checkbox" data-pick="${esc(row.product.id)}" ${picked.has(row.product.id) ? 'checked' : ''}></td><td colspan="${visibleColumns.size}"><b>${esc(row.product.name)}</b><div class="muted">${esc(row.product.code || '')} · ยังไม่มีรุ่น / หน่วยขาย</div></td><td><button class="btn small" data-add-variant="${esc(row.product.id)}">เพิ่มรุ่น</button></td></tr>` : `<tr><td class="col-pick"><input type="checkbox" data-pick="${esc(row.product.id)}" ${picked.has(row.product.id) ? 'checked' : ''} style="width:22px;height:22px"></td>${PRODUCT_COLUMNS.filter(column => visibleColumns.has(column.id)).map(column => `<td class="col-${column.id}">${cellHtml(column.id, row, cellContext())}</td>`).join('')}<td><div class="product-row-actions"><button class="btn small" data-edit-product="${esc(row.product.id)}" data-edit-variant="${esc(row.variant.id)}">แก้ไข</button><button class="btn small" data-adjust-stock="${esc(row.variant.id)}">สต็อก</button><details class="product-more"><summary class="btn small" aria-label="คำสั่งเพิ่มเติม">⋯</summary><div><button class="btn small" data-add-variant="${esc(row.product.id)}">เพิ่มรุ่น</button><button class="btn small" data-toggle-variant="${esc(row.variant.id)}">${row.variant.active === false ? 'เปิดรุ่น' : 'ปิดรุ่น'}</button><button class="btn small danger" data-delete-product="${esc(row.product.id)}">ลบสินค้า</button></div></details></div></td></tr>`).join('') || `<tr><td colspan="${visibleColumns.size + 2}" class="empty">ไม่มีสินค้า</td></tr>`;
    pageIds = [...new Set(visible.map(row => row.product.id))];
    filteredIds = rows.map(row => row.product.id);
    updateBulkBar();
    $('product-filter-clear').disabled = !query && !groupId && !categoryId && !statusFilter && !priceFilter && !costFilter && !imageFilter;
    $('product-page-label').textContent = `แสดง ${rows.length ? (productPage-1)*pageSize+1 : 0}-${Math.min(productPage*pageSize,rows.length)} จาก ${rows.length} รุ่นสินค้า · หน้า ${productPage}/${pageCount}`;
    $('product-page-prev').disabled = productPage <= 1;
    $('product-page-next').disabled = productPage >= pageCount;
  }

  const cellContext = () => ({ esc, categories:state.categories, categoryLabel });
  const syncSoon = debounce(() => Promise.resolve(safeSync()).catch(() => {}), 1200);

  function findVariant(variantId) {
    for (const product of state.products) {
      const variant = (product.variants || []).find(item => item.id === variantId);
      if (variant) return { product, variant };
    }
    return {};
  }

  // วาดใหม่เฉพาะช่องของสินค้าที่แก้ (ไม่วาดทั้งตาราง โฟกัสจึงไม่หลุดตอนกด Tab ไปช่องถัดไป)
  function refreshProductCells(product, field) {
    for (const element of $('product-table').querySelectorAll('[data-field]')) {
      const found = findVariant(element.dataset.variant);
      if (found.product !== product || element.dataset.field !== field) continue;
      element.value = field === 'status' ? (product.active === false ? 'inactive' : 'active')
        : field === 'category' ? ((product.categoryIds || []).length > 1 ? '__keep' : product.categoryIds?.[0] || '')
        : ({ name:product.name, code:product.code, minimum:product.minStockAlert || 0, variant:found.variant.name, barcode:found.variant.barcode,
             price:found.variant.price, cost:found.variant.costPrice, stock:found.variant.stock ?? 0 })[field] ?? '';
    }
    for (const note of $('product-table').querySelectorAll('[data-note]')) {
      const found = findVariant(note.dataset.note);
      if (found.product === product) note.textContent = rowNotes(product, found.variant);
    }
  }

  let stockPinUntil = 0; // ยืนยันครั้งเดียวใช้ได้ 5 นาที สำหรับแก้สต็อกทีละรายการ
  async function setStock(product, variant, value, mode, reason) {
    if (Date.now() > stockPinUntil) {
      if (!await requirePin(state, 'แก้สต็อก')) { renderProducts(); return; }
      stockPinUntil = Date.now() + 300000;
    }
    const rollback = captureState(product);
    const nextStock = mode === 'SET' ? value : Number(variant.stock || 0) + value;
    const operation = variant.stockSeeded ? { type:'adjust-stock', args:{ p_variant_id:variant.id, p_mode:mode, p_value:value, p_reason:reason, p_op_ref:newId() } } : null;
    if (!operation) variant.openingStock = nextStock;
    variant.stock = nextStock;
    bumpDataVersion();
    try {
      if (operation) await commitOperationState(operation, { products:[product], meta:false });
      else await saveState({ products:[product], meta:false });
    } catch (error) { rollback(); bumpDataVersion(); throw error; }
  }

  async function commitCell(element) {
    const { field } = element.dataset;
    const { product, variant } = findVariant(element.dataset.variant);
    if (!product) return;
    try {
      if (field === 'stock') {
        const value = Number(element.value);
        if (!element.value.trim() || !Number.isFinite(value) || value < 0) throw new Error('จำนวนสต็อกต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป');
        if (value === Number(variant.stock || 0)) return;
        await setStock(product, variant, value, 'SET', 'แก้จากตารางสินค้า');
      } else if (field === 'status') {
        if (element.value !== 'active' && !await requirePin(state, 'เลิกขายสินค้า')) return renderProducts();
        product.editRev = (product.editRev || 0) + 1;
        await setProductsAvailability([product], element.value === 'active', { redraw:false });
      } else {
        if (!applyCellEdit(state.products, product, variant, field, element.value)) return refreshProductCells(product, field);
        bumpDataVersion();
        await saveState({ products:[product], meta:false });
      }
      refreshProductCells(product, field);
      element.classList.add('saved');
      setTimeout(() => element.classList.remove('saved'), 900);
      renderSaleProducts();
      syncSoon();
    } catch (error) {
      refreshProductCells(product, field);
      showError(error);
    }
  }

  async function saveImage(product, dataUrl) {
    product.imageLocalData = dataUrl; product.imageUrl = dataUrl; product.imageRemoteUrl = ''; product.imageRemoved = !dataUrl;
    product.dirty = true; product.editRev = (product.editRev || 0) + 1;
    bumpDataVersion();
    await saveState({ products:[product], meta:false });
    for (const holder of $('product-table').querySelectorAll('[data-image]')) {
      if (holder.dataset.image === product.id) holder.outerHTML = cellHtml('image', { product, variant:product.variants[0] }, cellContext());
    }
    renderSaleProducts();
    syncSoon();
  }

  function chooseImage(productId) {
    const picker = document.createElement('input');
    picker.type = 'file'; picker.accept = 'image/*';
    picker.onchange = async () => {
      const product = state.products.find(item => item.id === productId);
      if (!product || !picker.files?.[0]) return;
      try { await saveImage(product, await compressImageToDataUrl(picker.files[0])); }
      catch (error) { showError(error); }
    };
    picker.click();
  }

  async function handleTableClick(event) {
    const button = event.target.closest('button');
    if (!button) return;
    const data = button.dataset;
    if (data.pickImage) return chooseImage(data.pickImage);
    if (data.removeImage) {
      const product = state.products.find(item => item.id === data.removeImage);
      if (product && confirm(`เอารูปของ "${product.name}" ออก?`)) await saveImage(product, '');
    } else if (data.editProduct) editProduct(data.editProduct, data.editVariant);
    else if (data.addVariant) addMissingVariant(data.addVariant);
    else if (data.adjustStock) await adjustStock(data.adjustStock);
    else if (data.deleteProduct) await deleteProductPermanently(data.deleteProduct);
    else if (data.toggleVariant) {
      const { product, variant } = findVariant(data.toggleVariant);
      if (!product) return;
      variant.active = variant.active === false;
      product.dirty = true; product.editRev = (product.editRev || 0) + 1;
      bumpDataVersion();
      await saveState({ products:[product], meta:false });
      renderProducts(); renderSaleProducts(); syncSoon();
    }
  }

  async function adjustStock(variantId) {
    const product = state.products.find(item => item.variants.some(variant => variant.id === variantId));
    const variant = product?.variants.find(item => item.id === variantId);
    if (!product || !variant) return;
    const mode = (prompt(`ปรับสต็อก ${product.name} (${variant.name})\nพิมพ์ ADD เพื่อเพิ่ม หรือ SET เพื่อตั้งยอดใหม่`, 'ADD') || '').toUpperCase();
    if (!['ADD','SET'].includes(mode)) return;
    const enteredValue = prompt(mode === 'ADD' ? 'จำนวนที่ต้องการเพิ่ม/ลด (ใช้ค่าติดลบเพื่อลด)' : 'จำนวนคงเหลือใหม่', String(mode === 'ADD' ? 1 : variant.stock));
    if (enteredValue === null || !enteredValue.trim()) return;
    const value = Number(enteredValue);
    if (!Number.isFinite(value) || (mode === 'SET' && value < 0)) return alert('จำนวนสต็อกไม่ถูกต้อง');
    const rollback = captureState(product);
    const nextStock = mode === 'SET' ? value : Number(variant.stock || 0) + value;
    if (!Number.isFinite(nextStock) || nextStock < 0) return alert('จำนวนสต็อกคงเหลือห้ามติดลบ');
    if (mode === 'ADD' && value === 0) return alert('จำนวนที่ปรับต้องไม่เป็น 0');
    const reason = prompt('เหตุผลในการปรับสต็อก', 'ตรวจนับสินค้า') || 'ปรับสต็อก';
    await setStock(product, variant, value, mode, reason);
    renderProducts(); renderSaleProducts(); await safeSync();
  }

  async function compressImageToDataUrl(file) {
    if (!file || !/^image\//i.test(file.type || '')) throw new Error('กรุณาเลือกไฟล์รูปภาพ');
    const bitmap = await createImageBitmap(file);
    try {
      const scale = Math.min(1, 1000 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d', { alpha:false });
      context.fillStyle = '#fff'; context.fillRect(0,0,canvas.width,canvas.height);
      context.drawImage(bitmap,0,0,canvas.width,canvas.height);
      let quality = .78, blob;
      for (let attempt=0; attempt<5; attempt++) {
        blob = await new Promise((resolve,reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('บีบอัดรูปไม่สำเร็จ')), 'image/jpeg', quality));
        if (blob.size <= 350 * 1024) break;
        quality = Math.max(.45, quality - .08);
      }
      if (blob.size > 600 * 1024) throw new Error('รูปภาพมีขนาดใหญ่เกินไป กรุณาเลือกภาพที่เล็กลง');
      return await new Promise((resolve,reject) => {
        const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(reader.error); reader.readAsDataURL(blob);
      });
    } finally { bitmap.close?.(); }
  }

  function addMissingVariant(productId) {
    const product = state.products.find(item => item.id === productId);
    if (!product) return;
    modalForm(`เพิ่มรุ่น/หน่วยให้ ${product.name || 'สินค้า'}`, `
      <label class="stack">ชื่อรุ่น / หน่วย<input class="field" name="name" required value="ปกติ"></label>
      <label class="stack">บาร์โค้ด<input class="field" name="barcode"></label>
      <div class="form-grid"><label class="stack">ราคาขาย<input class="field" name="price" type="number" min="0" step="0.01" required></label><label class="stack">ราคาทุน<input class="field" name="cost" type="number" min="0" step="0.0001" required></label><label class="stack">สต็อก<input class="field" name="stock" type="number" min="0" step="0.0001" value="0" required></label></div>`, async form => {
      const name = String(form.get('name') || '').trim();
      if (!name) throw new Error('กรุณาระบุชื่อรุ่นหรือหน่วย');
      const price = roundMoney(parseNonNegative(form.get('price'), 'ราคาขาย'));
      const cost = parseNonNegative(form.get('cost'), 'ราคาทุน');
      const stock = parseNonNegative(form.get('stock'), 'สต็อก');
      const barcode = String(form.get('barcode') || '').trim();
      assertUniqueBarcode(barcode);
      product.variants ||= [];
      product.variants.push({
        id:newId(), name, barcode, sku:'', price, costPrice:cost, openingCostPrice:cost,
        stock, openingStock:stock, stockSeeded:false, active:true, fractions:[]
      });
      product.dirty = true; product.editRev = (product.editRev || 0) + 1;
      bumpDataVersion();
      await saveState({ products:[product], meta:false });
      renderProducts(); renderSaleProducts(); await safeSync();
    });
  }

  async function deleteProductPermanently(productId) {
    const index = state.products.findIndex(item => item.id === productId);
    if (index < 0) return;
    const product = state.products[index];
    if (!confirm(`ลบสินค้า "${product.name || 'ไม่มีชื่อ'}" ออกจากเครื่องและฐานข้อมูลจริงหรือไม่? การลบย้อนกลับไม่ได้ แต่ประวัติการขาย/รับสินค้าจะยังคงอยู่`)) return;
    if (!await requirePin(state, 'ลบสินค้าถาวร')) return;

    const operation = { type:'delete-entity', args:{ p_kind:'product-permanent', p_id:product.id, p_note:'ลบสินค้าจากหน้าจัดการสินค้า' } };
    state.products.splice(index, 1);
    try {
      const queued = await commitOperationState(operation, { del:{ products:[product.id] }, meta:false });
      operation.id = queued.id;
    } catch (error) {
      state.products.splice(index, 0, product);
      throw error;
    }

    picked.delete(product.id);
    bumpDataVersion();
    renderProducts();
    renderSaleProducts();
    await safeSync();

    const queued = (await listQueuedOperations()).find(item => item.id === operation.id);
    if (queued?.status === 'failed') alert(`ลบสินค้าออกจากเครื่องแล้ว แต่ฐานข้อมูลปฏิเสธการลบ: ${queued.lastError || 'กรุณาตรวจสอบรายการซิงก์ที่ผิดพลาด'}`);
    else if (queued) alert('ลบสินค้าออกจากเครื่องแล้ว รอซิงก์เพื่อลบออกจากฐานข้อมูลจริง');
    else alert('ลบสินค้าออกจากเครื่องและฐานข้อมูลจริงแล้ว');
  }

  function editProduct(id, variantId, fractionId = '') {
    const product = state.products.find(item => item.id === id);
    const variant = product?.variants?.find(item => item.id === variantId) || product?.variants?.[0];
    if (!product || !variant) return;
    const selectedFraction = variant.fractions?.find(item => item.id === fractionId);
    modalForm('แก้ไขสินค้า', `
      <label class="stack">ชื่อสินค้า<input class="field" name="name" required value="${esc(product.name)}"></label>
      <label class="stack">รหัสสินค้า<input class="field" name="code" value="${esc(product.code || '')}"></label>
      <label class="stack">ชื่อรุ่น / หน่วย<input class="field" name="variantName" required value="${esc(variant.name || '')}"></label>
      <label class="stack">บาร์โค้ดรุ่นหลัก<input class="field" name="barcode" value="${esc(variant.barcode || '')}"></label>
      <label class="stack">รูปสินค้า<input class="field" name="image" type="file" accept="image/*"></label>
      ${categoryFields(product)}
      <div class="form-grid"><label class="stack">ราคาทุน<input class="field" id="edit-product-cost" name="cost" type="number" min="0" step="0.0001" value="${variant.costPrice}"></label><label class="stack">กำไร (%)<input class="field" id="edit-product-margin" name="margin" type="number" min="0" step="0.01" placeholder="เช่น 30"></label><label class="stack">ราคาขาย<input class="field" id="edit-product-price" name="price" type="number" min="0" step="0.01" value="${variant.price}"></label><div class="stack"><span class="muted" style="font-size:12px">คำนวณจากต้นทุน + กำไร</span><button type="button" class="btn" id="edit-calculate-price">คำนวณราคาขาย</button></div></div>
      <div class="notice">ขายแยกหน่วยย่อยสำหรับรุ่นหลัก: ระบุอัตราส่วนว่าหน่วยย่อยกี่หน่วยเท่ากับ 1 หน่วยหลัก</div>
      <label class="row"><input type="checkbox" id="edit-fraction-enabled" name="fractionEnabled" ${variant.fractions?.length ? 'checked' : ''}> <span>เปิดสินค้าแบ่งขายเป็นหน่วยย่อย</span></label>
      <div id="edit-fraction-fields" class="form-grid ${variant.fractions?.length ? '' : 'hidden'}"><button type="button" class="btn small primary wide" id="edit-add-subunit">+ เพิ่มหน่วยย่อย</button><label class="stack">ชื่อหน่วยย่อย<input class="field" name="fractionName" value="${esc(selectedFraction?.name || '')}" placeholder="เช่น ครึ่งชิ้น"></label><label class="stack">อัตราส่วน (1 หน่วยหลัก = ? หน่วยย่อย)<input class="field" name="fractionRatio" type="number" min="0.000001" step="0.000001" value="${selectedFraction ? esc(selectedFraction.ratio) : ''}" placeholder="เช่น 2"></label><label class="stack">ราคาขายหน่วยย่อย<input class="field" name="fractionPrice" type="number" min="0" step="0.01" value="${selectedFraction ? esc(selectedFraction.price) : ''}" placeholder="เช่น 15"></label><label class="stack">บาร์โค้ดหน่วยย่อย<input class="field" name="fractionBarcode" value="${esc(selectedFraction?.barcode || '')}"></label></div>
      <div class="notice">เพิ่มรุ่นสินค้าใหม่ (ถ้ามี)</div>
      <div class="form-grid"><label class="stack">ชื่อรุ่นใหม่<input class="field" name="newVariantName"></label><label class="stack">ราคาขายรุ่นใหม่<input class="field" name="newVariantPrice" type="number" min="0" step="0.01"></label><label class="stack">ราคาทุนรุ่นใหม่<input class="field" name="newVariantCost" type="number" min="0" step="0.0001"></label><label class="stack">บาร์โค้ดรุ่นใหม่<input class="field" name="newVariantBarcode"></label></div>`, async form => {
      const name = String(form.get('name') || '').trim();
      const variantName = String(form.get('variantName') || '').trim();
      const code = String(form.get('code') || '').trim();
      const barcode = String(form.get('barcode') || '').trim();
      if (!name) throw new Error('กรุณาระบุชื่อสินค้า');
      if (!variantName) throw new Error('กรุณาระบุชื่อรุ่นหรือหน่วย');
      const cost = parseNonNegative(form.get('cost'), 'ราคาทุน');
      const price = parseNonNegative(form.get('price'), 'ราคาขาย', cost);
      assertUniqueProductCode(code, product.id);
      assertUniqueBarcode(barcode, product.id, variant.id);
      const fractionName = String(form.get('fractionName') || '').trim();
      let fraction = null;
      if (form.get('fractionEnabled') && fractionName) {
        const ratio = Number(form.get('fractionRatio'));
        if (!Number.isFinite(ratio) || ratio <= 0) throw new Error('อัตราส่วนหน่วยย่อยต้องมากกว่า 0');
        const enteredFractionPrice = String(form.get('fractionPrice') || '').trim();
        const fractionPrice = enteredFractionPrice
          ? parseNonNegative(enteredFractionPrice, 'ราคาขายหน่วยย่อย')
          : roundMoney(price / ratio);
        if ((variant.fractions || []).some(item => item.id !== selectedFraction?.id && item.name.trim().toLocaleLowerCase('th') === fractionName.toLocaleLowerCase('th'))) {
          throw new Error('ชื่อหน่วยย่อยนี้มีอยู่แล้ว');
        }
        const fractionBarcode = String(form.get('fractionBarcode') || '').trim();
        if (selectedFraction) assertUniqueFractionBarcode(fractionBarcode, product.id, variant.id, selectedFraction.id);
        else assertUniqueBarcode(fractionBarcode, product.id);
        fraction = { id:selectedFraction?.id || newId(), name:fractionName, ratio, price:roundMoney(fractionPrice), barcode:fractionBarcode };
      } else if (form.get('fractionEnabled') && !fractionName && (selectedFraction || !(variant.fractions || []).length)) {
        throw new Error('กรุณาระบุชื่อหน่วยย่อย');
      }
      const newVariantName = String(form.get('newVariantName') || '').trim();
      let newVariant = null;
      if (newVariantName) {
        const newPrice = parseNonNegative(form.get('newVariantPrice'), 'ราคาขายรุ่นใหม่');
        const newCost = parseNonNegative(form.get('newVariantCost'), 'ราคาทุนรุ่นใหม่', cost);
        const newBarcode = String(form.get('newVariantBarcode') || '').trim();
        assertUniqueBarcode(newBarcode, product.id);
        newVariant = { id:newId(), name:newVariantName, barcode:newBarcode, sku:'', price:roundMoney(newPrice), costPrice:newCost, openingCostPrice:newCost, stock:0, openingStock:0, stockSeeded:false, active:true, fractions:[] };
      }
      if (!form.get('fractionEnabled')) variant.fractions = [];
      const imageFile = form.get('image');
      const imageData = imageFile?.size ? await compressImageToDataUrl(imageFile) : null;
      product.categoryIds = readCategoryChoice(form, product); product.tags = readTags(form);
      product.name = name; product.code = code; product.dirty = true; product.editRev = (product.editRev || 0) + 1;
      if (imageData) { product.imageLocalData = imageData; product.imageUrl = imageData; product.imageRemoteUrl = ''; }
      variant.name = variantName;
      variant.barcode = barcode;
      if (Number(variant.costPrice) !== Number(cost)) variant.costEdited = true;
      variant.costPrice = cost; variant.price = roundMoney(price); if (!variant.stockSeeded) variant.openingCostPrice = cost;
      if (fraction) {
        variant.fractions ||= [];
        if (selectedFraction) {
          const index = variant.fractions.findIndex(item => item.id === selectedFraction.id);
          variant.fractions[index] = fraction;
        } else variant.fractions.push(fraction);
      }
      if (newVariant) product.variants.push(newVariant);
      bumpDataVersion();
      await saveState({ products:[product], meta:false }); renderProducts(); renderSaleProducts(); await safeSync();
    });
    $('edit-fraction-enabled')?.addEventListener('change', event => {
      $('edit-fraction-fields').classList.toggle('hidden', !event.target.checked);
    });
    $('edit-add-subunit')?.addEventListener('click', () => {
      $('edit-fraction-fields').classList.remove('hidden');
      $('edit-fraction-enabled').checked = true;
      document.querySelector('[name="fractionName"]')?.focus();
    });
    $('edit-calculate-price')?.addEventListener('click', () => {
      try {
        const cost = $('edit-product-cost').value;
        const margin = $('edit-product-margin').value;
        if (String(margin).trim() === '') throw new Error('กรุณาระบุกำไรเป็นเปอร์เซ็นต์');
        $('edit-product-price').value = calculateSellingPrice(cost, margin);
      } catch (error) { showError(error); }
    });
  }

  function addProductDialog() {
    modalForm('เพิ่มสินค้า', `
      <label class="stack">ชื่อสินค้า<input class="field" name="name" required></label>
      <label class="stack">รหัสสินค้า<input class="field" name="code"></label>
      <label class="stack">บาร์โค้ด<input class="field" name="barcode"></label>
      <div class="form-grid"><label class="stack">ราคาทุน<input class="field" id="add-product-cost" name="cost" type="number" min="0" step="0.0001" value="0"></label><label class="stack">กำไร (%)<input class="field" id="add-product-margin" name="margin" type="number" min="0" step="0.01" placeholder="เช่น 30"></label><label class="stack">ราคาขาย<input class="field" id="add-product-price" name="price" type="number" min="0" step="0.01" placeholder="เว้นว่างเพื่อใช้ราคาทุน"></label><div class="stack"><span class="muted" style="font-size:12px">คำนวณจากต้นทุน + กำไร</span><button type="button" class="btn" id="add-calculate-price">คำนวณราคาขาย</button></div><label class="stack">สต็อกเริ่มต้น<input class="field" name="stock" type="number" min="0" step="0.0001" value="0"></label><label class="stack">หน่วย / รุ่น<input class="field" name="variant" value="ปกติ"></label></div>
      <label class="row"><input type="checkbox" id="add-fraction-enabled" name="fractionEnabled"> <span>เปิดสินค้าแบ่งขายเป็นหน่วยย่อย</span></label>
      <div id="add-fraction-fields" class="form-grid hidden"><button type="button" class="btn small primary wide" id="add-subunit">+ เพิ่มหน่วยย่อย</button><label class="stack">ชื่อหน่วยย่อย<input class="field" name="fractionName" placeholder="เช่น แผง / แพ็ก"></label><label class="stack">อัตราส่วน (1 หน่วยหลัก = ? หน่วยย่อย)<input class="field" name="fractionRatio" type="number" min="0.000001" step="0.000001" placeholder="เช่น 12"></label><label class="stack">ราคาขายหน่วยย่อย<input class="field" name="fractionPrice" type="number" min="0" step="0.01"></label><label class="stack">บาร์โค้ดหน่วยย่อย<input class="field" name="fractionBarcode"></label></div>
      ${categoryFields()}`, async form => {
      assertUniqueProductCode(form.get('code'));
      assertUniqueBarcode(form.get('barcode'));
      const fractionName = String(form.get('fractionName') || '').trim();
      const fractions = [];
      if (form.get('fractionEnabled') && fractionName) {
        const ratio = Number(form.get('fractionRatio'));
        if (!Number.isFinite(ratio) || ratio <= 0) throw new Error('อัตราส่วนหน่วยย่อยต้องมากกว่า 0');
        const cost = parseNonNegative(form.get('cost'), 'ราคาทุน');
        const mainPriceText = String(form.get('price') || '').trim();
        const mainPrice = mainPriceText ? parseNonNegative(mainPriceText, 'ราคาขาย', cost) : cost;
        const fractionPriceText = String(form.get('fractionPrice') || '').trim();
        const fractionPrice = fractionPriceText ? parseNonNegative(fractionPriceText, 'ราคาขายหน่วยย่อย') : roundMoney(mainPrice / ratio);
        const fractionBarcode = String(form.get('fractionBarcode') || '').trim();
        assertUniqueBarcode(fractionBarcode);
        fractions.push({ name:fractionName, ratio, price:fractionPrice, barcode:fractionBarcode });
      } else if (form.get('fractionEnabled') && !fractionName) {
        throw new Error('กรุณาระบุชื่อหน่วยย่อย');
      }
      const product = addProduct({ name:form.get('name'), code:form.get('code'), price:form.get('price'), costPrice:form.get('cost'), stock:form.get('stock'), variantName:form.get('variant'), categoryIds:readCategoryChoice(form), tags:readTags(form), barcode:form.get('barcode'), fractions });
      await saveState({ products:[product], meta:false }); renderProducts(); renderSaleProducts(); await safeSync();
    });
    $('add-fraction-enabled')?.addEventListener('change', event => {
      $('add-fraction-fields').classList.toggle('hidden', !event.target.checked);
    });
    $('add-subunit')?.addEventListener('click', () => {
      $('add-fraction-fields').classList.remove('hidden');
      $('add-fraction-enabled').checked = true;
      document.querySelector('[name="fractionName"]')?.focus();
    });
    $('add-calculate-price')?.addEventListener('click', () => {
      try {
        const cost = $('add-product-cost').value;
        const margin = $('add-product-margin').value;
        if (String(margin).trim() === '') throw new Error('กรุณาระบุกำไรเป็นเปอร์เซ็นต์');
        $('add-product-price').value = calculateSellingPrice(cost, margin);
      } catch (error) { showError(error); }
    });
  }

  async function importProductsCsv(file) {
    const parsed = parseProductCsv(await readCsvText(file), state.products, newId, roundMoney);
    const { missingCostCount, zeroPriceCount } = parsed;
    const { fresh:imported, repeated } = splitExistingNames(parsed.products, state.products);
    if (repeated.length && !confirm(`มี ${repeated.length} สินค้าที่ชื่อซ้ำกับในระบบ กด "ตกลง" เพื่อข้ามรายการซ้ำและนำเข้า ${imported.length} รายการ หรือ "ยกเลิก" เพื่อไม่นำเข้าเลย`)) return;
    if (!imported.length) return alert('ไม่มีสินค้าใหม่ให้นำเข้า (ชื่อซ้ำกับในระบบทั้งหมด)');
    // จับคู่ชื่อหมวดหมู่กับที่มีอยู่ ถ้ายังไม่มีให้สร้างใหม่
    const newCategories = [];
    for (const product of imported) {
      const { categoryName, subCategoryName } = product;
      delete product.categoryName; delete product.subCategoryName;
      if (!categoryName) continue;
      const findOrAdd = (name, parentId) => {
        let category = state.categories.find(item => normalizeName(item.name) === normalizeName(name) && (item.parentId || null) === (parentId || null));
        if (!category) { category = addCategory({ name, parentId }); newCategories.push(category); }
        return category;
      };
      let category = findOrAdd(categoryName, null);
      if (subCategoryName) category = findOrAdd(subCategoryName, category.id);
      product.categoryIds = [category.id];
    }
    state.products.unshift(...imported);
    bumpDataVersion();
    await saveState({ products:imported, categories:newCategories, meta:false }); renderCategories(); renderSettings(); renderProducts(); renderSaleProducts();
    await safeSync();
    const waiting = imported.filter(product => !product.serverSynced).length;
    const uploadNote = waiting ? ` · ยังไม่ขึ้นฐานข้อมูล ${waiting} รายการ (บันทึกในเครื่องแล้ว ดูสาเหตุที่ปุ่มซิงก์)` : ' · ขึ้นฐานข้อมูลแล้ว';
    alert(`นำเข้าสินค้าจาก CSV แล้ว ${imported.length} รายการสินค้า${uploadNote} · ไม่มีทุน ${missingCostCount} รุ่น · ราคาขายเป็น 0 ${zeroPriceCount} รุ่น`);
  }

  function exportProductsCsv() {
    if (state.products.some(p => (p.categoryIds || []).length > 1) && !confirm('มีสินค้าหลายหมวดเดิม CSV จะเว้นหมวดของรายการเหล่านั้น กรุณาสำรองข้อมูลฉบับเต็มก่อน ส่งออกต่อหรือไม่?')) return;
    const rows = [['ชื่อสินค้า','รหัสสินค้า','รุ่น','บาร์โค้ด','ราคาขาย','ราคาทุน','คงเหลือ','หมวดหมู่หลัก','หมวดหมู่รอง','ป้ายกำกับ'], ...getVariantRows().map(({product,variant}) => {
      const ids = product.categoryIds || [];
      const cat = ids.length === 1 ? state.categories.find(c => c.id === ids[0]) : null;
      const parent = cat?.parentId ? state.categories.find(c => c.id === cat.parentId) : null;
      return [product.name,product.code,variant.name,variant.barcode,variant.price,variant.costPrice,variant.stock,parent?.name || cat?.name || '',parent ? cat.name : '',(product.tags || []).join(', ')];
    })];
    const csv = '\ufeff' + rows.map(row => row.map(value => `"${String(value ?? '').replaceAll('"','""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], {type:'text/csv;charset=utf-8'}));
    const anchor = document.createElement('a'); anchor.href=url; anchor.download='SMART-POS-products.csv'; anchor.click(); URL.revokeObjectURL(url);
  }

  function init() {
    renderColumnOptions();
    $('product-sort').value = sortColumn;
    $('product-sort-direction').textContent = sortDescending ? '↓ มากไปน้อย' : '↑ น้อยไปมาก';
    $('product-sort-direction').setAttribute('aria-label', sortDescending ? 'เรียงจากมากไปน้อย' : 'เรียงจากน้อยไปมาก');
    $('product-sort').addEventListener('change', event => {
      sortColumn = event.target.value;
      localStorage.setItem('smart-pos-product-sort', sortColumn);
      productPage = 1;
      renderProducts();
    });
    $('product-sort-direction').addEventListener('click', () => {
      sortDescending = !sortDescending;
      localStorage.setItem('smart-pos-product-sort-direction', sortDescending ? 'desc' : 'asc');
      $('product-sort-direction').textContent = sortDescending ? '↓ มากไปน้อย' : '↑ น้อยไปมาก';
      $('product-sort-direction').setAttribute('aria-label', sortDescending ? 'เรียงจากมากไปน้อย' : 'เรียงจากน้อยไปมาก');
      productPage = 1;
      renderProducts();
    });
    $('product-column-options').addEventListener('change', event => {
      const columnId = event.target.dataset.productColumn;
      if (!columnId) return;
      if (event.target.checked === false && visibleColumns.size === 1) {
        event.target.checked = true;
        return alert('ต้องแสดงอย่างน้อย 1 คอลัมน์');
      }
      event.target.checked ? visibleColumns.add(columnId) : visibleColumns.delete(columnId);
      localStorage.setItem(columnStorageKey, [...visibleColumns].join(','));
      renderProducts();
    });
    $('product-filter').addEventListener('input', debounce(() => { productPage = 1; renderProducts(); }, 250));
    ['product-group-filter','product-category-filter','product-status-filter','product-price-filter','product-cost-filter','product-image-filter'].forEach(id => {
      $(id).addEventListener('change', () => { productPage = 1; renderProducts(); });
    });
    $('product-filter-clear').addEventListener('click', () => {
      $('product-filter').value = '';
      ['product-group-filter','product-category-filter','product-status-filter','product-price-filter','product-cost-filter','product-image-filter'].forEach(id => { $(id).value = ''; });
      productPage = 1;
      renderProducts();
    });
    $('product-page-size').addEventListener('change', () => { productPage = 1; renderProducts(); });
    $('product-page-prev').onclick = () => { productPage = Math.max(1,productPage-1); renderProducts(); };
    $('product-page-next').onclick = () => { productPage++; renderProducts(); };
    $('product-table').addEventListener('change', event => {
      const id = event.target.dataset.pick;
      if (!id) return;
      event.target.checked ? picked.add(id) : picked.delete(id);
      renderProducts();
    });
    $('product-table').addEventListener('change', event => {
      if (event.target.dataset.field) commitCell(event.target);
    });
    $('product-table').addEventListener('click', event => { handleTableClick(event).catch(error => showError(error)); });
    // Enter = ลงแถวถัดไปคอลัมน์เดิม, Esc = คืนค่าเดิม
    $('product-table').addEventListener('keydown', event => {
      const field = event.target.dataset.field;
      if (!field || event.target.tagName !== 'INPUT') return;
      if (event.key === 'Escape') { const { product } = findVariant(event.target.dataset.variant); if (product) refreshProductCells(product, field); }
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      const next = event.target.closest('tr').nextElementSibling?.querySelector(`[data-field="${field}"]`);
      if (next) next.focus(); else event.target.blur();
    });
    $('product-table-head').addEventListener('change', event => {
      if (event.target.id !== 'bulk-page') return;
      pageIds.forEach(id => event.target.checked ? picked.add(id) : picked.delete(id));
      renderProducts();
    });
    $('bulk-all').onclick = () => { filteredIds.forEach(id => picked.add(id)); renderProducts(); };
    $('bulk-clear').onclick = () => { picked.clear(); renderProducts(); };
    document.querySelectorAll('[data-bulk]').forEach(button => button.onclick = () => openBulk(button.dataset.bulk).catch(error => showError(error)));
    $('product-groups-bar')?.addEventListener('click', event => {
      const button = event.target.closest('[data-group-edit]');
      if (!button) return;
      manageProductGroup(button.dataset.groupEdit).catch(error => showError(error));
    });
    $('product-add').onclick = addProductDialog;
    $('product-import').onclick = () => $('product-import-file').click();
    $('product-import-file').onchange = async event => {
      const file = event.target.files?.[0];
      if (!file) return;
      try { await importProductsCsv(file); } catch (error) { showError(error); }
      event.target.value = '';
    };
    $('product-export').onclick = exportProductsCsv;
  }

  return { renderProducts, init, addProductDialog, importProductsCsv, editProduct, addMissingVariant };
}
