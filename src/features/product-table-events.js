// Event delegation for the product grid. Keeps DOM wiring out of the domain module.
export function bindProductTableEvents({ $, picked, pageIds, filteredIds, updateBulkBar, commitCell, handleTableClick, showError, findVariant, refreshProductCells, openBulk }) {
  $('product-table').addEventListener('change', event => {
    const id = event.target.dataset.pick;
    if (!id) return;
    event.target.checked ? picked.add(id) : picked.delete(id);
    updateBulkBar();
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
    pageIds().forEach(id => event.target.checked ? picked.add(id) : picked.delete(id));
    $('product-table').querySelectorAll('[data-pick]').forEach(input => { input.checked = picked.has(input.dataset.pick); });
    updateBulkBar();
  });
  $('bulk-all').onclick = () => { filteredIds().forEach(id => picked.add(id)); $('product-table').querySelectorAll('[data-pick]').forEach(input => { input.checked = picked.has(input.dataset.pick); }); updateBulkBar(); };
  $('bulk-clear').onclick = () => { picked.clear(); $('product-table').querySelectorAll('[data-pick]').forEach(input => { input.checked = false; }); updateBulkBar(); };
}
