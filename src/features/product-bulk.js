// Extracted product domain/UI operations. Dependencies are injected by products.js.
export function createProductBulk(ctx) {
  const { $, esc, newId, roundMoney, addCategory, state, saveState, bumpDataVersion, commitOperationState, listQueuedOperations, safeSync, refreshFromServer, renderCategories, renderSettings, renderSaleProducts, renderProducts, modalForm, getProductGroups, saveProductGroups, picked, getPageIds, captureState, requirePin, alert, confirm, normalizeName, categoryLabel, refreshProductGroupsBar } = ctx;

  function updateBulkBar() {
    $('bulk-count').textContent = `เลือก ${picked.size.toLocaleString('th-TH')} สินค้า`;
    $('bulk-page').checked = getPageIds().length > 0 && getPageIds().every(id => picked.has(id));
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
    let mutationStarted = false;
    try {
      for (const product of products) {
        mutationStarted = true;
        if (change(product) !== false) {
          product.dirty = true;
          product.editRev = (product.editRev || 0) + 1;
          touched.push(product);
          count++;
        }
      }
      bumpDataVersion();
      await saveState({ products: touched, categories: newCategory ? [newCategory] : [], meta: false });
    } catch (error) {
      rollback();
      if (newCategory) {
        const categoryIndex = state.categories.findIndex(category => category.id === newCategory.id);
        if (categoryIndex >= 0) state.categories.splice(categoryIndex, 1);
      }
      if (mutationStarted || newCategory) bumpDataVersion();
      throw error;
    }
    picked.clear();
    renderCategories(); renderSettings(); renderSaleProducts(); renderProducts();
    safeSync();
    alert(`แก้ไขแล้ว ${count} สินค้า${count < products.length ? ` (ข้าม ${products.length - count})` : ''}`);
  }

  async function setSelectedStock(value) {
    value = Number(value);
    if (!Number.isFinite(value) || value < 0) throw new Error('จำนวนสต็อกต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป');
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
    } catch (error) { rollback(); bumpDataVersion(); throw error; }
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

  async function openBulk(kind, selection = picked) {
    if (!selection.size) return alert('กรุณาติ๊กเลือกสินค้าก่อน');
    await refreshFromServer({ throttleMs: 0 });
    const options = list => list.map(category => `<option value="${esc(category.id)}">${esc(categoryLabel(category))}</option>`).join('');
    if (kind === 'product-group') {
      const groups = getProductGroups();
      const groupOptions = groups.map(group => `<option value="${esc(group.id)}">${esc(group.name)} (${(group.productIds || []).length})</option>`).join('');
      modalForm(`จัดกลุ่มสินค้า (${selection.size} รายการ)`, `
        <label class="stack">วิธีจัดกลุ่ม<select class="field" name="mode">
          <option value="create">สร้างกลุ่มใหม่จากสินค้าที่เลือก</option>
          <option value="add">เพิ่มสินค้าเข้ากลุ่มเดิม (ย้ายออกจากกลุ่มอื่น)</option>
          <option value="move">ย้ายสินค้าไปกลุ่มอื่น (นำออกจากกลุ่มเดิม)</option>
          <option value="remove">นำสินค้าออกจากทุกกลุ่ม</option>
        </select></label>
        <label class="stack" data-group-name-wrap>ชื่อกลุ่มใหม่<input class="field" name="name" placeholder="เช่น ข้อต่อ PVC"></label>
        <label class="stack" data-group-target-wrap>เลือกกลุ่ม<select class="field" name="target"><option value="">— เลือกกลุ่ม —</option>${groupOptions}</select></label>
        <label class="stack">URL รูปการ์ดกลุ่ม (ไม่บังคับ)<input class="field" name="imageUrl" placeholder="https://..."></label>\n        <div class="notice">กลุ่มสินค้าใช้รวมการ์ดหน้าขายเท่านั้น ไม่เปลี่ยนชื่อ SKU ขนาด ราคา หรือสต็อกของแต่ละรุ่น</div>`, async form => {
        const mode = String(form.get('mode') || 'create');
        let next = getProductGroups();
        const ids = [...selection];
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
        if (selection === picked) picked.clear();
        refreshProductGroupsBar(); renderProducts(); renderSaleProducts();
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

  return { updateBulkBar, applyBulk, setSelectedStock, setProductsAvailability, deactivateSelectedProducts, openBulk };
}
