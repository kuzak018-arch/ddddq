import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { catalogRows, modIndicator } from '../src/components/mods/appearance.ts';

test('СЕЙВ сообщает об отсутствии модов только после успешной проверки', () => {
  const clean = { dota: 'test', dota_clean: true, error: null };
  assert.equal(modIndicator(undefined, false, 0, 0).tone, 'pending');
  assert.equal(modIndicator(clean, true, 0, 0).tone, 'warn');
  assert.equal(modIndicator({ ...clean, dota: null }, false, 0, 0).tone, 'warn');
  assert.equal(modIndicator({ ...clean, error: 'Ошибка' }, false, 0, 0).tone, 'warn');
  assert.equal(modIndicator({ ...clean, dota_clean: false }, false, 0, 0).tone, 'warn');
  assert.equal(modIndicator(clean, false, 0, 0).tone, 'ok');
});

test('Сторонние VPK и активные моды видны независимо от режима', () => {
  const state = { dota: 'test', dota_clean: false, error: null };
  assert.match(modIndicator(state, false, 3, 0).text, /3/);
  assert.match(modIndicator(state, false, 0, 2).text, /2/);
  assert.equal(modIndicator(state, false, 3, 2).tone, 'warn');
});

test('При обновлении каталога соседние страницы могут пересекаться', () => {
  const data = catalogRows({ pages: [
    { items: [{ id: 'a' }, { id: 'b' }], total: 3, stale: false },
    { items: [{ id: 'b' }, { id: 'c' }], total: 3, stale: true },
  ] });
  assert.deepEqual(data.items.map((row) => row.id), ['a', 'b', 'c']);
  assert.equal(data.total, 3);
  assert.equal(data.stale, true);
});
