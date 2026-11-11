import { useCallback, useEffect, useRef, useState } from "react";
import { RUNTIME_LABEL, sseJson, type Runtime } from "./api";
import type { ModelInfo, ModelOption, SetResult } from "../../server/models";

export type { ModelInfo, ModelOption };

/** The configured model of every deployment, read live from its platform by the server. */
export function useLiveModels() {
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const refresh = useCallback((force = false) => {
    setLoading(true);
    return fetch(`/api/models/live${force ? "?refresh=1" : ""}`)
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
        setModels(body.models as ModelInfo[]);
        setError("");
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  // Retry a failed read every 15 seconds (up to 8 times) so a transient error, such as a restart, heals without a page reload.
  const failed = !!error || models.some((m) => m.error);
  const retries = useRef(0);
  useEffect(() => {
    if (!failed) {
      retries.current = 0;
      return;
    }
    if (loading || retries.current >= 8) return;
    const id = setTimeout(() => {
      retries.current += 1;
      void refresh(true);
    }, 15_000);
    return () => clearTimeout(id);
  }, [failed, loading, models, error, refresh]);
  return { models, loading, error, refresh };
}

export const modelOf = (models: ModelInfo[], agentId: string, runtime: Runtime) => models.find((m) => m.agentId === agentId && m.runtime === runtime);

const MODEL_KIND: Record<Runtime, string> = {
  sdk: "chosen per chat",
  studio: "configured",
  "studio-gh": "configured",
  foundry: "configured",
};

/** One-line model summary for a card or column: the configured model, with a marker when something needs attention. */
export function ModelLine({ info, loading, sdkChoice }: { info?: ModelInfo; loading?: boolean; sdkChoice?: string }) {
  if (!info) return <span className="model-line muted">{loading ? "Model: reading…" : "Model: unknown"}</span>;
  const name = info.runtime === "sdk" ? sdkChoice || "Chosen per chat" : info.currentName;
  const flag = info.error ? "⚠" : info.warning ? "⚠" : info.differs ? "≠" : "";
  const title = [info.error, info.warning, info.differs, info.basis === "configured" ? "Read live from the deployed agent's settings." : "Pick the model in the chat header before the first message."].filter(Boolean).join(" ");
  return (
    <span className={`model-line ${info.error ? "bad" : info.warning || info.differs ? "warn" : ""}`} title={title}>
      <span className="model-label">Model</span> {name}{flag && <span className="model-flag" aria-label="needs attention"> {flag}</span>}
    </span>
  );
}

type Stage = "idle" | "review" | "running" | "done" | "error";

const IMPACT: Record<Runtime, string> = {
  sdk: "",
  studio: "This changes the live Standard agent and republishes it, so everyone who uses it gets the new model. It takes about a minute or two.",
  "studio-gh": "This changes the live GitHub harness agent and republishes it, so everyone who uses it gets the new model. It takes about a minute or two.",
  foundry: "This creates a new version of the Foundry agent, and a model deployment first if one is needed. New conversations use it; the agent keeps its instructions and tools.",
};

/** Shows the agent's model and, for cloud agents, lets the user change it after a review step. */
export function ModelPanel({ info, onChanged }: { info: ModelInfo; onChanged: () => void }) {
  const [choice, setChoice] = useState("");
  const [custom, setCustom] = useState("");
  const [provider, setProvider] = useState("");
  const [stage, setStage] = useState<Stage>("idle");
  const [log, setLog] = useState<string[]>([]);
  const [result, setResult] = useState<SetResult | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setChoice("");
    setCustom("");
    setProvider("");
    setStage("idle");
    setLog([]);
    setResult(null);
    setError("");
    setOpen(false);
  }, [info.agentId, info.runtime]);

  const isCustom = choice === "__custom";
  const target = isCustom ? custom.trim() : choice;
  const option = info.options.find((o) => o.id === choice);
  const targetName = isCustom ? target : option?.name ?? target;
  const same = !!target && target === info.current;
  const valid = !!target && (!isCustom || /^[A-Za-z0-9][\w.-]{0,63}$/.test(target));

  if (info.runtime === "sdk") {
    return <div className="model-panel muted small">The Copilot SDK model is chosen per chat with the <strong>Model</strong> selector at the top right, before the first message. This agent runs in this app, so there is nothing deployed to change.</div>;
  }

  const apply = async () => {
    setStage("running");
    setLog([]);
    setError("");
    const ac = new AbortController();
    try {
      for await (const ev of sseJson<{ type: string; text?: string; message?: string; result?: SetResult }>("/api/models/set", { agentId: info.agentId, runtime: info.runtime, model: target, provider: provider || undefined }, ac.signal)) {
        if (ev.type === "log" && ev.text) setLog((l) => [...l, ev.text!]);
        else if (ev.type === "done") {
          setResult(ev.result ?? null);
          setStage("done");
        } else if (ev.type === "error") {
          setError(ev.message ?? "The change failed.");
          setStage("error");
        }
      }
    } catch (e) {
      setError((e as Error).message);
      setStage("error");
    }
    onChanged();
  };

  return (
    <div className={`model-panel ${info.error ? "bad" : ""}`}>
      <div className="model-row">
        <div>
          <span className="model-label">Model ({MODEL_KIND[info.runtime]})</span>{" "}
          <strong>{info.error ? "Unavailable" : info.currentName}</strong>
          {info.current && info.current !== info.currentName && <code className="small"> {info.current}</code>}
          {info.provider && <span className="muted small"> · {info.provider}</span>}
        </div>
        <button type="button" className="new-chat" onClick={() => setOpen((o) => !o)} disabled={stage === "running" || !!info.error}>{open ? "Close" : "Change model"}</button>
      </div>
      {info.error && <p className="model-note bad">⚠ {info.error}</p>}
      {info.warning && <p className="model-note warn">⚠ {info.warning}</p>}
      {info.differs && <p className="model-note warn">≠ {info.differs}</p>}
      {open && (
        <div className="model-change">
          <label>
            New model
            <select value={choice} onChange={(e) => { setChoice(e.target.value); setStage("idle"); }} disabled={stage === "running"}>
              <option value="">Choose…</option>
              {info.options.map((o) => <option key={o.id} value={o.id}>{o.name}{o.id === info.current ? " (current)" : ""}{o.deploy ? " (new deployment)" : ""}</option>)}
              {info.allowCustom && <option value="__custom">Other: enter an identifier…</option>}
            </select>
          </label>
          {option?.note && <p className="model-note muted">{option.note}</p>}
          {isCustom && (
            <div className="model-custom">
              <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Stored model identifier, for example GPT5Chat" aria-label="Model identifier" disabled={stage === "running"} />
              {info.runtime === "studio" && (
                <select value={provider} onChange={(e) => setProvider(e.target.value)} aria-label="Provider" disabled={stage === "running"}>
                  <option value="">Provider: none</option>
                  <option value="OpenAI">OpenAI</option>
                  <option value="AzureOpenAI">AzureOpenAI</option>
                  <option value="Anthropic">Anthropic</option>
                  <option value="GoogleVertexAI">GoogleVertexAI</option>
                </select>
              )}
              <p className="model-note warn">⚠ Copilot Studio accepts any identifier without checking it, and an unrecognized one can silently fall back to the default model. Use the exact value Studio stores for the model you picked in its model selector.</p>
            </div>
          )}
          {stage === "idle" && <button type="button" className="apply" disabled={!valid || same} onClick={() => setStage("review")}>{same ? "Already using this model" : "Review change"}</button>}
          {stage === "review" && (
            <div className="model-review">
              <p><strong>Change {RUNTIME_LABEL[info.runtime]} model to {targetName}?</strong></p>
              <p className="small">{IMPACT[info.runtime]}</p>
              <button type="button" className="apply" onClick={() => void apply()}>Apply to the live agent</button>{" "}
              <button type="button" className="new-chat" onClick={() => setStage("idle")}>Cancel</button>
            </div>
          )}
          {(stage === "running" || log.length > 0) && <ul className="model-log">{log.map((l, i) => <li key={i}>{l}</li>)}{stage === "running" && <li>Working…</li>}</ul>}
          {stage === "done" && result && (
            <p className="model-note ok">✓ Now configured as <strong>{result.currentName}</strong>. {result.note}</p>
          )}
          {stage === "error" && <p className="model-note bad">⚠ {error}</p>}
        </div>
      )}
    </div>
  );
}
