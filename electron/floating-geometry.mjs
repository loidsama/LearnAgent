export const BALL_SIZE = 56;
export const BALL_MARGIN = 10;
export const BALL_GAP = 8;
export const MIN_OUTPUT_HEIGHT = 120;
export const MIN_INPUT_HEIGHT = 120;
export const COLLAPSED_SIZE = BALL_SIZE + BALL_MARGIN * 2;

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function defaultFloatingPosition(workArea, margin = 24) {
  return {
    x: Math.round(workArea.x + workArea.width - COLLAPSED_SIZE - margin),
    y: Math.round(workArea.y + workArea.height - COLLAPSED_SIZE - margin),
  };
}

export function clampCollapsedPosition(position, workArea) {
  return {
    x: Math.round(clamp(position.x, workArea.x, workArea.x + workArea.width - COLLAPSED_SIZE)),
    y: Math.round(clamp(position.y, workArea.y, workArea.y + workArea.height - COLLAPSED_SIZE)),
  };
}

export function intersectsWorkArea(position, workArea) {
  return (
    position.x + COLLAPSED_SIZE > workArea.x &&
    position.x < workArea.x + workArea.width &&
    position.y + COLLAPSED_SIZE > workArea.y &&
    position.y < workArea.y + workArea.height
  );
}

export function computeExpandedLayout({ position, width, outputHeight, inputHeight, workArea }) {
  const w = Math.max(COLLAPSED_SIZE, Math.min(Math.round(width), workArea.width));
  const available = Math.max(
    MIN_OUTPUT_HEIGHT + MIN_INPUT_HEIGHT,
    workArea.height - BALL_SIZE - BALL_GAP * 2,
  );
  const out = clamp(
    Math.round(outputHeight),
    MIN_OUTPUT_HEIGHT,
    Math.max(MIN_OUTPUT_HEIGHT, available - MIN_INPUT_HEIGHT),
  );
  const input = clamp(
    Math.round(inputHeight),
    MIN_INPUT_HEIGHT,
    Math.max(MIN_INPUT_HEIGHT, available - out),
  );
  const h = out + BALL_SIZE + BALL_GAP * 2 + input;
  const side = position.x + COLLAPSED_SIZE / 2 < workArea.x + workArea.width / 2 ? 'left' : 'right';

  let x = side === 'left' ? position.x : position.x + COLLAPSED_SIZE - w;
  x = clamp(x, workArea.x, workArea.x + workArea.width - w);

  // The ball row sits between the two panels; keep its screen position stable
  // and shift the window when the requested heights do not fit on screen.
  const ballCenterY = position.y + COLLAPSED_SIZE / 2;
  const ballTop = out + BALL_GAP;
  const y = clamp(
    ballCenterY - (ballTop + BALL_SIZE / 2),
    workArea.y,
    Math.max(workArea.y, workArea.y + workArea.height - h),
  );

  const ballLeft = clamp(
    position.x + BALL_MARGIN - x,
    BALL_MARGIN,
    Math.max(BALL_MARGIN, w - BALL_MARGIN - BALL_SIZE),
  );

  return {
    side,
    bounds: { x: Math.round(x), y: Math.round(y), width: w, height: h },
    ballLeft: Math.round(ballLeft),
    ballTop: Math.round(ballTop),
    outputHeight: out,
    inputHeight: input,
    gap: BALL_GAP,
  };
}
