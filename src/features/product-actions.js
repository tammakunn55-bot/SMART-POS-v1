// Extracted product domain/UI operations. Dependencies are injected by products.js.
export function createProductActions(ctx) {
  const { $, state, saveState, bumpDataVersion, commitOperationState, safeSync, renderProducts, renderSaleProducts, newId, requirePin, captureState, findVariant, alert, prompt, confirm, picked, listQueuedOperations } = ctx;
  let stockPinUntil = 0; // PIN ใช้ซ้ำได้ 5 นาทีสำหรับการปรับสต็อกทีละรายการ

  async function setStock(product, variant, value, mode, reason) {
    value = Number(value);
    if (!product || !variant || !['ADD','SET'].includes(mode) || !Number.isFinite(value) || (mode === 'SET' && value < 0)) {
      throw new Error('ข้อมูลการปรับสต็อกไม่ถูกต้อง');
    }
    const nextStockCheck = mode === 'SET' ? value : Number(variant.stock || 0) + value;
    if (!Number.isFinite(nextStockCheck) || nextStockCheck < 0 || (mode === 'ADD' && value === 0)) {
      throw new Error('จำนวนสต็อกคงเหลือไม่ถูกต้อง');
    }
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
    if ($('modal-root')) $('modal-root').innerHTML = '';
    bumpDataVersion();
    renderProducts();
    renderSaleProducts();
    await safeSync();

    const queued = (await listQueuedOperations()).find(item => item.id === operation.id);
    if (queued?.status === 'failed') alert(`ลบสินค้าออกจากเครื่องแล้ว แต่ฐานข้อมูลปฏิเสธการลบ: ${queued.lastError || 'กรุณาตรวจสอบรายการซิงก์ที่ผิดพลาด'}`);
    else if (queued) alert('ลบสินค้าออกจากเครื่องแล้ว รอซิงก์เพื่อลบออกจากฐานข้อมูลจริง');
    else alert('ลบสินค้าออกจากเครื่องและฐานข้อมูลจริงแล้ว');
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
    const nextStock = mode === 'SET' ? value : Number(variant.stock || 0) + value;
    if (!Number.isFinite(nextStock) || nextStock < 0) return alert('จำนวนสต็อกคงเหลือห้ามติดลบ');
    if (mode === 'ADD' && value === 0) return alert('จำนวนที่ปรับต้องไม่เป็น 0');
    const reason = prompt('เหตุผลในการปรับสต็อก', 'ตรวจนับสินค้า') || 'ปรับสต็อก';
    await setStock(product, variant, value, mode, reason);
    renderProducts(); renderSaleProducts(); await safeSync();
  }

  return { setStock, deleteProductPermanently, adjustStock };
}
