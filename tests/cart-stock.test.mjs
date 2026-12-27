import test from 'node:test';
import assert from 'node:assert/strict';
import { addProduct, addToCart, getState, validateCartQuantity } from '../src/data/repository.js';

test('cart checks combined base and fraction stock before mutation', () => {
  const state = getState();
  state.cart = [];
  state.settings.preventNegativeStock = true;
  const p = addProduct({name:'Stock test', code:'STOCK-TEST', price:10, stock:2});
  const v = p.variants[0];
  const f = {id:'half', name:'ครึ่ง', ratio:2, price:6};
  v.fractions.push(f);
  addToCart(v,p);
  addToCart(v,p,f);
  assert.throws(() => validateCartQuantity(v.id, null, 2), /สต็อกไม่เพียงพอ/);
  assert.equal(validateCartQuantity(v.id, f.id, 2), 2);
  assert.throws(() => validateCartQuantity(v.id, f.id, 3), /สต็อกไม่เพียงพอ/);
  assert.throws(() => validateCartQuantity(v.id, null, NaN));
  assert.equal(state.cart.length, 2);
  state.cart = [];
  state.settings.preventNegativeStock = false;
});
