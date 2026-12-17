import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RUNTIME_LABEL, VERTICALS, streamChat, type AgentInfo, type ChatMessage, type Runtime, type StudioStatus, type Vertical } from "./api";
import { Markdown } from "./Markdown";
import { Compare } from "./Compare";
import { Builder } from "./Builder";
import { StatsLine } from "./Stats";
import { Monitor } from "./Monitor";
import { Help } from "./Help";
import { ModelLine, ModelPanel, modelOf, useLiveModels, type ModelInfo } from "./Models";
import { Readiness, READINESS_LABEL, useReadiness } from "./Readiness";
import { conversationMarkdown, snapshotSubmission } from "./exports";
import { CopyAnswer, ExportControls } from "./ExportControls";

const VERTICAL_LABEL: Record<Vertical, string> = { "cross-industry": "Cross-industry", "oil-gas": "Oil & Gas", energy: "Energy & Utilities" };
const HEALTH_DOT: Record<string, string> = { healthy: "●", degraded: "▲", critical: "■", idle: "○" };

interface ChatState {
  conversationId: string;
  /** Fixed when the chat starts; the SDK session is tied to it. */
  model: string;
  messages: ChatMessage[];
  busy: boolean;
  draft: string;
}
const blankChat = (model: string): ChatState => ({ conversationId: crypto.randomUUID(), model, messages: [], busy: false, draft: "" });

type View = "agents" | "monitor" | "compare" | "build" | "help" | "setup";

