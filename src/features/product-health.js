// ตรวจข้อมูลสินค้าเชิงคุณภาพและวิเคราะห์สินค้าซ้ำ (ฟังก์ชันล้วน ไม่แตะ DOM / ฐานข้อมูล)

// ทำชื่อให้เทียบกันได้: ต่างกันแค่ช่องว่าง ตัวพิมพ์ เครื่องหมายนิ้ว หรือ x/× ถือว่าชื่อเดียวกัน
// ตัวเลขและขนาดไม่ถูกแตะ (1/2" กับ 1-1/2" ต้องเป็นคนละสินค้า)
export function normalizeName(value) {
  return String(value ?? '').normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[“”″]|''/g, '"').replace(/[‘’′]/g, "'")
    .toLocaleLowerCase('th')
    .replace(/(?<=[\d"])\s*[x×*]\s*(?=\d)/g, 'x')
    .replace(/\s+/g, ' ').trim();
}

// ชื่อเหมือนกันเป็นเพียงคำเตือน ไม่ใช่หลักฐานว่าสินค้าซ้ำ
export function findDuplicateGroups(products = []) {
  const groups = new Map();
  for (const product of products) {
    if (!product || product.active === false) continue;
    const key = normalizeName(product.name);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(product);
  }
  return [...groups].filter(([, list]) => list.length > 1)
    .map(([key, products]) => ({ key, products }));
}
const activeVariants = product => (Array.isArray(product.variants) ? product.variants : [])
  .filter(v => v && typeof v === 'object' && v.active !== false);

// คำเตือนคุณภาพข้อมูล (สินค้าที่เลิกขายแล้วไม่นับ)
export function inspectProductQuality(products = []) {
  const findings = [];
  const add = (type, product, variant, detail) => findings.push({
    type, productId: product.id || '', variantId: variant?.id || '', fractionId: '',
    productName: String(product.name || '').trim() || 'สินค้าไม่มีชื่อ', detail
  });
  for (const group of findDuplicateGroups(products)) {
    for (const product of group.products) add('product-name-duplicate', product, activeVariants(product)[0], `ชื่อสินค้าซ้ำ ${group.products.length} รายการ`);
  }
  for (const product of products) {
    if (!product || typeof product !== 'object' || product.active === false) continue;
    if (!Array.isArray(product.categoryIds) || !product.categoryIds.length)
      add('category-missing', product, null, 'ยังไม่เชื่อมหมวดหมู่');
    else if (new Set(product.categoryIds).size > 1)
      add('category-multiple', product, null, 'มีหลายหมวดเดิม กรุณาเลือกหมวดหลักเพียงหมวดเดียว');
    if (!activeVariants(product).length)
      add('no-active-variant', product, null, 'ไม่มีรุ่นที่เปิดขาย');
    if (/\uFFFD/.test(String(product.name || ''))) add('name-encoding', product, activeVariants(product)[0], 'ชื่อมีตัวอักษรเสีย (ปัญหาการเข้ารหัสไฟล์)');
    const names = new Map();
    for (const variant of activeVariants(product)) {
      const key = normalizeName(variant.name);
      if (key) names.set(key, [...(names.get(key) || []), variant]);
      const price = Number(variant.price), cost = Number(variant.costPrice);
      const label = String(variant.name || '').trim() || 'ไม่มีชื่อรุ่น';
      if (price === 0) add('price-zero', product, variant, `${label}: ราคาขายเป็น 0`);
      else if (cost > 0 && price > 0 && price < cost) add('price-below-cost', product, variant, `${label}: ราคาขาย ${price} ต่ำกว่าทุน ${cost}`);
      if (cost === 0) add('cost-zero', product, variant, `${label}: ไม่มีราคาทุน`);
    }
    for (const list of names.values()) if (list.length > 1) {
      for (const variant of list) add('variant-name-duplicate', product, variant, `ชื่อรุ่น/หน่วยซ้ำ: ${String(variant.name).trim()}`);
    }
  }
  return findings;
}

const WARNINGS = new Set(['category-missing', 'category-multiple', 'product-name-duplicate', 'price-zero', 'price-below-cost', 'cost-zero', 'variant-name-duplicate']);
export const severityOf = type => (WARNINGS.has(type) ? 'warning' : 'error');

export const TYPE_LABELS = {
  'category-missing':'ไม่มีหมวดหมู่', 'category-multiple':'มีหลายหมวดเดิม', 'no-active-variant':'ไม่มีรุ่นเปิดขาย',
  'product-name-duplicate': 'ชื่อสินค้าซ้ำ', 'price-zero': 'ราคาขายเป็น 0', 'price-below-cost': 'ขายต่ำกว่าทุน',
  'cost-zero': 'ไม่มีราคาทุน', 'variant-name-duplicate': 'ชื่อรุ่นซ้ำ', 'barcode-duplicate': 'บาร์โค้ดซ้ำ',
  'product-name':'ไม่มีชื่อสินค้า', 'variants':'ไม่มีรุ่นสินค้า', 'variant-name':'ไม่มีชื่อรุ่น',
  'variant-price':'ราคาขายไม่ถูกต้อง', 'variant-costPrice':'ต้นทุนไม่ถูกต้อง', 'variant-row':'ข้อมูลรุ่นผิดรูปแบบ',
  'fraction-list':'รายการหน่วยย่อยผิดรูปแบบ', 'fraction-row':'หน่วยย่อยผิดรูปแบบ', 'fraction-name':'ไม่มีชื่อหน่วยย่อย',
  'fraction-ratio':'อัตราส่วนหน่วยย่อยผิด', 'fraction-price':'ราคาหน่วยย่อยผิด', 'name-encoding':'ตัวอักษรเสีย',
  'product-code-duplicate': 'รหัสสินค้าซ้ำ', 'fraction-name-duplicate': 'หน่วยย่อยซ้ำ', 'variant-stock': 'สต็อกผิด'
};

export function findingsToCsv(findings) {
  // กันสูตรใน Excel: ค่าที่ขึ้นต้นด้วย = + - @ ถูกเติม ' นำหน้า
  const cell = value => { const text = String(value ?? ''); return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`; };
  const rows = [['ระดับ', 'ประเภท', 'สินค้า', 'รายละเอียด', 'รหัสภายใน'],
    ...findings.map(f => [severityOf(f.type) === 'error' ? 'ผิดพลาด' : 'ควรตรวจ', TYPE_LABELS[f.type] || f.type, f.productName, f.detail, f.productId])];
  return '\ufeff' + rows.map(row => row.map(cell).join(',')).join('\r\n');
}

// แยกสินค้าที่จะนำเข้าซึ่งชื่อซ้ำกับของเดิมออก กันการนำเข้าไฟล์เดิมสองรอบ
export function splitExistingNames(imported, existing) {
  const known = new Set(existing.map(p => normalizeName(p.name)).filter(Boolean));
  return {
    fresh: imported.filter(p => !known.has(normalizeName(p.name))),
    repeated: imported.filter(p => known.has(normalizeName(p.name)))
  };
}

export function repairProductWhitespace(products = []) {
  let repaired = 0;
  for (const product of products) {
    if (!product || typeof product !== 'object') continue;
    let changed = false;
    for (const row of [product, ...(Array.isArray(product.variants) ? product.variants : [])]) {
      if (!row || typeof row.name !== 'string') continue;
      const trimmed = row.name.trim();
      if (trimmed === row.name) continue;
      row.name = trimmed;
      repaired++;
      changed = true;
    }
    if (changed) {
      product.dirty = true;
      product.editRev = (Number(product.editRev) || 0) + 1;
    }
  }
  return { repaired };
}
