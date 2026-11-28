import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cropRect,
  fitWithin,
  MAX_IMAGE_EDGE,
  MIN_CROP_EDGE,
} from '../electron/image-transform.mjs';

test('未框选时保留整张图片', () => {
  assert.deepEqual(cropRect(null, { width: 1920, height: 1080 }), {
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
  });
});

test('归一化选区换算为原图像素，与预览尺寸无关', () => {
  assert.deepEqual(
    cropRect({ x: 0.25, y: 0.5, width: 0.5, height: 0.25 }, { width: 1920, height: 1080 }),
    {
      x: 480,
      y: 540,
      width: 960,
      height: 270,
    },
  );
});

test('越界与反向选区被收敛到图片范围内', () => {
  const rect = cropRect({ x: 0.9, y: -0.2, width: 0.5, height: 0.5 }, { width: 1000, height: 800 });
  assert.deepEqual(rect, { x: 900, y: 0, width: 100, height: 400 });
  assert.ok(rect.x + rect.width <= 1000);
  assert.ok(rect.y + rect.height <= 800);
});

test('过小或无效的选区被明确拒绝，而不是生成空图片', () => {
  const size = { width: 1200, height: 800 };
  assert.throws(() => cropRect({ x: 0.5, y: 0.5, width: 0, height: 0 }, size), /太小/);
  assert.throws(() => cropRect({ x: 0.5, y: 0.5, width: 0.001, height: 0.5 }, size), /太小/);
  const edge = cropRect({ x: 0, y: 0, width: MIN_CROP_EDGE / size.width, height: 1 }, size);
  assert.equal(edge.width, MIN_CROP_EDGE);
});

test('剪贴板图片超出边长上限时按比例缩小，未超出则保持原样', () => {
  assert.equal(fitWithin({ width: 800, height: 600 }), null);
  assert.deepEqual(fitWithin({ width: 4096, height: 2048 }), {
    width: MAX_IMAGE_EDGE,
    height: MAX_IMAGE_EDGE / 2,
  });
  assert.deepEqual(fitWithin({ width: 1000, height: 5000 }), {
    width: 410,
    height: MAX_IMAGE_EDGE,
  });
});
