import { useCallback, useEffect, useRef, useState } from "react";
import type { ReadinessResponse } from "../../server/readiness";
import type { ModelInfo } from "./Models";
import { RUNTIME_LABEL } from "./api";

type State = ReadinessResponse["platforms"][number]["state"];
export const READINESS_LABEL: Record<State, string> = {
  "not-configured": "Not configured",
  "sign-in-required": "Sign-in required",
  "configured-unverified": "Configured / unverified",
  authenticated: "Authenticated",
};

export function useReadiness() {
  const [data, setData] = useState<ReadinessResponse>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setLoading(true);
    try {
      const res = await fetch("/api/readiness");
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setData(body as ReadinessResponse);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  return { data, loading, error, refresh };
}

export function Readiness({ readiness, models, modelError, onRecheck }: {
  readiness: ReturnType<typeof useReadiness>;
  models: ModelInfo[];
  modelError: string;
  onRecheck: () => Promise<void>;
}) {
  const [checking, setChecking] = useState(false);
  const recheck = async () => {
    setChecking(true);
    try { await onRecheck(); }
    finally { setChecking(false); }
  };
  return (
    <section className="readiness" aria-labelledby="readiness-title">
      <div className="panel">
        <h2 id="readiness-title">Platform readiness</h2>
        <p>Start with the Copilot SDK, then configure other platforms as needed. This advisory checklist uses only nonbillable status and model reads; Recheck does not sign in, change targets, deploy, or send an agent prompt.</p>
        <p className="muted">An authenticated account or successful catalog read does not prove chat permissions, quota, deployment, or tool access. A model-read failure does not always mean chat is unavailable. Cards remain inspectable regardless of status.</p>
        <button type="button" onClick={() => void recheck()} disabled={checking || readiness.loading}>{checking || readiness.loading ? "Checking..." : "Recheck"}</button>
        {readiness.data && <p className="muted">{readiness.error ? "Previous evidence" : "Status evidence"} checked at {new Date(readiness.data.checkedAt).toLocaleString("en-US")}.</p>}
        {readiness.error && <p className="bad-text" role="alert">Readiness check failed: {readiness.error}. Previous evidence may be stale; Recheck when the server is available.</p>}
        {modelError && <p className="bad-text">Model discovery failed: {modelError}. Chat access remains unverified.</p>}
      </div>
      <div className="b-steps">
        {readiness.data?.platforms.map((p, index) => {
          const group = models.filter((m) => m.runtime === p.runtime);
          const failures = [...new Set(group.flatMap((m) => [m.error, m.optionsError]).filter((s): s is string => !!s))];
          return (
            <section key={p.runtime} className={`b-step ${p.state === "authenticated" && !readiness.error ? "ok" : "todo"}`}>
              <h3>{index + 1}. {RUNTIME_LABEL[p.runtime]}</h3>
              <strong>{readiness.error ? "Previous evidence: " : ""}{READINESS_LABEL[p.state]}</strong>
              <p>{p.evidence}</p>
              {p.account && <p>Account: {p.account}</p>}
              {p.target && <p className="readiness-target">Target: {p.target}</p>}
              <p>{p.guidance}</p>
              <p className="muted">{p.limitation}</p>
              <details>
                <summary>Model configuration evidence ({group.length} agents)</summary>
                {group.length === 0 && <p className="muted">No model evidence is available. Chat access remains unverified.</p>}
                {failures.map((error) => <p key={error} className="bad-text">{error}</p>)}
                {group.map((m) => <p className="small" key={m.agentId}><code>{m.ref ?? m.agentId}</code>: {m.error ? "model unknown" : m.currentName} (configured, not service-confirmed)</p>)}
              </details>
            </section>
          );
        })}
      </div>
    </section>
  );
}
