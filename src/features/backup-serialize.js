// Serialize records in small batches without cloning the whole application state.
// The caller must avoid editing the data during export if a stable snapshot is required.
export async function serializeBackup(payload, onProgress = () => {}, yieldUI = () => new Promise(resolve => setTimeout(resolve, 0))) {
  const parts = [];
  let count = 0;
  async function writeObject(object) {
    parts.push('{');
    const keys = Object.keys(object).filter(key => object[key] !== undefined);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i], value = object[key];
      if (i) parts.push(',');
      parts.push(JSON.stringify(key), ':');
      if (key === 'state' && object === payload) await writeObject(value);
      else if (Array.isArray(value)) {
        parts.push('[');
        for (let j = 0; j < value.length; j++) {
          if (j) parts.push(',');
          parts.push(JSON.stringify(value[j]) ?? 'null');
          if (++count % 100 === 0) { onProgress(count); await yieldUI(); }
        }
        parts.push(']');
      } else parts.push(JSON.stringify(value) ?? 'null');
    }
    parts.push('}');
  }
  await writeObject(payload);
  return new Blob(parts, { type:'application/json' });
}

// Keep JSON encoding off the UI thread. Send bounded batches, not the entire state.
export async function serializeBackupInWorker(payload, onProgress = () => {}, makeWorker = () => new Worker(new URL('./backup-worker.js', import.meta.url))) {
  const worker = makeWorker();
  let pending = null;
  let timer;
  let failed = null;
  const fail = error => {
    failed = error;
    if (pending) { clearTimeout(timer); pending.reject(error); pending = null; }
  };
  worker.onmessage = ({ data }) => {
    if (!pending) return;
    clearTimeout(timer);
    const current = pending; pending = null;
    if (data?.error) current.reject(new Error(data.error));
    else current.resolve(data);
  };
  worker.onerror = event => fail(new Error(event.message || 'Backup worker failed'));
  worker.onmessageerror = () => fail(new Error('Backup worker message failed'));
  function send(message) {
    if (failed) return Promise.reject(failed);
    return new Promise((resolve, reject) => {
      pending = { resolve, reject };
      timer = setTimeout(() => fail(new Error('การสำรองข้อมูลใช้เวลานานเกินไป กรุณาลองใหม่')), 60000);
      try { worker.postMessage(message); } catch (error) { fail(error); }
    });
  }
  const append = text => send({ command:'append', text });
  let count = 0;
  async function writeValue(value) {
    if (Array.isArray(value)) {
      await append('[');
      for (let i = 0; i < value.length; i += 16) {
        const rows = value.slice(i, i + 16);
        await send({ command:'batch', rows, comma:i > 0 });
        count += rows.length;
        onProgress(count);
      }
      await append(']');
    } else {
      await append(JSON.stringify(value) ?? 'null');
    }
  }
  async function writeObject(object, isRoot = false) {
    await append('{');
    const keys = Object.keys(object).filter(key => object[key] !== undefined);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      await append((i ? ',' : '') + JSON.stringify(key) + ':');
      if (isRoot && key === 'state') await writeObject(object[key]);
      else await writeValue(object[key]);
    }
    await append('}');
  }
  try {
    await send({ command:'start' });
    await writeObject(payload, true);
    const result = await send({ command:'finish' });
    if (!result?.blob) throw new Error('ไม่ได้รับไฟล์สำรอง');
    return result.blob;
  } finally {
    clearTimeout(timer);
    worker.terminate();
  }
}