export function App() {
  const [view, setViewState] = useState<View>(() => (location.hash === "#setup" ? "setup" : location.hash === "#monitor" ? "monitor" : location.hash === "#compare" ? "compare" : location.hash === "#build" ? "build" : location.hash === "#help" ? "help" : "agents"));
  // The builder starts the msagent CLI to read its status, so it is mounted only once someone opens it, and then kept so its work survives tab switches.
  const [builderOpened, setBuilderOpened] = useState(view === "build");
  const setView = (v: View) => {
    setViewState(v);
    if (v === "build") setBuilderOpened(true);
    history.replaceState(null, "", v === "agents" ? "#" : `#${v}`);
  };
  const [health, setHealth] = useState<string>("idle");
  useEffect(() => {
    const poll = () => fetch("/api/metrics?window=1h").then((r) => r.json()).then((m) => setHealth(m.health)).catch(() => setHealth("critical"));
    void poll();
    const id = setInterval(poll, 15_000);
    return () => clearInterval(id);
  }, []);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const live = useLiveModels();
  const readiness = useReadiness();
  const [status, setStatus] = useState<{ ok: boolean; error?: string } | null>(null);
  const [studio, setStudio] = useState<StudioStatus>({ configured: false, signedIn: false });
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState("");
  const [filter, setFilter] = useState<Vertical | "all">("all");
  const [typeFilter, setTypeFilter] = useState<Runtime | "all">("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  // Conversations live here, not in the Chat component, so they survive clicking to another agent and back. A chat
  // continues streaming in the background while another card is selected. They are cleared only by "New chat".
  const chatsRef = useRef<Record<string, ChatState>>({});
  const aborts = useRef(new Map<string, AbortController>());
  const [, rerender] = useState(0);
  const patch = (key: string, fn: (c: ChatState) => ChatState) => {
    chatsRef.current = { ...chatsRef.current, [key]: fn(chatsRef.current[key] ?? blankChat("")) };
    rerender((n) => n + 1);
  };
  const patchLast = (key: string, fn: (m: ChatMessage) => ChatMessage) =>
    patch(key, (c) => ({ ...c, messages: c.messages.map((m, i) => (i === c.messages.length - 1 ? fn(m) : m)) }));

  const sendMessage = async (key: string, agent: AgentInfo, runtime: Runtime, text: string) => {
    const cur = chatsRef.current[key];
    if (!text.trim() || cur?.busy) return;
    const defaultModel = modelOf(live.models, agent.id, runtime)?.current ?? "";
    const submission = snapshotSubmission(agent, agent.deployments.filter((d) => d.runtime === runtime), text);
    patch(key, (c) => ({ ...c, model: c.messages.length ? c.model : defaultModel, draft: "", busy: true, messages: [...c.messages, { role: "user", text, tools: [] }, { role: "assistant", text: "", tools: [], submission }] }));
    const chat = chatsRef.current[key];
    const ac = new AbortController();
    aborts.current.set(key, ac);
    // After "New chat" replaces the conversation, a late event from the old stream must not touch the new one.
    const isCurrent = () => chatsRef.current[key]?.conversationId === chat.conversationId;
    try {
      for await (const ev of streamChat({ conversationId: chat.conversationId, agentId: agent.id, message: text, model: chat.model, runtime }, ac.signal)) {
        if (!isCurrent()) break;
        if (ev.type === "run_started") patchLast(key, (m) => ({ ...m, run: ev.run }));
        else if (ev.type === "done") patchLast(key, (m) => ({ ...m, completionObserved: true }));
        else if (ev.type === "delta") patchLast(key, (m) => ({ ...m, text: m.text + ev.text }));
        else if (ev.type === "tool_start") patchLast(key, (m) => ({ ...m, tools: [...m.tools, { id: ev.id, name: ev.name, args: ev.args, status: "running" }] }));
        else if (ev.type === "tool_end") patchLast(key, (m) => ({ ...m, tools: m.tools.map((t) => (t.id === ev.id ? { ...t, status: ev.success ? "ok" : "error", result: ev.result } : t)) }));
        else if (ev.type === "error") patchLast(key, (m) => ({ ...m, error: ev.message }));
        else if (ev.type === "stats") patchLast(key, (m) => ({ ...m, stats: ev.stats }));
      }
    } catch (e) {
      if (!ac.signal.aborted && isCurrent()) patchLast(key, (m) => ({ ...m, error: (e as Error).message }));
    } finally {
      if (aborts.current.get(key) === ac) aborts.current.delete(key);
      if (isCurrent()) patch(key, (c) => ({ ...c, busy: false }));
    }
  };

  const newChat = (key: string) => {
    const old = chatsRef.current[key];
    aborts.current.get(key)?.abort();
    if (old) void fetch("/api/reset", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId: old.conversationId }) });
    chatsRef.current = { ...chatsRef.current, [key]: blankChat("") };
    rerender((n) => n + 1);
  };

  const refreshStudio = useCallback(() => fetch("/api/studio/status").then(async (r) => {
    if (!r.ok) throw new Error(`Studio status read failed (HTTP ${r.status})`);
    setStudio(await r.json());
  }).catch((e: Error) => setStudio({ configured: false, signedIn: false, error: e.message })), []);
  const refreshStatus = useCallback(() => fetch("/api/status").then(async (r) => {
    if (!r.ok) throw new Error(`Copilot status read failed (HTTP ${r.status})`);
    setStatus(await r.json());
  }).catch((e: Error) => setStatus({ ok: false, error: e.message })), []);

  useEffect(() => {
    fetch("/api/agents").then((r) => r.json()).then(setAgents).catch(() => setStatus({ ok: false, error: "Cannot reach server" }));
    void refreshStatus();
    void refreshStudio();
  }, [refreshStudio, refreshStatus]);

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
        if (s.signedIn) { void readiness.refresh(); return; }
        if (s.error) throw new Error(s.error);
        if (!s.signingIn) throw new Error("Sign-in did not complete. Try again.");
      }
      throw new Error("Sign-in timed out. Try again.");
    } catch (e) {
      const msg = (e as Error).message;
      setSignInError(msg === "Failed to fetch" ? "Cannot reach the TestPilot server. Make sure `npm start` is running, then try again." : msg);
    } finally {
      setSigningIn(false);
    }
  };

  // One entry per deployed agent. A deployed agent is exactly one type; the same specialist prompt deployed to another
  // platform is a separate agent with its own entry and tag.
  const entries = useMemo(() => agents.flatMap((agent) => agent.deployments.map((deployment) => ({ key: `${agent.id}|${deployment.runtime}`, agent, deployment }))), [agents]);
  const visible = useMemo(
    () => entries.filter((e) => (filter === "all" || e.agent.vertical === filter) && (typeFilter === "all" || e.deployment.runtime === typeFilter)),
    [entries, filter, typeFilter],
  );
  const selected = entries.find((e) => e.key === selectedKey) ?? null;
  const runtime: Runtime = selected?.deployment.runtime ?? "sdk";
  const activeChat = selected ? chatsRef.current[selected.key] : undefined;
  const selectedModel = selected ? modelOf(live.models, selected.agent.id, runtime) : undefined;
  // Drafting does not lock a model. Resolve the saved per-agent default at the first send.
  const sdkChoice = (key: string) => {
    const info = modelOf(live.models, key.split("|")[0], "sdk");
    const id = chatsRef.current[key]?.messages.length ? chatsRef.current[key].model : info?.current;
    return id ? info?.options.find((m) => m.id === id)?.name ?? id : "Copilot default";
  };

  return (
    <div className="app">
      <header>
        <h1>🛰️ TestPilot <span>agent showcase on the Copilot SDK &amp; Copilot Studio</span></h1>
        <div className="segmented tabs" role="tablist" aria-label="View">
          <button role="tab" aria-selected={view === "agents"} className={view === "agents" ? "active" : ""} onClick={() => setView("agents")}>Agents</button>
          <button role="tab" aria-selected={view === "compare"} className={view === "compare" ? "active" : ""} onClick={() => setView("compare")}>Compare</button>
          <button role="tab" aria-selected={view === "build"} className={view === "build" ? "active" : ""} onClick={() => setView("build")}>Build</button>
          <button role="tab" aria-selected={view === "monitor"} className={view === "monitor" ? "active" : ""} onClick={() => setView("monitor")}>
            Monitoring <span className={`health-dot ${health}`} aria-label={`health: ${health}`}>{HEALTH_DOT[health] ?? "○"}</span>
          </button>
          <button role="tab" aria-selected={view === "help"} className={view === "help" ? "active" : ""} onClick={() => setView("help")}>Help &amp; About</button>
          <button role="tab" aria-selected={view === "setup"} className={view === "setup" ? "active" : ""} onClick={() => setView("setup")}>Platform readiness</button>
        </div>
        <div className="header-right">
          {(runtime === "studio" || runtime === "studio-gh") && studio.configured && (studio.signedIn
            ? <span className="pill" title={studio.user}>Studio account cached</span>
            : <button className="signin" onClick={signIn} disabled={signingIn}>{signingIn ? "Check your browser…" : "Sign in to Copilot Studio"}</button>)}
          <ModelLine info={selectedModel} loading={live.loading} sdkChoice={selected && runtime === "sdk" ? sdkChoice(selected.key) : undefined} />
          <span className={`pill ${status?.ok ? "ok" : "bad"}`} title={status?.error ?? "SDK authentication only; chat access is unverified."}>{status ? (status.ok ? "Copilot authenticated" : status.error ? "Copilot status unknown" : "Copilot sign-in required") : "…"}</span>
        </div>
      </header>
      {signInError && <div className="banner bad">⚠ {signInError}</div>}
      {live.error && <div className="banner bad">Model discovery failed: {live.error} <button type="button" onClick={() => void live.refresh(true)}>Refresh models</button></div>}
      <Compare agents={agents} studioReady={studio.signedIn} hidden={view !== "compare"} />
      {builderOpened && <Builder hidden={view !== "build"} />}
      {view === "setup" ? <Readiness readiness={readiness} models={live.models} modelError={live.error} onRecheck={async () => { await Promise.all([readiness.refresh(), refreshStatus(), refreshStudio(), live.refresh(true)]); }} /> : view === "help" ? <Help /> : view === "monitor" ? <Monitor /> : view === "compare" || view === "build" ? null : (
      <>
      <div className="banner">Live data: agents query NYISO, NOAA/NWS, USGS, Open-Meteo, GitHub, Microsoft MSRC, CISA and FIRST.org in real time. Nothing is simulated; analysis is informational, not operational or financial advice.</div>
      <main>
        <section className="gallery">
          <nav>
            {VERTICALS.map((v) => (
              <button key={v.id} className={filter === v.id ? "active" : ""} onClick={() => setFilter(v.id)}>{v.label}</button>
            ))}
          </nav>
          <nav aria-label="Agent type">
            <button className={typeFilter === "all" ? "active" : ""} onClick={() => setTypeFilter("all")}>All types</button>
            {(Object.keys(RUNTIME_LABEL) as Runtime[]).map((r) => (
              <button key={r} className={typeFilter === r ? "active" : ""} onClick={() => setTypeFilter(r)} title={RUNTIME_LABEL[r]}>{RUNTIME_LABEL[r].replace(" Agent", "")}</button>
            ))}
          </nav>
          <div className="cards">
            {visible.map(({ key, agent: a, deployment: d }) => (
              <button key={key} className={`card ${a.vertical} ${selectedKey === key ? "selected" : ""}`} onClick={() => setSelectedKey(key)}>
                <div className="icon">{a.icon}</div>
                <div>
                  <h3>{a.name}</h3>
                  <p>{a.tagline}</p>
                  <small>{VERTICAL_LABEL[a.vertical]} · {d.runtime === "sdk" ? `${a.tools.length} ${a.tools.length === 1 ? "tool" : "tools"}` : d.ref}</small>
                  <div className="tags">
                    <span className={`runtime-tag ${d.runtime} on`}>{d.label}</span>
                    <span className="chat-state">{readiness.error ? "Status unknown" : (() => { const p = readiness.data?.platforms.find((p) => p.runtime === d.runtime); return p ? READINESS_LABEL[p.state] : "Status unchecked"; })()}</span>
                    {chatsRef.current[key]?.busy ? <span className="chat-state busy">● replying…</span> : chatsRef.current[key]?.messages.length ? <span className="chat-state">💬 chat kept</span> : null}
                  </div>
                  <ModelLine info={modelOf(live.models, a.id, d.runtime)} loading={live.loading} sdkChoice={d.runtime === "sdk" ? sdkChoice(key) : undefined} />
                </div>
              </button>
            ))}
          </div>
        </section>
        <section className="workspace">
          {selected ? (
            <Chat
              key={selected.key}
              agent={selected.agent}
              runtime={runtime}
              chat={activeChat ?? blankChat("")}
              modelInfo={selectedModel}
              onModelChanged={() => void live.refresh(true)}
              studioReady={studio.signedIn}
              onSend={(text) => void sendMessage(selected.key, selected.agent, runtime, text)}
              onDraft={(text) => patch(selected.key, (c) => ({ ...c, draft: text }))}
              onStop={() => aborts.current.get(selected.key)?.abort()}
              onNew={() => newChat(selected.key)}
              onSetup={() => setView("setup")}
            />
          ) : <div className="empty">Pick an agent from the gallery to start chatting.</div>}
        </section>
      </main>
      </>
      )}
    </div>
  );
}

