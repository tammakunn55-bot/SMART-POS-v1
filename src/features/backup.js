import { backupParts, joinBackupParts } from './backup-stream.js';
// สำรองและกู้คืนข้อมูล
// รับสิ่งที่ต้องใช้ผ่านพารามิเตอร์ (dependency injection) ไม่อ้างตัวแปรของ app.js โดยตรง
export function createBackup({ $, TABLES, bumpDataVersion, getProductGroups, productManagement, queueAdd, queueClear, queueList, refreshReportsIfVisible, renderCart, renderCategories, renderCustomers, renderSettings, renderSaleProducts, safeSync, saveProductGroups, saveState, state, todayKey }) {
let backupBusy = false;
let session = null;
let ready = null;
function saveReadyBackup() {
  if (!ready) return;
  const url = URL.createObjectURL(ready.file);
  const link = document.createElement('a');
  link.href = url; link.download = ready.name;
  document.body.appendChild(link); link.click(); link.remove();
  const last = ready.last; ready = null;
  setTimeout(() => URL.revokeObjectURL(url), 600000);
  const button = $('backup-data');
  if (last) { session = null; if (button) button.textContent = 'สำรองข้อมูล'; }
  else if (button) button.textContent = 'เตรียมส่วนถัดไป';
}
async function downloadBackup() {
  if (backupBusy) return;
  const button = $('backup-data');
  if (ready) { saveReadyBackup(); return; }
  backupBusy = true;
  if (button) { button.disabled = true; button.textContent = 'กำลังเตรียมส่วนสำรอง…'; }
  try {
    if (!session) {
      const queue = await queueList();
      const payload = { format:'SMART-POS-BACKUP', version:100, exportedAt:new Date().toISOString(), state, productGroups:getProductGroups(), queue };
      session = { index:0, id:todayKey() + '-' + Date.now(), iterator:backupParts(payload) };
    }
    const result = await session.iterator.next();
    if (result.done) throw new Error('ไม่พบส่วนสำรอง');
    const part = result.value; session.index++;
    ready = { file:part.file, last:part.last, name:`SMART-POS-${session.id}-part-${String(session.index).padStart(6,'0')}${part.last ? '-end' : ''}.part` };
    if (button) button.textContent = `ดาวน์โหลดส่วน ${session.index}${part.last ? ' (สุดท้าย)' : ''}`;
  } catch (error) {
    session = null; ready = null;
    if (button) button.textContent = 'สำรองข้อมูล';
    throw error;
  } finally { backupBusy = false; if (button) button.disabled = false; }
}
async function restoreBackup(file) {
  const input = await joinBackupParts(Array.isArray(file) ? file : [file]);
  const backup = JSON.parse(await input.text());
  if (backup?.format !== 'SMART-POS-BACKUP' || !backup.state || !Array.isArray(backup.state.products) || !Array.isArray(backup.state.categories)) throw new Error('ไฟล์สำรองไม่ใช่รูปแบบ SMART-POS ที่รองรับ');
  if (!confirm('กู้คืนข้อมูลจากไฟล์นี้หรือไม่? ข้อมูลปัจจุบันในเครื่องจะถูกแทนที่ แต่ข้อมูลบน Supabase จะไม่ถูกลบ')) return;
  const currentOwnerId = state.ownerId;
  const restored = structuredClone(backup.state);
  Object.assign(state, restored);
  state.ownerId = currentOwnerId || restored.ownerId;
  // Restore is local recovery, not an instruction to overwrite Supabase.
  // Preserve sync and stock-seeding metadata from the backup; do not mark every
  // record dirty or reset opening-stock flags simply because it was restored.
  state.categories = (state.categories || []).map(c => ({ ...c }));
  state.products = (state.products || []).map(p => ({ ...p, variants:(p.variants || []).map(v => ({ ...v })) }));
  state.customers = (state.customers || []).map(c => ({ ...c }));
  state.suppliers = (state.suppliers || []).map(s => ({ ...s }));
  for (const name of Object.keys(TABLES)) state[name] ||= [];
  state.cart ||= []; state.heldBills ||= []; state.pendingReturns ||= [];
  state.pullCursors = {}; state.reportCache = null;
  if (Array.isArray(backup.productGroups)) saveProductGroups(backup.productGroups);
  bumpDataVersion();
  await queueClear();
  for (const operation of (backup.queue || [])) await queueAdd({ ...operation, id:undefined, status:'pending', tries:0, createdAt:Date.now() });
  await saveState({ products:true, categories:true, customers:true, suppliers:true, bills:true, salesHistory:true, cashEntries:true, purchaseHistory:true, payables:true });
  renderCategories(); renderSaleProducts(); productManagement.renderProducts(); renderCustomers(); renderSettings(); renderCart(); refreshReportsIfVisible();
  // Do not launch a bulk upload as a side effect of restoring a backup.
  // The owner can inspect the restored data and explicitly sync afterward.
  alert('กู้คืนข้อมูลในเครื่องแล้ว ข้อมูลบน Supabase ยังไม่ถูกแก้ไข กรุณาตรวจสอบข้อมูลก่อนสั่งซิงก์');
}

  return { downloadBackup, restoreBackup };
}
