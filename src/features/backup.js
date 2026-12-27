import { prepareBackupFile } from './backup-stream.js';
// สำรองและกู้คืนข้อมูล
// รับสิ่งที่ต้องใช้ผ่านพารามิเตอร์ (dependency injection) ไม่อ้างตัวแปรของ app.js โดยตรง
export function createBackup({ idbWrite, buildStateWriteOps, requirePin, $, TABLES, bumpDataVersion, getProductGroups, productManagement, queueAdd, queueClear, queueList, refreshReportsIfVisible, renderCart, renderCategories, renderCustomers, renderSettings, renderSaleProducts, safeSync, saveProductGroups, saveState, state, todayKey }) {
let backupBusy = false;
let readyBackup = null;
function saveReadyBackup() {
  if (!readyBackup) return;
  const link = document.createElement('a');
  link.href = readyBackup.url;
  link.download = readyBackup.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  const old = readyBackup;
  readyBackup = null;
  const button = $('backup-data');
  if (button) button.textContent = 'สำรองข้อมูล';
  // Keep the file available while the browser handles the download.
  // Do not delete a disk-backed file immediately after clicking.
  setTimeout(() => { URL.revokeObjectURL(old.url); old.cleanup?.(); }, 600000);
}
async function downloadBackup() {
  if (backupBusy) return;
  const button = $('backup-data');
  // A second user gesture permits downloads on browsers that block delayed clicks.
  if (readyBackup) { saveReadyBackup(); return; }
  const original = button?.textContent || 'สำรองข้อมูล';
  backupBusy = true;
  if (button) { button.disabled = true; button.textContent = 'กำลังสำรองข้อมูล…'; }
  try {
    await new Promise(resolve => setTimeout(resolve, 0));
    const queue = await queueList();
    const payload = { format:'SMART-POS-BACKUP', version:100, exportedAt:new Date().toISOString(), state, productGroups:getProductGroups(), queue };
    const progress = count => {
      if (button) button.textContent = `กำลังสำรอง… ${count} รายการ`;
    };
    const prepared = await prepareBackupFile(payload, progress);
    readyBackup = { url:URL.createObjectURL(prepared.file), cleanup:prepared.cleanup, name:`SMART-POS-backup-${todayKey()}.json` };
    if (button) button.textContent = 'ดาวน์โหลดไฟล์สำรอง';
  } catch (error) {
    if (button) button.textContent = original;
    throw error;
  } finally {
    backupBusy = false;
    if (button) button.disabled = false;
  }
}

async function restoreBackup(file) {
  const backup = JSON.parse(await file.text());
  if (backup?.format !== 'SMART-POS-BACKUP' || !backup.state || !Array.isArray(backup.state.products) || !Array.isArray(backup.state.categories)) throw new Error('ไฟล์สำรองไม่ใช่รูปแบบ SMART-POS ที่รองรับ');
  for (const [name, keyPath] of Object.entries(TABLES)) {
    const rows = backup.state[name] ?? [];
    if (!Array.isArray(rows) || rows.some(row => row?.[keyPath] == null)) throw new Error(`ไฟล์สำรองเสียหาย: ตาราง ${name}`);
  }
  const queue = backup.queue ?? [];
  if (!Array.isArray(queue) || queue.some(operation => !operation?.type)) throw new Error('ไฟล์สำรองเสียหาย: คิวซิงก์');
  if ((await queueList()).length) throw new Error('ยังมีรายการค้างซิงก์ในเครื่องนี้ กรุณาซิงก์หรือจัดการให้หมดก่อนกู้คืน เพื่อไม่ให้บิลหาย');
  if (!confirm('กู้คืนข้อมูลจากไฟล์นี้หรือไม่? ข้อมูลในเครื่องจะถูกแทนที่ และการซิงก์จะพักไว้จนกว่าคุณจะยืนยัน')) return;
  if (!await requirePin(state, 'กู้คืนข้อมูล')) return;

  const previous = { ...state };
  const restored = structuredClone(backup.state);
  Object.assign(state, restored, { ownerId: previous.ownerId || restored.ownerId, ownerPinHash: previous.ownerPinHash });
  for (const name of Object.keys(TABLES)) state[name] ||= [];
  state.cart ||= []; state.heldBills ||= []; state.pendingReturns ||= []; state.cancelledOps ||= [];
  state.pullCursors = {}; state.reportCache = null; state.syncPaused = true;
  // คำสั่งลบที่ค้างในไฟล์เก่าจะไม่ถูกนำกลับมาทำซ้ำ
  const now = Date.now();
  const restoredQueue = queue.filter(operation => operation.type !== 'delete-entity')
    .map((operation, index) => ({ ...operation, id: operation.id || crypto.randomUUID(), status:'pending', tries:0, createdAt: now + index }));
  try {
    // ทรานแซกชันเดียว: สำเร็จทั้งหมดหรือไม่เปลี่ยนอะไรเลย
    await idbWrite([
      ...buildStateWriteOps(Object.fromEntries(Object.keys(TABLES).map(name => [name, true]))),
      { store:'queue', clear:true, put:restoredQueue }
    ]);
  } catch (error) {
    Object.assign(state, previous);
    throw error;
  }
  if (Array.isArray(backup.productGroups)) saveProductGroups(backup.productGroups);
  bumpDataVersion();
  renderCategories(); renderSaleProducts(); productManagement.renderProducts(); renderCustomers(); renderSettings(); renderCart(); refreshReportsIfVisible();
  alert('กู้คืนข้อมูลในเครื่องแล้ว การซิงก์ถูกพักไว้ ตรวจข้อมูลแล้วกดปุ่มซิงก์เพื่อส่งขึ้นฐาน');
}

  return { downloadBackup, restoreBackup };
}
