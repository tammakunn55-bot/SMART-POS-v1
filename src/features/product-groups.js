// Extracted product domain/UI operations. Dependencies are injected by products.js.
export function createProductGroups(ctx) {
  const { $, esc, state, getProductGroups, normalizeName, picked, alert, prompt, confirm, saveProductGroups, renderSaleProducts, safeSync } = ctx;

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

  return { refreshProductGroupsBar, manageProductGroup };
}
