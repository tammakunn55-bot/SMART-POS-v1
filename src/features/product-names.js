export function normalizeName(value) {
  return String(value ?? '').normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[“”″]|''/g, '"').replace(/[‘’′]/g, "'")
    .toLocaleLowerCase('th')
    .replace(/(?<=[\d"])\s*[x×*]\s*(?=\d)/g, 'x')
    .replace(/\s+/g, ' ').trim();
}

// ชื่อเหมือนกันเป็นเพียงคำเตือน ไม่ใช่หลักฐานว่าสินค้าซ้ำ
export function splitExistingNames(imported, existing) {
  const known = new Set(existing.map(p => normalizeName(p.name)).filter(Boolean));
  return {
    fresh: imported.filter(p => !known.has(normalizeName(p.name))),
    repeated: imported.filter(p => known.has(normalizeName(p.name)))
  };
}
