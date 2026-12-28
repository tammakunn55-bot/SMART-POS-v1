// Extracted product domain/UI operations. Dependencies are injected by products.js.
import { parseName } from './product-similar.js';

export function createProductEditor(ctx) {
  const { $, esc, state, addProduct, saveState, bumpDataVersion, safeSync, renderProducts, renderSaleProducts, modalForm, getVariantRows, getProductGroups, saveProductGroups, refreshProductGroupsBar, newId, roundMoney, requirePin, alert, confirm, prompt, normalizeName, categoryFields, readCategoryChoice, readTags, parseNonNegative, assertUniqueProductCode, assertUniqueBarcode, assertUniqueFractionBarcode, calculateSellingPrice, showError, findVariant, refreshProductCells, openBulk, deleteProductPermanently, adjustStock, captureState } = ctx;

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

  function manageProduct(productId, selectedId = '') {
    const product = state.products.find(item => item.id === productId);
    if (!product) return;
    const variants = product.variants || [];
    modalForm(`จัดการสินค้า: ${product.name}`, `
      <div class="notice">จัดการรุ่นและหน่วยขายของสินค้านี้ การปิดรุ่นจะไม่ลบประวัติหรือสต็อก</div>
      <div class="stack">${variants.map(v => `<div class="card stack"><b>${esc(v.name || 'ปกติ')} ${v.active === false ? '· ปิดรุ่น' : ''}</b>
        <span>SKU: ${esc(v.sku || '-')} · บาร์โค้ด: ${esc(v.barcode || '-')}</span>
        <span>ขาย ${esc(v.price)} · คงเหลือ ${esc(v.stock ?? 0)}</span>
        <div class="row" style="flex-wrap:wrap"><button type="button" class="btn small" data-manage-edit="${esc(v.id)}">แก้ไข</button>
        <button type="button" class="btn small" data-manage-stock="${esc(v.id)}">สต็อก</button>
        <button type="button" class="btn small" data-manage-toggle="${esc(v.id)}">${v.active === false ? 'เปิดรุ่น' : 'ปิดรุ่น (ลบจากหน้าขาย)'}</button></div></div>`).join('') || '<div>ยังไม่มีรุ่นสินค้า</div>'}</div>
      <button type="button" class="btn primary" id="manage-add-variant">+ เพิ่มรุ่น</button>
      <button type="button" class="btn" id="manage-card-group">จัดกลุ่ม / แยกการ์ดหน้าขาย</button>
      <button type="button" class="btn" id="manage-delete-product">ลบสินค้าทั้งหมด</button>`, async () => {});
    const form = $('data-form');
    form.querySelector('button[type="submit"]').hidden = true;
    form.addEventListener('click', async event => {
      const button = event.target.closest('button');
      if (!button) return;
      const d = button.dataset;
      try {
        if (button.id === 'manage-add-variant') return addMissingVariant(productId);
        if (button.id === 'manage-card-group') return await openBulk('product-group', new Set([productId]));
        if (button.id === 'manage-delete-product') {
          return await deleteProductPermanently(productId);
        }
        if (d.manageEdit) return editProduct(productId, d.manageEdit);
        if (d.manageStock) {
          $('modal-root').innerHTML = '';
          await adjustStock(d.manageStock); return manageProduct(productId, d.manageStock);
        }
        if (d.manageToggle) {
          const variant = variants.find(v => v.id === d.manageToggle);
          if (!variant) return;
          const closing = variant.active !== false;
          if (closing && state.cart.some(line => line.variantId === variant.id)) throw new Error('รุ่นนี้อยู่ในตะกร้า กรุณานำออกก่อนปิดรุ่น');
          if (closing && !confirm(`ปิดรุ่น ${variant.name} จากหน้าขาย? สต็อกและประวัติจะยังอยู่`)) return;
          button.disabled = true;
          const rollback = captureState(product);
          variant.active = !closing; product.dirty = true; product.editRev = (product.editRev || 0) + 1;
          bumpDataVersion();
          try { await saveState({ products:[product], meta:false }); } catch (error) { rollback(); bumpDataVersion(); throw error; }
          renderProducts(); renderSaleProducts(); await safeSync();
          if ($('data-form') === form) manageProduct(productId, d.manageToggle);
        }
      } catch (error) { showError(error); }
      finally { button.disabled = false; }
    });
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
      if ((product.variants || []).some(v => normalizeName(v.name) === normalizeName(name))) throw new Error('ชื่อรุ่นนี้มีอยู่แล้ว');
      const rollback = captureState(product);
      product.variants ||= [];
      product.variants.push({
        id:newId(), name, barcode, sku:'', price, costPrice:cost, openingCostPrice:cost,
        stock, openingStock:stock, stockSeeded:false, active:true, fractions:[]
      });
      product.dirty = true; product.editRev = (product.editRev || 0) + 1;
      bumpDataVersion();
      try { await saveState({ products:[product], meta:false }); } catch (error) { rollback(); bumpDataVersion(); throw error; }
      renderProducts(); renderSaleProducts(); await safeSync();
    });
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
      if ((product.variants || []).some(v => v.id !== variant.id && normalizeName(v.name) === normalizeName(variantName))) throw new Error('ชื่อรุ่นนี้มีอยู่แล้ว');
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
        else assertUniqueFractionBarcode(fractionBarcode, product.id, variant.id, '');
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
        if ((product.variants || []).some(v => normalizeName(v.name) === normalizeName(newVariantName))) throw new Error('ชื่อรุ่นนี้มีอยู่แล้ว');
        assertUniqueBarcode(newBarcode);
        if (newBarcode && [barcode, String(form.get('fractionBarcode') || '')].some(x => normalizeName(x) === normalizeName(newBarcode))) throw new Error('บาร์โค้ดรุ่นใหม่ซ้ำกับรุ่นที่กำลังแก้ไข');
        newVariant = { id:newId(), name:newVariantName, barcode:newBarcode, sku:'', price:roundMoney(newPrice), costPrice:newCost, openingCostPrice:newCost, stock:0, openingStock:0, stockSeeded:false, active:true, fractions:[] };
      }
      const rollback = captureState(product);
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
      try {
        await saveState({ products:[product], meta:false });
      } catch (error) {
        rollback(); bumpDataVersion(); throw error;
      }
      renderProducts(); renderSaleProducts(); await safeSync();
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
    const groups = getProductGroups();
    modalForm('เพิ่มสินค้า', `
      <label class="stack">ชื่อสินค้า<input class="field" name="name" required></label>
      <label class="stack">รหัสสินค้า<input class="field" name="code"></label>
      <label class="stack">บาร์โค้ด<input class="field" name="barcode"></label>
      <div class="form-grid"><label class="stack">ราคาทุน<input class="field" id="add-product-cost" name="cost" type="number" min="0" step="0.0001" value="0"></label><label class="stack">กำไร (%)<input class="field" id="add-product-margin" name="margin" type="number" min="0" step="0.01" placeholder="เช่น 30"></label><label class="stack">ราคาขาย<input class="field" id="add-product-price" name="price" type="number" min="0" step="0.01" placeholder="เว้นว่างเพื่อใช้ราคาทุน"></label><div class="stack"><span class="muted" style="font-size:12px">คำนวณจากต้นทุน + กำไร</span><button type="button" class="btn" id="add-calculate-price">คำนวณราคาขาย</button></div><label class="stack">สต็อกเริ่มต้น<input class="field" name="stock" type="number" min="0" step="0.0001" value="0"></label><label class="stack">หน่วย / รุ่น<input class="field" name="variant" value="ปกติ"></label></div>
      <div class="card stack"><b>การ์ดร่วมในหน้าขาย (ไม่บังคับ)</b><label class="stack">การจัดกลุ่ม<select class="field" id="add-group-mode" name="groupMode"><option value="none">ไม่จัดกลุ่ม</option><option value="suggested" data-suggested-group-option hidden>ใช้กลุ่มแนะนำจากชื่อสินค้า</option><option value="create">สร้างกลุ่มใหม่</option>${groups.length ? '<option value="existing">เพิ่มในกลุ่มเดิม</option>' : ''}</select></label><div id="add-product-group-suggestion" class="notice hidden"></div><label class="stack hidden" data-new-group>ชื่อกลุ่ม<input class="field" name="groupName" placeholder="เช่น ท่อ PVC"></label><label class="stack hidden" data-new-group>รูปการ์ด (ไม่บังคับ)<input class="field" name="groupImageUrl" placeholder="https://..."></label><label class="stack hidden" data-existing-group>เลือกกลุ่ม<select class="field" name="groupTarget"><option value="">— เลือกกลุ่ม —</option>${groups.map(group => `<option value="${esc(group.id)}">${esc(group.name)}</option>`).join('')}</select></label><div class="notice">สินค้าในกลุ่มยังมีรหัส สต็อก และประวัติขายแยกกัน</div></div>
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

      const groupMode = String(form.get('groupMode') || 'none');
      const currentGroups = getProductGroups();
      const productName = String(form.get('name') || '').trim();
      let groupSpec = null;
      if (groupMode === 'create') {
        const groupName = String(form.get('groupName') || '').trim();
        if (!groupName) throw new Error('กรุณาระบุชื่อการ์ดกลุ่ม');
        if (currentGroups.some(group => normalizeName(group.name) === normalizeName(groupName))) throw new Error('ชื่อกลุ่มนี้มีอยู่แล้ว');
        groupSpec = { type:'create', id:newId(), name:groupName, imageUrl:String(form.get('groupImageUrl') || '').trim() };
      } else if (groupMode === 'existing') {
        const groupId = String(form.get('groupTarget') || '');
        if (!currentGroups.some(group => group.id === groupId)) throw new Error('กรุณาเลือกการ์ดกลุ่ม');
        groupSpec = { type:'existing', id:groupId };
      } else if (groupMode === 'suggested') {
        const base = parseName(productName).base;
        const baseKey = normalizeName(base);
        const matches = state.products.filter(product => product.active !== false
          && (product.variants || []).some(variant => variant.active !== false)
          && normalizeName(parseName(product.name).base) === baseKey);
        if (!baseKey || !matches.length) throw new Error('ไม่พบสินค้าที่ตรงกับชื่อฐาน กรุณาตรวจชื่อหรือเลือกกลุ่มเอง');
        const matchedIds = new Set(matches.map(product => product.id));
        const membershipIds = [...new Set(currentGroups
          .filter(group => (group.productIds || []).some(id => matchedIds.has(id)))
          .map(group => group.id))];
        if (membershipIds.length > 1) throw new Error('สินค้าที่ตรงกันอยู่หลายกลุ่ม กรุณาจัดการกลุ่มเดิมก่อน');
        const matchingGroup = currentGroups.find(group => group.id === membershipIds[0])
          || currentGroups.find(group => normalizeName(group.name) === baseKey);
        groupSpec = { type:'suggested', base, matchedIds:[...matchedIds], groupId:matchingGroup?.id || '', groupName:matchingGroup?.name || base };
      } else if (groupMode !== 'none') throw new Error('วิธีจัดกลุ่มสินค้าไม่ถูกต้อง');

      const product = addProduct({ name:productName, code:form.get('code'), price:form.get('price'), costPrice:form.get('cost'), stock:form.get('stock'), variantName:form.get('variant'), categoryIds:readCategoryChoice(form), tags:readTags(form), barcode:form.get('barcode'), fractions });
      let nextGroups = null;
      if (groupSpec?.type === 'create') {
        nextGroups = [...currentGroups.map(group => ({ ...group, productIds:[...(group.productIds || [])] })), {
          id:groupSpec.id, name:groupSpec.name, productIds:[product.id], imageUrl:groupSpec.imageUrl
        }];
      } else if (groupSpec?.type === 'existing') {
        nextGroups = currentGroups.map(group => ({
          ...group,
          productIds:group.id === groupSpec.id
            ? [...new Set([...(group.productIds || []), product.id])]
            : [...(group.productIds || [])]
        }));
      } else if (groupSpec?.type === 'suggested') {
        const memberIds = [...new Set([...groupSpec.matchedIds, product.id])];
        if (groupSpec.groupId) {
          nextGroups = currentGroups.map(group => ({
            ...group,
            productIds:group.id === groupSpec.groupId
              ? [...new Set([...(group.productIds || []), ...memberIds])]
              : [...(group.productIds || [])]
          }));
        } else {
          nextGroups = [...currentGroups.map(group => ({ ...group, productIds:[...(group.productIds || [])] })), {
            id:newId(), name:groupSpec.groupName, productIds:memberIds, imageUrl:''
          }];
        }
      }
      if (nextGroups) {
        try {
          saveProductGroups(nextGroups);
        } catch (error) {
          const index = state.products.findIndex(item => item.id === product.id);
          if (index >= 0) state.products.splice(index, 1);
          bumpDataVersion();
          throw error;
        }
      }
      try {
        await saveState({ products:[product], meta:false });
      } catch (error) {
        const index = state.products.findIndex(item => item.id === product.id);
        if (index >= 0) state.products.splice(index, 1);
        bumpDataVersion();
        if (nextGroups) {
          try { saveProductGroups(currentGroups); }
          catch (rollbackError) { throw new AggregateError([error, rollbackError], 'บันทึกสินค้าไม่สำเร็จ และไม่สามารถย้อนการจัดกลุ่มได้'); }
        }
        throw error;
      }
      renderProducts(); renderSaleProducts();
      if (nextGroups) refreshProductGroupsBar();
      await safeSync();
    });
    const nameInput = $('data-form')?.querySelector('[name="name"]');
    const groupModeInput = $('add-group-mode');
    const suggestionHost = $('add-product-group-suggestion');
    const suggestedOption = $('data-form')?.querySelector('[data-suggested-group-option]');
    const findSuggestedProducts = () => {
      const baseKey = normalizeName(parseName(nameInput?.value || '').base);
      if (!baseKey) return [];
      return state.products.filter(product => product.active !== false
        && (product.variants || []).some(variant => variant.active !== false)
        && normalizeName(parseName(product.name).base) === baseKey);
    };
    const updateGroupSuggestion = () => {
      const matches = findSuggestedProducts();
      if (suggestedOption) {
        suggestedOption.hidden = !matches.length;
        suggestedOption.textContent = matches.length
          ? `รวมกับกลุ่มแนะนำ (${matches.length} สินค้าชื่อฐานเดียวกัน)`
          : 'ใช้กลุ่มแนะนำจากชื่อสินค้า';
      }
      if (!matches.length && groupModeInput?.value === 'suggested') groupModeInput.value = 'none';
      if (!suggestionHost) return;
      suggestionHost.classList.toggle('hidden', !matches.length);
      suggestionHost.innerHTML = matches.length
        ? `<b>พบสินค้าใกล้เคียง</b><div>${matches.map(product => esc(product.name)).join(' · ')}</div><small>เลือก “รวมกับกลุ่มแนะนำ” เพื่อใช้การ์ดร่วมกัน โดยสินค้าแต่ละรายการยังแยกสต็อกและประวัติ</small>`
        : '';
    };
    nameInput?.addEventListener('input', updateGroupSuggestion);
    updateGroupSuggestion();
    $('data-form')?.querySelector('[name="groupMode"]')?.addEventListener('change', event => {
      document.querySelectorAll('[data-new-group]').forEach(element => element.classList.toggle('hidden', event.target.value !== 'create'));
      document.querySelectorAll('[data-existing-group]').forEach(element => element.classList.toggle('hidden', event.target.value !== 'existing'));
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

  return { compressImageToDataUrl, manageProduct, addMissingVariant, editProduct, addProductDialog };
}
