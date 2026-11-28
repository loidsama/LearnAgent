import React, { useRef, useState } from 'react';
import { Button } from './Button.jsx';
import { Icon } from './Icon.jsx';

const MIN = 0.04;
const clamp01 = (value) => Math.min(1, Math.max(0, value));

// Normalized selection (0..1) over the screenshot; the main process crops the full-resolution
// source with the same numbers, so the preview size never affects output quality.
export function ImageCropper({ source, busy = false, onCancel, onConfirm }) {
  const stageRef = useRef(null);
  const drag = useRef(null);
  const [rect, setRect] = useState({ x: 0, y: 0, width: 1, height: 1 });
  const [dragging, setDragging] = useState(false);

  const pointOf = (event) => {
    const box = stageRef.current.getBoundingClientRect();
    return {
      x: clamp01((event.clientX - box.left) / box.width),
      y: clamp01((event.clientY - box.top) / box.height),
    };
  };

  const begin = (mode, handle, event) => {
    if (event.button !== 0 || busy) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      stageRef.current.setPointerCapture(event.pointerId);
    } catch {
      // Capture is best effort; events still reach the stage while inside it.
    }
    // A full-cover selection cannot be moved, so dragging it should start a new selection.
    const whole = rect.width >= 0.999 && rect.height >= 0.999;
    drag.current = {
      mode: mode === 'move' && whole ? 'new' : mode,
      handle,
      start: pointOf(event),
      rect,
    };
    setDragging(true);
  };

  const move = (event) => {
    const state = drag.current;
    if (!state) return;
    const now = pointOf(event);
    const dx = now.x - state.start.x;
    const dy = now.y - state.start.y;
    const base = state.rect;
    if (state.mode === 'new') {
      setRect({
        x: Math.min(state.start.x, now.x),
        y: Math.min(state.start.y, now.y),
        width: Math.abs(now.x - state.start.x),
        height: Math.abs(now.y - state.start.y),
      });
      return;
    }
    if (state.mode === 'move') {
      setRect({
        ...base,
        x: Math.min(1 - base.width, Math.max(0, base.x + dx)),
        y: Math.min(1 - base.height, Math.max(0, base.y + dy)),
      });
      return;
    }
    let left = base.x;
    let top = base.y;
    let right = base.x + base.width;
    let bottom = base.y + base.height;
    if (state.handle.includes('w')) left = Math.min(right - MIN, clamp01(left + dx));
    if (state.handle.includes('e')) right = Math.max(left + MIN, clamp01(right + dx));
    if (state.handle.includes('n')) top = Math.min(bottom - MIN, clamp01(top + dy));
    if (state.handle.includes('s')) bottom = Math.max(top + MIN, clamp01(bottom + dy));
    setRect({ x: left, y: top, width: right - left, height: bottom - top });
  };

  const end = (event) => {
    const state = drag.current;
    if (!state) return;
    drag.current = null;
    setDragging(false);
    try {
      stageRef.current.releasePointerCapture(event.pointerId);
    } catch {
      // Releasing a capture that was never taken is harmless.
    }
    // A stray click should not leave an unusable sliver selection.
    setRect((current) =>
      current.width < MIN || current.height < MIN ? { x: 0, y: 0, width: 1, height: 1 } : current,
    );
  };

  const small = rect.width < MIN || rect.height < MIN;

  return (
    <div className="cropper">
      <div
        ref={stageRef}
        className={`cropper-stage ${dragging ? 'is-dragging' : ''}`}
        onPointerDown={(event) => begin('new', '', event)}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <img src={source.preview} alt={source.name} draggable={false} />
        <div
          className="cropper-selection"
          style={{
            left: `${rect.x * 100}%`,
            top: `${rect.y * 100}%`,
            width: `${rect.width * 100}%`,
            height: `${rect.height * 100}%`,
          }}
          onPointerDown={(event) => begin('move', '', event)}
        >
          {['nw', 'ne', 'sw', 'se'].map((handle) => (
            <span
              key={handle}
              className={`cropper-handle ${handle}`}
              aria-hidden="true"
              onPointerDown={(event) => begin('resize', handle, event)}
            />
          ))}
        </div>
      </div>
      <div className="cropper-meta">
        <span>
          {source.name} · 原图 {source.width}×{source.height}
        </span>
        <span>
          选区 {Math.round(rect.width * source.width)}×{Math.round(rect.height * source.height)}
        </span>
      </div>
      <p className="cropper-hint">
        <Icon name="crop" size={13} />
        在图片上拖动框选要保留的区域，拖动边角调整范围，拖动选区整体移动；不框选则保留整张。
      </p>
      <div className="cropper-actions">
        <Button onClick={onCancel} disabled={busy}>
          返回
        </Button>
        <Button onClick={() => onConfirm(null)} disabled={busy}>
          使用整张
        </Button>
        <Button
          className="primary"
          onClick={() =>
            onConfirm(rect.width >= 0.999 && rect.height >= 0.999 ? null : { ...rect })
          }
          disabled={busy || small}
        >
          {busy ? '处理中…' : '使用选区'}
        </Button>
      </div>
    </div>
  );
}
