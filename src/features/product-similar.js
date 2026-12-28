// หาสินค้าชื่อเหมือน/ชนิดเดียวกัน และเรียงตามขนาด (ฟังก์ชันล้วน ไม่แตะ DOM)
const collator = new Intl.Collator('th', { numeric:true, sensitivity:'base' });

// หน่วย -> [ประเภท, ตัวคูณ] ตัวเลขไม่มีหน่วยถือเป็นนิ้ว (แบบงานท่อ/ฮาร์ดแวร์)
const UNITS = {
  '':['in',1], 'นิ้ว':['in',1], '"':['in',1], 'หุน':['in',0.125],
  'มม.':['len',1], 'มม':['len',1], 'mm.':['len',1], 'mm':['len',1], 'มิล':['len',1], 'ซม.':['len',10], 'ซม':['len',10], 'cm':['len',10], 'ม.':['len',1000], 'เมตร':['len',1000], 'm':['len',1000], 'y':['len',914.4], 'หลา':['len',914.4],
  'กรัม':['wt',1], 'g':['wt',1], 'กก.':['wt',1000], 'กก':['wt',1000], 'kg':['wt',1000], 'กิโล':['wt',1000], 'กิโลกรัม':['wt',1000],
  'ml.':['vol',1], 'ml':['vol',1], 'มล.':['vol',1], 'ออนซ์':['vol',29.57], 'ลิตร':['vol',1000], 'l':['vol',1000],
  'w':['watt',1], 'วัตต์':['watt',1], 'a':['amp',1], 'ตัวชุด':['set',1], 'ชุด':['set',1], 'ม้วน':['set',1]
};
const WORDS = { 'จิ๋ว':0, 'เล็ก':1, 'กลาง':2, 'ใหญ่':3, 's':1, 'm':2, 'l':3, 'xl':4 };
const unitPattern = Object.keys(UNITS).filter(Boolean).sort((a,b) => b.length - a.length).map(u => u.replace(/[.]/g,'\\.')).join('|');
const NUM = '(?:\\d+-\\d+/\\d+|\\d+/\\d+|\\d+(?:\\.\\d+)?)';
const PART = `[#m]?${NUM}\\s*(?:${unitPattern})?`;
// ขนาดท้ายชื่อ: 1-1/2 · 3/8 x 12 · M6x32มิล · #80 · (35เมตร) · (กล่องเล็ก) · 14W
const TRAILING = new RegExp(`(?:^|\\s+|(?=\\())(?:ขนาด\\s*)?(\\(\\s*(?:(?:ห่อ|กล่อง|ถุง)?(?:จิ๋ว|เล็ก|กลาง|ใหญ่)|(?:ถุงละ\\s*)?${PART})\\s*\\)|${PART}(?:\\s*[x×*]\\s*${PART})*|(?:ไซส์\\s*)?(?:XL|S|M|L))$`, 'i');

const clean = value => String(value || '').replace(/\s+/g, ' ').trim();

function toNumber(text) {
  const mixed = text.match(/^(\d+)-(\d+)\/(\d+)$/);
  if (mixed) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
  const [a, b] = text.split('/');
  return b ? Number(a) / Number(b) : Number(a);
}

function sizeKey(token) {
  const text = token.toLowerCase().replace(/[()]/g, '');
  const word = text.match(/(จิ๋ว|เล็ก|กลาง|ใหญ่)$/)?.[1] || text.replace(/ไซส์\s*/, '').trim();
  if (Object.hasOwn(WORDS, word)) return [['word', WORDS[word]]];
  return [...text.matchAll(new RegExp(`(${NUM})\\s*(${unitPattern})?`, 'gi'))].map(m => {
    const [kind, factor] = UNITS[m[2] || ''] || ['other', 1];
    return [kind, toNumber(m[1]) * factor];
  });
}

/** แยกชื่อเป็น ชื่อหลัก + ขนาดที่อยู่ท้ายชื่อ */
const parsed = new Map(); // จำผลไว้ เพราะการเรียงเรียกซ้ำหลายหมื่นครั้ง
export function parseName(name) {
  const cached = parsed.get(name);
  if (cached) return cached;
  let base = clean(name);
  const sizes = [];
  let match;
  while ((match = base.match(TRAILING)) && match.index > 0) {
    sizes.unshift(match[1]);
    base = base.slice(0, match.index).trim();
  }
  const result = { base, key:base.toLocaleLowerCase('th'), size:sizes.join(' '), order:sizes.flatMap(sizeKey) };
  if (parsed.size > 20000) parsed.clear();
  parsed.set(name, result);
  return result;
}

function compareOrder(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (!a[i]) return -1;
    if (!b[i]) return 1;
    const diff = collator.compare(a[i][0], b[i][0]) || a[i][1] - b[i][1];
    if (diff) return diff;
  }
  return 0;
}

/** เรียง: ชื่อหลัก → ขนาดในชื่อ → ขนาดในรุ่น */
export function compareBySize({ product:a, variant:va }, { product:b, variant:vb }) {
  const left = parseName(a.name), right = parseName(b.name);
  return collator.compare(left.base, right.base) || compareOrder(left.order, right.order)
    || compareOrder(parseName(`x ${va?.name || ''}`).order, parseName(`x ${vb?.name || ''}`).order)
    || collator.compare(va?.name || '', vb?.name || '');
}

// "ชนิดเดียวกัน" = คำแรกของชื่อ ถ้าคำแรกสั้นหรือกว้างมากให้รวมคำที่สองด้วย
export function typeKey(name) {
  const words = parseName(name).key.split(/[\s,]+/).filter(Boolean);
  return words.slice(0, words[0]?.length <= 4 ? 2 : 1).join(' ');
}

/** คืนสินค้าที่กำลังขายซึ่งเข้าชุดกับรายการที่เลือกไว้ (ไม่รวมที่เลือกแล้ว) */
export function findSimilar(products, pickedIds, mode = 'name') {
  const keyOf = mode === 'type' ? product => typeKey(product.name) : product => parseName(product.name).key;
  const keys = new Set(products.filter(p => pickedIds.has(p.id)).map(keyOf).filter(Boolean));
  return products.filter(p => p.active !== false && !pickedIds.has(p.id) && keys.has(keyOf(p)))
    .sort((a, b) => compareBySize({ product:a }, { product:b }));
}
