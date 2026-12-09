import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { useUi } from '../src/state/ui.ts';

const ui = useUi.getState;
beforeEach(() => useUi.setState(useUi.getInitialState(), true));

test('back and forward restore the whole destination', () => {
  ui().set({ page: 'grids', lookTab: 'configs' });
  ui().set({ page: 'settings', settingsTab: 'overlay' });
  ui().openBuild(42);
  ui().goBack();
  assert.equal(ui().page, 'settings');
  assert.equal(ui().settingsTab, 'overlay');
  assert.equal(ui().heroPageId, null);
  ui().goBack();
  assert.equal(ui().lookTab, 'configs');
  assert.equal(ui().settingsTab, 'account');
  ui().goForward();
  ui().goForward();
  assert.deepEqual([ui().page, ui().heroPageId, ui().buildHero, ui().canForward], ['builds', 42, 42, false]);
});

test('identical destinations and preference edits retain the forward branch', () => {
  ui().openHero(7);
  ui().openHero(7);
  ui().goBack();
  ui().go('draft');
  ui().set({ tilt: false });
  assert.equal(ui().canBack, false);
  assert.equal(ui().canForward, true);
  ui().go('meta');
  assert.equal(ui().canForward, false);
  ui().goForward();
  assert.equal(ui().page, 'meta');
});

test('history retains the current destination and 49 predecessors', () => {
  for (let id = 1; id <= 60; id++) ui().pickHero(id);
  for (let i = 0; i < 50; i++) ui().goBack();
  assert.equal(ui().heroPageId, 11);
  assert.equal(ui().canBack, false);
});
