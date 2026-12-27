// Serialize off the UI thread; no network or database access.
self.onmessage = ({ data }) => {
  try {
    const json = JSON.stringify(data);
    self.postMessage({ blob: new Blob([json], { type: 'application/json' }) });
  } catch (error) {
    self.postMessage({ error: String(error?.message || error) });
  }
};
