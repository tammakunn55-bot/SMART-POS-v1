// ระบบจัดการสินค้าและหมวดหมู่สินค้า
import { showError } from '../services/error-log.js';
import { captureState } from '../data/state-rollback.js';
import { splitExistingNames, normalizeName } from './product-names.js';
import { readCsvText, parseProductCsv, calculateSellingPrice } from './product-import.js';
import { repairProductWhitespace } from './product-health.js';
import { TABLE_COLUMNS as PRODUCT_COLUMNS, cellHtml, rowNotes, applyCellEdit } from './product-table.js';
import { bindProductTableEvents } from './product-table-events.js';

import { createProductBulk } from './product-bulk.js';
import { createProductGroups } from './product-groups.js';
import { compareBySize, findSimilar } from './product-similar.js';
import { createProductEditor } from './product-editor.js';
import { createProductActions } from './product-actions.js';
export { repairProductWhitespace, readCsvText, parseProductCsv, calculateSellingPrice };
import { requirePin } from './pin.js';
import { validateUniqueSku, validateUniqueBarcode, validateCategoryIds } from './product-validation.js';

export function createProducts({
  $, esc, money, newId, roundMoney, debounce, state, getDataVersion, addProduct, addCategory,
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
  let sortColumn = ['name','code','price','stock','size'].includes(savedSort) ? savedSort : 'name';
  let sortDescending = localStorage.getItem('smart-pos-product-sort-direction') === 'desc';
  const sortCollator = new Intl.Collator('th', { numeric:true, sensitivity:'base' });
  let filterOptionsSignature = null;
  let productRowsVersion = null;
  let productRowsCache = [];
  let sortedRowsCache = { version:null, column:null, descending:null, rows:[] };

  function categoryFields(product = {}) {
    const ids = product.categoryIds || [];
    const legacy = ids.length > 1;
    return `<label class="stack">หมวดหมู่สินค้า (เลือก 1 หมวด)
      <select class="field" name="categoryChoice"><option value="${legacy ? '__keep' : ''}">${legacy ? 'คงหมวดเดิมหลายหมวด — กรุณาเลือกเมื่อพร้อม' : '— ยังไม่กำหนด —'}</option>${legacy ? '<option value="">— ไม่กำหนดหมวด —</option>' : ''}${state.categories.map(c => `<option value="${esc(c.id)}" ${!legacy && ids[0] === c.id ? 'selected' : ''}>${esc(categoryLabel(c))}</option>`).join('')}</select></label>
      <label class="stack">ป้ายกำกับ (คั่นด้วยจุลภาค เช่น TOA, ขายดี)<input class="field" name="tags" value="${esc((product.tags || []).join(', '))}"></label>`;
  }
  function readCategoryChoice(form, product = {}) {
    const value = form.get('categoryChoice');
    return validateCategoryIds(state.categories, value === '__keep' ? (product.categoryIds || []) : value ? [value] : []);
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
    return validateUniqueSku(state.products, code, { exceptProductId:exceptId });
  }

  function assertUniqueBarcode(barcode, exceptProductId = null, exceptVariantId = null) {
    return validateUniqueBarcode(state.products, barcode, { exceptProductId, exceptVariantId, allowCurrentVariantValues:true });
  }

  function assertUniqueFractionBarcode(barcode, exceptProductId, exceptVariantId, exceptFractionId) {
    return validateUniqueBarcode(state.products, barcode, { exceptProductId, exceptVariantId, exceptFractionId });
  }









  function renderProductFilterOptions() {
    const groupFilter = $('product-group-filter');
    const categoryFilter = $('product-category-filter');
    const groups = getProductGroups();
    const signature = JSON.stringify([
      groups.map(group => [group.id, group.name]),
      state.categories.map(category => [category.id, category.name, category.parentId])
    ]);
    if (signature === filterOptionsSignature) return;
    const groupValue = groupFilter.value;
    const categoryValue = categoryFilter.value;
    groupFilter.innerHTML = '<option value="">ทุกกลุ่ม</option>' + groups.map(category =>
      `<option value="${esc(category.id)}">${esc(category.name)}</option>`
    ).join('');
    categoryFilter.innerHTML = '<option value="">ทุกหมวดหมู่</option>' + state.categories.map(category =>
      `<option value="${esc(category.id)}">${esc(categoryLabel(category))}</option>`
    ).join('');
    groupFilter.value = groups.some(category => category.id === groupValue) ? groupValue : '';
    categoryFilter.value = state.categories.some(category => category.id === categoryValue) ? categoryValue : '';
    filterOptionsSignature = signature;
  }

  function isMissingPrice(value) {
    const text = String(value ?? '').trim();
    return !text || !Number.isFinite(Number(text)) || Number(text) <= 0;
  }

  function collectProductRows() {
    return state.products.flatMap(product => ((product.variants || []).length ? product.variants : [{ id:'', name:'', missing:true }]).map(variant => ({
      product, variant,
      searchText:[product.name,product.code,variant.name,variant.barcode,variant.sku,...(product.tags || [])]
        .map(value => String(value || '').toLocaleLowerCase('th')).join('\u0001')
    })));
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
    const version = getDataVersion?.();
    if (version != null && version !== productRowsVersion) {
      productRowsCache = collectProductRows();
      productRowsVersion = version;
      sortedRowsCache = { version:null, column:null, descending:null, rows:[] };
    }
    const allRows = version == null
      ? collectProductRows()
      : productRowsCache;
    const sortedRows = version != null && sortedRowsCache.version === version &&
      sortedRowsCache.column === sortColumn && sortedRowsCache.descending === sortDescending
      ? sortedRowsCache.rows
      : [...allRows].sort((a, b) => {
        if (sortColumn === 'size') return (sortDescending ? -1 : 1) * compareBySize(a, b);
        const getValue = row => sortColumn === 'name' ? row.product.name : sortColumn === 'code' ? row.product.code || row.variant.sku || row.variant.barcode : row.variant[sortColumn];
        const left = getValue(a), right = getValue(b);
        const comparison = sortColumn === 'price' || sortColumn === 'stock'
          ? Number(left || 0) - Number(right || 0)
          : sortCollator.compare(String(left || ''), String(right || ''));
        return (sortDescending ? -comparison : comparison);
      });
    if (version != null && sortedRows !== sortedRowsCache.rows) {
      sortedRowsCache = { version, column:sortColumn, descending:sortDescending, rows:sortedRows };
    }
    const rows = sortedRows.filter(({product,variant,searchText}) =>
      (!statusFilter || (statusFilter === 'active' ? product.active !== false : product.active === false)) &&
      (!query || searchText.includes(query)) &&
      (!groupProductIds || groupProductIds.has(product.id)) &&
      (!categoryId || (product.categoryIds || []).includes(categoryId)) &&
      (priceFilter !== 'missing' || isMissingPrice(variant.price)) &&
      (costFilter !== 'missing' || isMissingPrice(variant.costPrice)) &&
      (!imageFilter || (imageFilter === 'has-image' ? !!String(variant.imageUrl || variant.imageLocalData || product.imageUrl || product.imageLocalData || '').trim() : !String(variant.imageUrl || variant.imageLocalData || product.imageUrl || product.imageLocalData || '').trim()))
    );
    const pageSize = Number($('product-page-size').value || 25);
    const pageCount = Math.max(1,Math.ceil(rows.length / pageSize));
    productPage = Math.min(productPage,pageCount);
    const visible = rows.slice((productPage-1)*pageSize,productPage*pageSize);
    $('product-table').innerHTML = visible.map(row => row.variant.missing ? `<tr><td class="col-pick"><input type="checkbox" data-pick="${esc(row.product.id)}" ${picked.has(row.product.id) ? 'checked' : ''}></td><td colspan="${visibleColumns.size}"><b>${esc(row.product.name)}</b><div class="muted">${esc(row.product.code || '')} · ยังไม่มีรุ่น / หน่วยขาย</div></td><td><button class="btn small" data-manage-product="${esc(row.product.id)}">จัดการสินค้า</button></td></tr>` : `<tr><td class="col-pick"><input type="checkbox" data-pick="${esc(row.product.id)}" ${picked.has(row.product.id) ? 'checked' : ''} style="width:22px;height:22px"></td>${PRODUCT_COLUMNS.filter(column => visibleColumns.has(column.id)).map(column => `<td class="col-${column.id}">${cellHtml(column.id, row, cellContext())}</td>`).join('')}<td><div class="product-row-actions"><button class="btn small" data-manage-product="${esc(row.product.id)}" data-manage-variant="${esc(row.variant.id)}">จัดการสินค้า</button></div></td></tr>`).join('') || `<tr><td colspan="${visibleColumns.size + 2}" class="empty">ไม่มีสินค้า</td></tr>`;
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


  async function commitCell(element) {
    const { field } = element.dataset;
    const { product, variant } = findVariant(element.dataset.variant);
    if (!product) return;
    const rollback = captureState(product);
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
        if (!applyCellEdit(state.products, product, variant, field, element.value, state.categories)) return refreshProductCells(product, field);
        bumpDataVersion();
        await saveState({ products:[product], meta:false });
      }
      refreshProductCells(product, field);
      element.classList.add('saved');
      setTimeout(() => element.classList.remove('saved'), 900);
      renderSaleProducts();
      syncSoon();
    } catch (error) {
      rollback();
      bumpDataVersion();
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
    } else if (data.manageProduct) manageProduct(data.manageProduct, data.manageVariant);
    else if (data.editProduct) editProduct(data.editProduct, data.editVariant);
    else if (data.addVariant) addMissingVariant(data.addVariant);
    else if (data.adjustStock) await adjustStock(data.adjustStock);
    else if (data.deleteProduct) await deleteProductPermanently(data.deleteProduct);
    else if (data.toggleVariant) {
      const found = findVariant(data.toggleVariant);
      if (found.product) manageProduct(found.product.id, data.toggleVariant);
    }
  }



  // Management is scoped to the product; each variant retains its own stock and history.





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
    $('bulk-similar-name').onclick = () => pickSimilar('name').catch(error => showError(error));
    $('bulk-similar-type').onclick = () => pickSimilar('type').catch(error => showError(error));
    bindProductTableEvents({ $, picked, pageIds:() => pageIds, filteredIds:() => filteredIds, updateBulkBar, commitCell, handleTableClick, showError, findVariant, refreshProductCells, openBulk });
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

  async function pickSimilar(mode) {
    const found = findSimilar(state.products, picked, mode);
    if (!found.length) return alert('ไม่พบสินค้าอื่นที่เข้าชุดกับรายการที่เลือก');
    const preview = found.slice(0, 20).map(product => `• ${product.name}`).join('\n');
    const more = found.length > 20 ? `\n…และอีก ${found.length - 20} รายการ` : '';
    if (!await confirm(`เลือกเพิ่ม ${found.length} สินค้า?\n\n${preview}${more}`)) return;
    found.forEach(product => picked.add(product.id));
    // เรียงตามชื่อ+ขนาด เพื่อให้ตรวจชุดที่เลือกได้ง่าย
    sortColumn = 'size';
    $('product-sort').value = 'size';
    productPage = 1;
    renderProducts();
  }

  // Cross-module calls are routed through this shared context. Factories own the
  // implementation bodies; products.js only composes modules and table/UI events.
  let bulk, groups, editor, actions;
  // Thin compatibility delegates keep existing table/event callers stable.
  const updateBulkBar = (...args) => bulk.updateBulkBar(...args);
  const compressImageToDataUrl = (...args) => editor.compressImageToDataUrl(...args);
  const applyBulk = (...args) => bulk.applyBulk(...args);
  const setSelectedStock = (...args) => bulk.setSelectedStock(...args);
  const setProductsAvailability = (...args) => bulk.setProductsAvailability(...args);
  const deactivateSelectedProducts = (...args) => bulk.deactivateSelectedProducts(...args);
  const openBulk = (...args) => bulk.openBulk(...args);
  const refreshProductGroupsBar = (...args) => groups.refreshProductGroupsBar(...args);
  const manageProductGroup = (...args) => groups.manageProductGroup(...args);
  const manageProduct = (...args) => editor.manageProduct(...args);
  const addMissingVariant = (...args) => editor.addMissingVariant(...args);
  const editProduct = (...args) => editor.editProduct(...args);
  const addProductDialog = (...args) => editor.addProductDialog(...args);
  const deleteProductPermanently = (...args) => actions.deleteProductPermanently(...args);
  const adjustStock = (...args) => actions.adjustStock(...args);
  const setStock = (...args) => actions.setStock(...args);
  const ctx = {
    $, esc, money, newId, roundMoney, debounce, state, addProduct, addCategory,
    saveState, bumpDataVersion, commitOperationState, listQueuedOperations,
    safeSync, refreshFromServer, renderCategories, renderSettings, renderSaleProducts,
    modalForm, getVariantRows, getProductGroups, saveProductGroups,
    picked, getPageIds:() => pageIds, renderProducts, captureState,
    requirePin, alert, confirm, prompt, normalizeName, categoryLabel,
    refreshProductGroupsBar,
    manageProductGroup,
    applyBulk,
    setSelectedStock,
    setProductsAvailability,
    deactivateSelectedProducts,
    openBulk,
    manageProduct,
    addMissingVariant,
    editProduct,
    addProductDialog,
    deleteProductPermanently,
    adjustStock,
    setStock,
    findVariant, refreshProductCells, assertUniqueProductCode, assertUniqueBarcode,
    assertUniqueFractionBarcode, parseNonNegative, categoryFields, readCategoryChoice,
    readTags, calculateSellingPrice,
    showError, validateUniqueSku, validateUniqueBarcode, validateCategoryIds
  };
  bulk = createProductBulk(ctx);
  groups = createProductGroups(ctx);
  editor = createProductEditor(ctx);
  actions = createProductActions(ctx);

  return {
    renderProducts, init, importProductsCsv, exportProductsCsv,
    ...bulk, ...groups, ...editor, ...actions
  };
}
