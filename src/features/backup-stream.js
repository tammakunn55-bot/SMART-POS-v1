// Export JSON incrementally to an origin-private file when available.
// Never clone the entire application state or assemble it in a worker.
export async function* backupChunks(payload, progress = () => {}) {
  let count = 0;
  yield '{';
  const keys = Object.keys(payload).filter(k => payload[k] !== undefined);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i], value = payload[key];
    yield (i ? ',' : '') + JSON.stringify(key) + ':';
    if (key === 'state' && value && typeof value === 'object') {
      yield '{';
      const names = Object.keys(value).filter(k => value[k] !== undefined);
      for (let j = 0; j < names.length; j++) {
        const name = names[j], v = value[name];
        yield (j ? ',' : '') + JSON.stringify(name) + ':';
        if (Array.isArray(v)) {
          yield '[';
          for (let k = 0; k < v.length; k++) {
            yield (k ? ',' : '') + (JSON.stringify(v[k]) ?? 'null');
            if (++count % 100 === 0) progress(count);
          }
          yield ']';
        } else yield JSON.stringify(v) ?? 'null';
      }
      yield '}';
    } else if (Array.isArray(value)) {
      yield '[';
      for (let j = 0; j < value.length; j++) {
        yield (j ? ',' : '') + (JSON.stringify(value[j]) ?? 'null');
        if (++count % 100 === 0) progress(count);
      }
      yield ']';
    } else yield JSON.stringify(value) ?? 'null';
  }
  yield '}';
  progress(count);
}

export async function prepareBackupFile(payload, progress = () => {}, storage = globalThis.navigator?.storage) {
  const yieldUI = () => new Promise(resolve => setTimeout(resolve, 0));
  // OPFS keeps the output on disk rather than retaining a full JSON string/Blob.
  let directory = null;
  if (storage?.getDirectory) {
    try { directory = await storage.getDirectory(); } catch { /* use bounded fallback */ }
  }
  if (directory) {
    // Remove only stale temporary exports from this app, never database stores.
    try {
      for await (const [entryName] of directory.entries()) {
        const match = /^smartpos-backup-temp-(\d+)-[a-z0-9]+\.json$/.exec(entryName);
        if (match && Date.now() - Number(match[1]) > 86400000) {
          try { await directory.removeEntry(entryName); } catch {}
        }
      }
    } catch { /* directory enumeration is optional */ }
    const name = 'smartpos-backup-temp-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.json';
    let writer;
    try {
      const handle = await directory.getFileHandle(name, { create: true });
      // Some Safari versions expose OPFS but not writable file streams.
      // Fall back before serializing; never treat a partial disk write as a backup.
      if (typeof handle.createWritable !== 'function') {
        try { await directory.removeEntry(name); } catch {}
        return await prepareMemoryBackup(payload, progress);
      }
      writer = await handle.createWritable();
      let buffer = '', steps = 0;
      for await (const chunk of backupChunks(payload, progress)) {
        buffer += chunk;
        if (buffer.length >= 65536) { await writer.write(buffer); buffer = ''; await yieldUI(); }
        else if (++steps % 200 === 0) await yieldUI();
      }
      if (buffer) await writer.write(buffer);
      await writer.close(); writer = null;
      const file = await handle.getFile();
      return { file, cleanup: () => directory.removeEntry(name).catch(() => {}) };
    } catch (error) {
      if (writer) { try { await writer.abort(); } catch {} }
      try { await directory.removeEntry(name); } catch {}
      // OPFS may exist but be unusable in Safari. Restart from the original
      // payload, never return a partial file.
      return await prepareMemoryBackup(payload, progress);
    }
  }
  return await prepareMemoryBackup(payload, progress);
}

// Bounded fallback for browsers with no writable OPFS support.
async function prepareMemoryBackup(payload, progress) {
  const yieldUI = () => new Promise(resolve => setTimeout(resolve, 0));
  const parts = []; let bytes = 0, buffer = '', steps = 0;
  const limit = 8 * 1024 * 1024;
  const encoder = new TextEncoder();
  for await (const chunk of backupChunks(payload, progress)) {
    bytes += encoder.encode(chunk).byteLength;
    if (bytes > limit) throw new Error('เบราว์เซอร์นี้ไม่รองรับการสำรองแบบไฟล์ชั่วคราว และข้อมูลเกิน 8 MB จึงหยุดเพื่อป้องกันเครื่องค้าง ข้อมูลเดิมไม่ถูกลบ');
    buffer += chunk;
    if (buffer.length >= 65536) { parts.push(buffer); buffer = ''; }
    if (++steps % 200 === 0) await yieldUI();
  }
  if (buffer) parts.push(buffer);
  return { file: new Blob(parts, { type:'application/json' }), cleanup: () => {} };
}
