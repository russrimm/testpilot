/** Lightweight hook so low-level modules can report calls without importing the telemetry store (avoids import cycles). */
export interface UpstreamCall {
  host: string;
  ms: number;
  /** HTTP status, or "error" for network failures and timeouts. */
  status: number | "error";
}

export const hooks: { upstream?: (call: UpstreamCall) => void } = {};
