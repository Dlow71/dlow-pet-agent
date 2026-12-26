import { test, expect } from 'bun:test';
import { initialWindow, WindowPrompts } from '../apps/desktop/electron/window-layout';
import { clippedBounds } from '../apps/desktop/src/components/native-surface';
import type { HostSnapshot } from '../packages/contracts/src/index';

test('window opens on the chosen display, including small screens with negative origins', () => {
  const small = { x: -1024, y: 38, width: 1024, height: 655 };
  expect(initialWindow(small, false)).toEqual({
    width: 992,
    height: 623,
    minWidth: 760,
    minHeight: 520,
    x: -1008,
    y: 54,
  });
  for (const area of [
    small,
    { x: 400, y: -500, width: 650, height: 480 },
    { x: 0, y: 0, width: 1512, height: 900 },
  ]) {
    for (const panel of [false, true]) {
      const item = initialWindow(area, panel);
      expect(item.x >= area.x && item.y >= area.y).toBe(true);
      expect(item.x + item.width <= area.x + area.width).toBe(true);
      expect(item.y + item.height <= area.y + area.height).toBe(true);
      expect(item.width >= item.minWidth && item.height >= item.minHeight).toBe(true);
    }
  }
});
test('one prompt owner keeps drafts when focus changes and hands off when hidden', () => {
  const prompts = new WindowPrompts();
  const state = {
    projectTrustRequests: [{ id: 'a' }],
    pendingExtensionUi: [{ id: 'b' }],
    extensionUi: { notifications: [{ id: 'c' }] },
  } as HostSnapshot;
  const windows = [
    { id: 1, focused: false, visible: true },
    { id: 2, focused: true, visible: true },
  ];
  const reader = (id: number) => prompts.forWindow(state, windows, id);
  expect(prompts.pending).toBe(false);
  expect(reader(1).projectTrustRequests).toEqual([]);
  expect(reader(2)).toBe(state);
  expect(prompts.pending).toBe(true);
  windows[0].focused = true;
  windows[1].focused = false;
  expect(reader(2)).toBe(state);
  expect(reader(1).extensionUi?.notifications).toEqual([]);
  expect(reader(3).pendingExtensionUi).toEqual([]);
  windows[1].visible = false;
  expect(reader(1)).toBe(state);
  expect(reader(2).projectTrustRequests).toEqual([]);
  state.projectTrustRequests = [];
  windows[1].visible = true;
  windows[1].focused = true;
  windows[0].focused = false;
  expect(reader(1)).toBe(state);
  state.pendingExtensionUi = [{ id: 'next' }] as HostSnapshot['pendingExtensionUi'];
  expect(reader(2)).toBe(state);
  expect(reader(1).pendingExtensionUi).toEqual([]);
  expect(state.extensionUi!.notifications.length).toBe(1);
  windows[0].visible = windows[1].visible = false;
  expect(reader(2).pendingExtensionUi).toEqual([]);
  expect(prompts.pending).toBe(true);
  windows[0].visible = true;
  expect(reader(1)).toBe(state);
  state.pendingExtensionUi = [];
  state.extensionUi!.notifications = [];
  reader(1);
  expect(prompts.pending).toBe(false);
});
test('native child view edges stay within the visible window even at fractional sizes', () => {
  expect(clippedBounds({ left: 320.4, top: 53.6, right: 1270.6, bottom: 880 }, 940, 520)).toEqual({
    x: 320,
    y: 54,
    width: 620,
    height: 466,
  });
  expect(clippedBounds({ left: 1020, top: 0, right: 1390, bottom: 900 }, 940, 520)).toBeNull();
  expect(clippedBounds({ left: -12, top: -4, right: 367.2, bottom: 188 }, 760, 520)).toEqual({
    x: 0,
    y: 0,
    width: 367,
    height: 188,
  });
});