function Chat({ agent, runtime, chat, modelInfo, onModelChanged, studioReady, onSend, onDraft, onStop, onNew, onSetup }: {
  agent: AgentInfo;
  runtime: Runtime;
  chat: ChatState;
  modelInfo?: ModelInfo;
  onModelChanged: () => void;
  studioReady: boolean;
  onSend: (text: string) => void;
  onDraft: (text: string) => void;
  onStop: () => void;
  onNew: () => void;
  onSetup: () => void;
}) {
  const { messages, busy, draft: input } = chat;
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const deployment = agent.deployments.find((d) => d.runtime === runtime);
  const studioUnavailable = !deployment;
  const needsStudio = runtime === "studio" || runtime === "studio-gh";
  const blocked = studioUnavailable || (needsStudio && !studioReady);
  const send = (text: string) => onSend(text);

  return (
    <div className="chat">
      <div className="agent-head">
        <div className="head-row">
          <h2>{agent.icon} {agent.name} <span className={`runtime-tag ${runtime} on`} title={deployment?.ref ?? undefined}>{RUNTIME_LABEL[runtime]}</span></h2>
          <button type="button" className="new-chat" onClick={onNew} disabled={!messages.length && !busy} title="Clear this conversation and start a new one with this agent">New chat</button>
        </div>
        <p>{agent.description}</p>
        <div className="chips">
          {deployment?.ref
            ? <span className="chip" title={runtime === "foundry" ? "Agent in your Foundry project" : "Published agent in your Power Platform environment"}>{deployment.ref}</span>
            : agent.tools.map((t) => <span key={t.name} className="chip" title={t.description}>{t.name}</span>)}
        </div>
        {modelInfo && <ModelPanel info={modelInfo} onChanged={onModelChanged} />}
        {runtime === "sdk" && messages.length > 0 && <p className="model-note muted small">This chat uses {chat.model || "Copilot default"}. Start a new chat to use a changed agent default.</p>}
        <ExportControls kind="conversation" disabled={!messages.length} markdown={() => conversationMarkdown(messages, busy)} />
      </div>
      <div className="messages">
        {studioUnavailable
          ? <div className="notice">{agent.name} has no {RUNTIME_LABEL[runtime]}. Available as: {agent.deployments.map((d) => d.label).join(", ")}.</div>
          : blocked && <div className="notice">Studio configuration or sign-in has not been established. <button type="button" onClick={onSetup}>Review platform readiness</button></div>}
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
            {m.stats && <StatsLine stats={m.stats} />}
            {m.role === "assistant" && <CopyAnswer text={m.text} partial={!m.completionObserved || !!m.error} />}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <form onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <input value={input} onChange={(e) => onDraft(e.target.value)} placeholder={`Message ${agent.name}…`} disabled={busy || blocked} />
        {busy ? <button type="button" onClick={onStop}>Stop</button> : <button type="submit" disabled={!input.trim()}>Send</button>}
      </form>
    </div>
  );
}
