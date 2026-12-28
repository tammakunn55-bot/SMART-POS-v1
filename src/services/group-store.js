// ที่เก็บกลุ่มสินค้าในเครื่อง พร้อมธง "ยังไม่ส่ง" และ base สำหรับรวมข้อมูล
export const GROUP_KEY = 'smart-pos-product-groups';
const read = key => { try { const v = JSON.parse(localStorage.getItem(key)); return Array.isArray(v) ? v : null; } catch { return null; } };
export const readGroups = () => read(GROUP_KEY) || [];
export const readGroupBase = () => read(`${GROUP_KEY}:base`);
export const groupsDirty = () => localStorage.getItem(`${GROUP_KEY}:dirty`) === '1';
export function writeGroups(groups, { base, dirty }) {
  localStorage.setItem(GROUP_KEY, JSON.stringify(groups));
  if (base) localStorage.setItem(`${GROUP_KEY}:base`, JSON.stringify(base));
  if (dirty) localStorage.setItem(`${GROUP_KEY}:dirty`, '1'); else localStorage.removeItem(`${GROUP_KEY}:dirty`);
}
export function clearGroups() { for (const suffix of ['', ':base', ':dirty']) localStorage.removeItem(GROUP_KEY + suffix); }
export const groupsFromRows = (groups, items) => groups.map(g => ({
  id: g.id, name: g.name, imageUrl: g.cover_image || '',
  productIds: items.filter(i => i.group_id === g.id).map(i => i.product_id)
}));
