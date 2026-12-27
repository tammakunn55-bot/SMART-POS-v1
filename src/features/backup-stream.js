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

// Portable fallback: each part is a separate small binary download. No OPFS or
// whole-backup Blob is required. Parts are raw consecutive UTF-8 JSON bytes.
export async function* backupParts(payload, progress = () => {}, partSize = 2 * 1024 * 1024) {
  const encoder = new TextEncoder();
  let pieces = [], size = 0, steps = 0;
  for await (const chunk of backupChunks(payload, progress)) {
    const bytes = encoder.encode(chunk);
    for (let offset = 0; offset < bytes.length;) {
      const n = Math.min(partSize - size, bytes.length - offset);
      pieces.push(bytes.slice(offset, offset + n)); size += n; offset += n;
      if (size === partSize) {
        yield { file:new Blob(pieces, {type:'application/octet-stream'}), last:false };
        pieces = []; size = 0;
      }
    }
    if (++steps % 200 === 0) await new Promise(resolve => setTimeout(resolve, 0));
  }
  yield { file:new Blob(pieces, {type:'application/octet-stream'}), last:true };
}

// Only accept a complete, contiguous set from one export. JSON validation follows
// before restore. A single legacy JSON backup remains supported.
export async function joinBackupParts(files) {
  if (files.length === 1 && files[0].name.endsWith('.json')) return files[0];
  const parts = files.map(file => {
    const m = /^SMART-POS-(.+)-part-(\d+)(-end)?\.part$/.exec(file.name);
    if (!m) throw new Error('ชื่อไฟล์สำรองไม่ถูกต้อง');
    return { file, group:m[1], index:Number(m[2]), last:!!m[3] };
  }).sort((a,b) => a.index-b.index);
  if (!parts.length || parts.some((p,i) => p.group !== parts[0].group || p.index !== i+1 || p.last !== (i === parts.length-1)))
    throw new Error('ไฟล์สำรองไม่ครบชุด หรือมีไฟล์ซ้ำ กรุณาเลือกทุกส่วนของชุดเดียวกัน');
  return new Blob(parts.map(p => p.file), {type:'application/json'});
}
