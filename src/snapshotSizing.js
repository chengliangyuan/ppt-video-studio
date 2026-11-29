export const SNAPSHOT_TARGET_WIDTH = 2560;
export const SNAPSHOT_TARGET_HEIGHT = 1440;
export const SNAPSHOT_MAX_SCALE = 2;

export function resolveSnapshotRenderSize(width, height) {
  const safeWidth = Math.max(1, Number(width) || 0);
  const safeHeight = Math.max(1, Number(height) || 0);
  const scale = Math.min(
    SNAPSHOT_MAX_SCALE,
    Math.max(
      1,
      SNAPSHOT_TARGET_WIDTH / safeWidth,
      SNAPSHOT_TARGET_HEIGHT / safeHeight,
    ),
  );

  return {
    sourceWidth: safeWidth,
    sourceHeight: safeHeight,
    scale,
    width: Math.round(safeWidth * scale),
    height: Math.round(safeHeight * scale),
  };
}
