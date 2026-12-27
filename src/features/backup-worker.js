// Incremental JSON writer. Only small batches cross the worker boundary.
let parts = [];
self.onmessage = ({ data }) => {
  try {
    if (!data || !data.command) { // compatibility with older callers
      self.postMessage({ blob: new Blob([JSON.stringify(data)], { type:'application/json' }) });
      return;
    }
    if (data.command === 'start') parts = [];
    else if (data.command === 'append') parts.push(data.text);
    else if (data.command === 'batch') {
      for (let i = 0; i < data.rows.length; i++) {
        if (i || data.comma) parts.push(',');
        parts.push(JSON.stringify(data.rows[i]) ?? 'null');
      }
    } else if (data.command === 'finish') {
      const blob = new Blob(parts, { type:'application/json' });
      parts = [];
      self.postMessage({ blob });
      return;
    } else throw new Error('Unknown backup command');
    self.postMessage({ ok:true });
  } catch (error) {
    parts = [];
    self.postMessage({ error:String(error?.message || error) });
  }
};
