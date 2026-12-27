// ยืนยันงานสำคัญด้วย PIN เจ้าของร้าน (กันการกดพลาดหรือคนอื่นใช้เครื่อง ไม่ใช่ระบบความปลอดภัยฝั่งเซิร์ฟเวอร์)
export async function verifyPin(pin, stored) {
  const [scheme, rounds, saltHex, hashHex] = String(stored || '').split('$');
  if (scheme !== 'pbkdf2' || !saltHex || !hashHex) return false;
  const salt = Uint8Array.from(saltHex.match(/../g), x => parseInt(x, 16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(pin)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name:'PBKDF2', salt, iterations:Number(rounds), hash:'SHA-256' }, key, 256);
  return [...new Uint8Array(bits)].map(x => x.toString(16).padStart(2, '0')).join('') === hashHex;
}

function promptPin(action) {
  return new Promise(resolve => {
    const root = document.createElement('div');
    root.innerHTML = '<div class="modal" style="z-index:9999"><form class="modal-box stack"><b></b><input class="field" type="password" inputmode="numeric" autocomplete="off" aria-label="PIN เจ้าของร้าน"><div class="row"><button type="button" class="btn grow">ยกเลิก</button><button type="submit" class="btn primary grow">ยืนยัน</button></div></form></div>';
    root.querySelector('b').textContent = `ใส่ PIN เจ้าของร้าน: ${action}`;
    const done = value => { root.remove(); resolve(value); };
    root.querySelector('form').onsubmit = event => { event.preventDefault(); done(root.querySelector('input').value); };
    root.querySelector('button[type="button"]').onclick = () => done(null);
    document.body.appendChild(root);
    root.querySelector('input').focus();
  });
}

export async function requirePin(state, action) {
  if (!state.ownerPinHash) { alert('ยังไม่มีข้อมูล PIN ในเครื่อง กรุณาเปิดแอปขณะออนไลน์หนึ่งครั้ง'); return false; }
  const pin = await promptPin(action);
  if (pin === null) return false;
  if (await verifyPin(pin, state.ownerPinHash)) return true;
  alert('PIN ไม่ถูกต้อง');
  return false;
}
