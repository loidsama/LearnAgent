import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BALL_GAP,
  BALL_MARGIN,
  COLLAPSED_SIZE,
  clampCollapsedPosition,
  computeExpandedLayout,
  defaultFloatingPosition,
  intersectsWorkArea,
} from '../electron/floating-geometry.mjs';

const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
const sizes = { width: 420, outputHeight: 260, inputHeight: 180 };

test('左半屏从左上／左下展开，输出与输入高度按设置生效', () => {
  const layout = computeExpandedLayout({
    position: { x: 100, y: 300 },
    ...sizes,
    workArea,
  });
  assert.equal(layout.side, 'left');
  assert.deepEqual(layout.bounds, { x: 100, y: 42, width: 420, height: 512 });
  assert.equal(layout.outputHeight, 260);
  assert.equal(layout.inputHeight, 180);
  assert.equal(layout.ballTop, 260 + BALL_GAP);
  assert.equal(layout.ballLeft, BALL_MARGIN);
});

test('右半屏从右上／右下展开，球靠右', () => {
  const layout = computeExpandedLayout({
    position: { x: 1700, y: 300 },
    ...sizes,
    workArea,
  });
  assert.equal(layout.side, 'right');
  assert.deepEqual(layout.bounds, { x: 1356, y: 42, width: 420, height: 512 });
  assert.equal(layout.ballLeft, 354);
});

test('屏幕边缘与底部会被 clamp，球与两个面板仍保持可见', () => {
  const bottom = computeExpandedLayout({
    position: { x: 1700, y: 1000 },
    ...sizes,
    workArea,
  });
  assert.equal(bottom.bounds.y, 1040 - bottom.bounds.height);
  assert.ok(bottom.ballTop >= BALL_MARGIN);
  assert.ok(bottom.ballTop + 56 <= bottom.bounds.height - BALL_MARGIN);

  const top = computeExpandedLayout({
    position: { x: 100, y: 0 },
    ...sizes,
    workArea,
  });
  assert.equal(top.bounds.y, 0);
  assert.equal(top.ballTop, 260 + BALL_GAP);
});

test('工作区小于两个面板高度时按可用空间收缩', () => {
  const layout = computeExpandedLayout({
    position: { x: 10, y: 10 },
    width: 720,
    outputHeight: 600,
    inputHeight: 400,
    workArea: { x: 0, y: 0, width: 500, height: 400 },
  });
  assert.equal(layout.bounds.width, 500);
  assert.equal(layout.bounds.height, 400);
  assert.equal(layout.outputHeight, 208);
  assert.equal(layout.inputHeight, 120);
});

test('收起位置会被限制在当前工作区内', () => {
  assert.deepEqual(clampCollapsedPosition({ x: -20, y: 2000 }, workArea), {
    x: 0,
    y: 1040 - COLLAPSED_SIZE,
  });
});

test('默认位置位于右下角并避开任务栏', () => {
  assert.deepEqual(defaultFloatingPosition(workArea), {
    x: 1920 - COLLAPSED_SIZE - 24,
    y: 1040 - COLLAPSED_SIZE - 24,
  });
});

test('跨显示器位置按工作区判断是否可见', () => {
  const second = { x: 1920, y: 0, width: 1280, height: 1024 };
  assert.equal(intersectsWorkArea({ x: 2000, y: 100 }, second), true);
  assert.equal(intersectsWorkArea({ x: 4000, y: 100 }, second), false);
});
