import test from 'node:test';
import assert from 'node:assert/strict';
import { parseName, compareBySize, findSimilar } from '../src/features/product-similar.js';

const make = (name, i) => ({ id:String(i), name, active:true });

test('แยกชื่อหลักกับขนาดท้ายชื่อ โดยไม่ตัดเลขกลางชื่อ', () => {
  assert.equal(parseName('ท่อ PVC ชั้น 8.5 สีฟ้า ตราช้าง 1/2').base, 'ท่อ PVC ชั้น 8.5 สีฟ้า ตราช้าง');
  assert.equal(parseName('สายเอ็น #80 (35เมตร)').base, 'สายเอ็น');
  assert.equal(parseName('ตะปูตอกไม้ (ห่อเล็ก)').base, 'ตะปูตอกไม้');
});

test('เรียงเศษส่วนและจำนวนคละจากเล็กไปใหญ่', () => {
  const names = ['2', '1-1/2', '3/4', '1', '1/2', '10'].map(s => `แปรง ${s}`);
  const sorted = names.map(make).sort((a, b) => compareBySize({ product:a }, { product:b })).map(p => p.name.slice(5));
  assert.deepEqual(sorted, ['1/2', '3/4', '1', '1-1/2', '2', '10']);
});

test('เลือกชื่อเดียวกันแยกจากชนิดเดียวกัน และข้ามสินค้าเลิกขาย', () => {
  const list = ['แปรงทาสี พัมคิน 1', 'แปรงทาสี พัมคิน 2', 'แปรงทาสี INDY 1', 'ค้อน'].map(make);
  list.push({ id:'x', name:'แปรงทาสี พัมคิน 3', active:false });
  assert.deepEqual(findSimilar(list, new Set(['0'])).map(p => p.id), ['1']);
  assert.equal(findSimilar(list, new Set(['0']), 'type').length, 2);
});
