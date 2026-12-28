// กฎกลางสำหรับรหัส SKU/บาร์โค้ด/หมวดหมู่ ใช้ซ้ำได้ทุกหน้าที่แก้ไขข้อมูลสินค้า
export const normalizeProductKey = value => String(value ?? '').trim().toLocaleLowerCase('th');

export function validateUniqueSku(products, sku, { exceptProductId = null } = {}) {
  const key = normalizeProductKey(sku);
  if (!key) return true;
  for (const product of products) {
    if (product.id !== exceptProductId && normalizeProductKey(product.code) === key) throw new Error(`รหัสสินค้า/SKU ซ้ำ: ${sku}`);
    if ((product.variants || []).some(variant => normalizeProductKey(variant.sku) === key)) throw new Error(`รหัสสินค้า/SKU ซ้ำ: ${sku}`);
  }
  return true;
}

export function validateUniqueBarcode(products, barcode, { exceptProductId = null, exceptVariantId = null, exceptFractionId = null, allowCurrentVariantValues = false } = {}) {
  const key = normalizeProductKey(barcode);
  if (!key) return true;
  for (const product of products) for (const variant of product.variants || []) {
    const isCurrentVariant = product.id === exceptProductId && variant.id === exceptVariantId;
    if (!(isCurrentVariant && allowCurrentVariantValues) && [variant.barcode, variant.sku].some(value => normalizeProductKey(value) === key)) throw new Error(`บาร์โค้ดซ้ำ: ${barcode}`);
    for (const fraction of variant.fractions || []) {
      if (product.id === exceptProductId && variant.id === exceptVariantId && fraction.id === exceptFractionId) continue;
      if (normalizeProductKey(fraction.barcode) === key) throw new Error(`บาร์โค้ดซ้ำ: ${barcode}`);
    }
  }
  return true;
}

export function validateCategoryIds(categories, ids = []) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  for (const id of unique) if (!categories.some(category => category.id === id)) throw new Error('หมวดหมู่สินค้าที่เลือกไม่มีอยู่หรือถูกลบแล้ว');
  return unique;
}
