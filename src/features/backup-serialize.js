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
