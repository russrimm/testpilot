import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RUNTIME_LABEL, VERTICALS, streamChat, type AgentInfo, type ChatMessage, type Runtime, type StudioStatus, type Vertical } from "./api";
import { Markdown } from "./Markdown";
import { Monitor } from "./Monitor";

const VERTICAL_LABEL: Record<Vertical, string> = { "cross-industry": "Cross-industry", "oil-gas": "Oil & Gas", energy: "Energy & Utilities" };
const HEALTH_DOT: Record<string, string> = { healthy: "●", degraded: "▲", critical: "■", idle: "○" };

export function App() {
  const [view, setViewState] = useState<"agents" | "monitor">(() => (location.hash === "#monitor" ? "monitor" : "agents"));
  const setView = (v: "agents" | "monitor") => {
    setViewState(v);
    history.replaceState(null, "", v === "monitor" ? "#monitor" : "#");
  };
  const [health, setHealth] = useState<string>("idle");
  useEffect(() => {
    const poll = () => fetch("/api/metrics?window=1h").then((r) => r.json()).then((m) => setHealth(m.health)).catch(() => setHealth("critical"));
    void poll();
    const id = setInterval(poll, 15_000);
    return () => clearInterval(id);
  }, []);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [models, setModels] = useState<{ id: string; name: string }[]>([]);
  const [status, setStatus] = useState<{ ok: boolean; error?: string } | null>(null);
  const [studio, setStudio] = useState<StudioStatus>({ configured: false, signedIn: false });
  const [runtime, setRuntime] = useState<Runtime>("sdk");
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState("");
  const [filter, setFilter] = useState<Vertical | "all">("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [model, setModel] = useState("");

  const refreshStudio = useCallback(() => fetch("/api/studio/status").then((r) => r.json()).then(setStudio).catch(() => {}), []);

  useEffect(() => {
    fetch("/api/agents").then((r) => r.json()).then(setAgents).catch(() => setStatus({ ok: false, error: "Cannot reach server" }));
    fetch("/api/models").then((r) => r.json()).then((d) => setModels(d.models ?? []));
    fetch("/api/status").then((r) => r.json()).then(setStatus).catch(() => {});
    void refreshStudio();
  }, [refreshStudio]);

  const signIn = async () => {
    setSigningIn(true);
    setSignInError("");
    try {
      const res = await fetch("/api/studio/login", { method: "POST" });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Sign-in failed");
      // Sign-in continues in a browser window; poll until the server reports it finished.
      for (let i = 0; i < 100; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const s: StudioStatus = await (await fetch("/api/studio/status")).json();
        setStudio(s);
        if (s.signedIn) return;
        if (s.error) throw new Error(s.error);
        if (!s.signingIn) throw new Error("Sign-in did not complete. Try again.");
      }
      throw new Error("Sign-in timed out. Try again.");
    } catch (e) {
      const msg = (e as Error).message;
      setSignInError(msg === "Failed to fetch" ? "Cannot reach the Bropilot server. Make sure `npm start` is running, then try again." : msg);
    } finally {
      setSigningIn(false);
    }
  };

  const visible = useMemo(() => agents.filter((a) => filter === "all" || a.vertical === filter), [agents, filter]);
  const selected = agents.find((a) => a.id === selectedId) ?? null;

  return (
    <div className="app">
      <header>
        <h1>🛰️ Bropilot <span>agent showcase on the Copilot SDK &amp; Copilot Studio</span></h1>
        <div className="segmented tabs" role="tablist" aria-label="View">
          <button role="tab" aria-selected={view === "agents"} className={view === "agents" ? "active" : ""} onClick={() => setView("agents")}>Agents</button>
          <button role="tab" aria-selected={view === "monitor"} className={view === "monitor" ? "active" : ""} onClick={() => setView("monitor")}>
            Monitoring <span className={`health-dot ${health}`} aria-label={`health: ${health}`}>{HEALTH_DOT[health] ?? "○"}</span>
          </button>
        </div>
        <div className="header-right">
          <div className="segmented" role="group" aria-label="Agent runtime">
            <button className={runtime === "sdk" ? "active" : ""} onClick={() => setRuntime("sdk")} title={RUNTIME_LABEL.sdk}>Copilot SDK</button>
            <button className={runtime === "studio" ? "active" : ""} onClick={() => setRuntime("studio")} disabled={!studio.configured} title={studio.configured ? `Chat with the ${RUNTIME_LABEL.studio}s published in Copilot Studio` : "Set STUDIO_* in .env"}>Standard Harness</button>
            <button className={runtime === "studio-gh" ? "active" : ""} onClick={() => setRuntime("studio-gh")} disabled={!studio.configured} title={studio.configured ? `Chat with the ${RUNTIME_LABEL["studio-gh"]}s published in Copilot Studio` : "Set STUDIO_* in .env"}>Copilot Harness</button>
            <button className={runtime === "foundry" ? "active" : ""} onClick={() => setRuntime("foundry")} title={`Chat with the ${RUNTIME_LABEL.foundry}s in your Foundry project (through azd)`}>Foundry</button>
          </div>
          {(runtime === "studio" || runtime === "studio-gh") && studio.configured && (studio.signedIn
            ? <span className="pill ok" title={studio.user}>Signed in</span>
            : <button className="signin" onClick={signIn} disabled={signingIn}>{signingIn ? "Check your browser…" : "Sign in to Copilot Studio"}</button>)}
          <label>
            Model
            <select value={model} onChange={(e) => setModel(e.target.value)} disabled={runtime !== "sdk"}>
              <option value="">Default</option>
              {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
          <span className={`pill ${status?.ok ? "ok" : "bad"}`} title={status?.error}>{status ? (status.ok ? "Copilot connected" : "Copilot not ready") : "…"}</span>
        </div>
      </header>
      {signInError && <div className="banner bad">⚠ {signInError}</div>}
      {view === "monitor" ? <Monitor /> : (
      <>
      <div className="banner">Live data: agents query NYISO, NOAA/NWS, USGS, Open-Meteo, GitHub, Microsoft MSRC, CISA and FIRST.org in real time. Nothing is simulated; analysis is informational, not operational or financial advice.</div>
      <main>
        <section className="gallery">
          <nav>
            {VERTICALS.map((v) => (
              <button key={v.id} className={filter === v.id ? "active" : ""} onClick={() => setFilter(v.id)}>{v.label}</button>
            ))}
          </nav>
          <div className="cards">
            {visible.map((a) => (
              <button key={a.id} className={`card ${a.vertical} ${selectedId === a.id ? "selected" : ""}`} onClick={() => setSelectedId(a.id)}>
                <div className="icon">{a.icon}</div>
                <div>
                  <h3>{a.name}</h3>
                  <p>{a.tagline}</p>
                  <small>{VERTICAL_LABEL[a.vertical]} · {a.tools.length} {a.tools.length === 1 ? "tool" : "tools"}</small>
                  <div className="tags" aria-label="Deployments">
                    {a.deployments.map((d) => <span key={d.runtime} className={`runtime-tag ${d.runtime} ${d.runtime === runtime ? "on" : ""}`}>{d.label}</span>)}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </section>
        <section className="workspace">
          {selected ? <Chat key={`${selected.id}:${model}:${runtime}`} agent={selected} model={model} runtime={runtime} studioReady={studio.signedIn} /> : <div className="empty">Pick an agent from the gallery to start chatting.</div>}
        </section>
      </main>
      </>
      )}
    </div>
  );
}

function Chat({ agent, model, runtime, studioReady }: { agent: AgentInfo; model: string; runtime: Runtime; studioReady: boolean }) {
  const [conversationId] = useState(() => crypto.randomUUID());
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => () => {
    abortRef.current?.abort();
    void fetch("/api/reset", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId }) });
  }, [conversationId]);

  const updateLast = (fn: (m: ChatMessage) => ChatMessage) => setMessages((ms) => ms.map((m, i) => (i === ms.length - 1 ? fn(m) : m)));

  const send = useCallback(async (text: string) => {
    if (!text.trim() || busy) return;
    setInput("");
    setBusy(true);
    setMessages((ms) => [...ms, { role: "user", text, tools: [] }, { role: "assistant", text: "", tools: [] }]);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      for await (const ev of streamChat({ conversationId, agentId: agent.id, message: text, model, runtime }, ac.signal)) {
        if (ev.type === "delta") updateLast((m) => ({ ...m, text: m.text + ev.text }));
        else if (ev.type === "tool_start") updateLast((m) => ({ ...m, tools: [...m.tools, { id: ev.id, name: ev.name, args: ev.args, status: "running" }] }));
        else if (ev.type === "tool_end") updateLast((m) => ({ ...m, tools: m.tools.map((t) => (t.id === ev.id ? { ...t, status: ev.success ? "ok" : "error", result: ev.result } : t)) }));
        else if (ev.type === "error") updateLast((m) => ({ ...m, error: ev.message }));
      }
    } catch (e) {
      if (!ac.signal.aborted) updateLast((m) => ({ ...m, error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  }, [agent.id, busy, conversationId, model, runtime]);

  const deployment = agent.deployments.find((d) => d.runtime === runtime);
  const studioUnavailable = !deployment;
  const needsStudio = runtime === "studio" || runtime === "studio-gh";
  const blocked = studioUnavailable || (needsStudio && !studioReady);

  return (
    <div className="chat">
      <div className="agent-head">
        <h2>{agent.icon} {agent.name} <span className={`runtime-tag ${runtime} on`} title={deployment?.ref ?? undefined}>{RUNTIME_LABEL[runtime]}</span></h2>
        <p>{agent.description}</p>
        <div className="chips">
          {deployment?.ref
            ? <span className="chip" title={runtime === "foundry" ? "Agent in your Foundry project" : "Published agent in your Power Platform environment"}>{deployment.ref}</span>
            : agent.tools.map((t) => <span key={t.name} className="chip" title={t.description}>{t.name}</span>)}
        </div>
      </div>
      <div className="messages">
        {studioUnavailable
          ? <div className="notice">{agent.name} has no {RUNTIME_LABEL[runtime]}. Available as: {agent.deployments.map((d) => d.label).join(", ")}. Switch runtime (top right) to use it.</div>
          : blocked && <div className="notice">Sign in to Copilot Studio (top right) to chat with the published agent.</div>}
        {messages.length === 0 && (
          <div className="samples">
            <p>Try:</p>
            {agent.samplePrompts.map((p) => <button key={p} onClick={() => send(p)} disabled={blocked}>{p}</button>)}
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>
            {m.tools.length > 0 && (
              <div className="trace">
                {m.tools.map((t) => (
                  <details key={t.id} className={t.status}>
                    <summary>{t.status === "running" ? "⏳" : t.status === "ok" ? "✅" : "❌"} <code>{t.name}</code></summary>
                    <pre>{JSON.stringify(t.args, null, 2)}</pre>
                    {t.result !== undefined && <pre className="result">{t.result.length > 2000 ? t.result.slice(0, 2000) + "…" : t.result}</pre>}
                  </details>
                ))}
              </div>
            )}
            {m.role === "assistant" ? <Markdown text={m.text} /> : <p>{m.text}</p>}
            {m.role === "assistant" && busy && i === messages.length - 1 && !m.text && m.tools.every((t) => t.status !== "running") && <span className="thinking">thinking…</span>}
            {m.error && <div className="error">⚠ {m.error}</div>}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void send(input); }}>
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder={`Message ${agent.name}…`} disabled={busy || blocked} />
        {busy ? <button type="button" onClick={() => abortRef.current?.abort()}>Stop</button> : <button type="submit" disabled={!input.trim()}>Send</button>}
      </form>
    </div>
  );
}
