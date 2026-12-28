// รวมข้อมูลแบบ 3 ทาง: base (ค่าล่าสุดที่ตรงกับเซิร์ฟเวอร์) · local (เครื่องนี้) · server
const text = value => String(value ?? '');
const num = value => String(Number(value || 0));

// แปลงสินค้าเป็นรายการ field → ค่า (ไม่รวมสต็อกและรูป)
export function productDef(product) {
  const def = {
    name: text(product.name), code: text(product.code), min: num(product.minStockAlert),
    active: String(product.active !== false), tags: JSON.stringify(product.tags || []), cats: [...(product.categoryIds || [])].sort().join(',')
  };
  for (const v of product.variants || []) {
    const k = `v:${v.id}:`;
    def[`${k}name`] = text(v.name || 'ปกติ'); def[`${k}barcode`] = text(v.barcode); def[`${k}sku`] = text(v.sku);
    def[`${k}price`] = num(v.price); def[`${k}active`] = String(v.active !== false); def[`${k}cost`] = num(v.costPrice);
    for (const f of v.fractions || []) def[`${k}f:${f.id}`] = JSON.stringify([text(f.name), Number(f.ratio), Number(f.price || 0), text(f.barcode)]);
  }
  return def;
}

// ชนกัน = เซิร์ฟเวอร์เปลี่ยนจาก base และค่าในเครื่องไม่ตรงกับเซิร์ฟเวอร์
export function productConflict(base, local, server) {
  if (!base) return false;
  const skipCost = new Set((local.variants || []).filter(v => !v.costEdited).map(v => `v:${v.id}:cost`));
  const mine = productDef(local), theirs = productDef(server);
  return Object.keys({ ...base, ...mine, ...theirs })
    .some(key => !skipCost.has(key) && theirs[key] !== base[key] && theirs[key] !== mine[key]);
}

export function productUnchanged(base, local) {
  if (!base || (local.variants || []).some(v => v.costEdited)) return false;
  const mine = productDef(local);
  return Object.keys({ ...base, ...mine }).every(key => key.endsWith(':cost') || mine[key] === base[key]);
}

export const pick = (row, fields) => Object.fromEntries(fields.map(field => [field, row[field] ?? '']));
export const FIELDS = {
  categories: ['name', 'parentId', 'icon', 'color', 'displayOrder'],
  customers: ['name', 'phone', 'address', 'creditLimit', 'active'],
  suppliers: ['name', 'phone', 'address']
};

// แก้คนละ field ไม่ทับกัน; แก้ field เดียวกันทั้งสองเครื่อง → เครื่องที่ส่งทีหลังชนะ
export function mergeFields(base, local, server, fields) {
  return Object.fromEntries(fields.map(f => [f, !base || text(local[f]) !== text(base[f]) ? local[f] : server[f]]));
}

export function mergeGroups(base, local, remote) {
  const split = list => {
    const meta = new Map(), member = new Map();
    for (const g of list || []) {
      meta.set(g.id, JSON.stringify([text(g.name).trim(), text(g.imageUrl)]));
      for (const id of g.productIds || []) member.set(id, g.id);
    }
    return { meta, member };
  };
  const b = base ? split(base) : null, l = split(local), r = split(remote);
  const merge = key => {
    const out = new Map();
    for (const id of new Set([...l[key].keys(), ...r[key].keys(), ...(b ? b[key].keys() : [])])) {
      // ไม่มี base (อัปเกรดจากรุ่นเก่า): ยึดเซิร์ฟเวอร์ แล้วเติมเฉพาะรายการใหม่ในเครื่อง ไม่ลบอะไร
      const value = !b ? (r[key].get(id) ?? l[key].get(id))
        : l[key].get(id) !== b[key].get(id) ? l[key].get(id) : r[key].get(id);
      if (value !== undefined) out.set(id, value);
    }
    return out;
  };
  const meta = merge('meta'), member = merge('member');
  return [...meta].map(([id, value]) => {
    const [name, imageUrl] = JSON.parse(value);
    return { id, name, imageUrl, productIds: [...member].filter(([, g]) => g === id).map(([p]) => p) };
  });
}
