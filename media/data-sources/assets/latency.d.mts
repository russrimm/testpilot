export interface SnapshotSource {
  id: string;
  label: string;
  ms: number | null;
  checkedAt: number;
}
export const snapshot: {
  capturedAt: string;
  endpoint: string;
  sources: SnapshotSource[];
};
export const FPS: number;
export const DURATION: number;
export const FINAL_FRAME: number;
export const BAR_X: number;
export const BAR_WIDTH: number;
export const rankedSources: SnapshotSource[];
export function frameAt(time: number): {
  pulsePx: number;
  flare: number;
  rows: (SnapshotSource & { value: number | null; label: string; width: number | null })[];
};
