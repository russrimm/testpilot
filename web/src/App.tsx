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
import { ChatHistory, type HistoryChat } from "./history";
import { HistoryControls, ConversationControls } from "./HistoryControls";
import { applyEvent, settleTurn } from "./recovery";

const VERTICAL_LABEL: Record<Vertical, string> = { "cross-industry": "Cross-industry", "oil-gas": "Oil & Gas", energy: "Energy & Utilities" };
const HEALTH_DOT: Record<string, string> = { healthy: "●", degraded: "▲", critical: "■", idle: "○" };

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

  const [chatHistory] = useState(() => new ChatHistory(() => localStorage));
  // Selection is per deployment; chat state and controllers are keyed only by stable chat IDs.
  const selectedChats = useRef(new Map<string, string>());
  const aborts = useRef(new Map<string, AbortController>());
  const [revision, rerender] = useState(0);
  const [, renderPersistence] = useState(0);
  const changed = () => rerender((n) => n + 1);
  const patch = (key: string, fn: (c: HistoryChat) => HistoryChat) => {
    chatHistory.update(key, fn);
    rerender((n) => n + 1);
  };
  useEffect(() => {
    const timer = setTimeout(() => { chatHistory.flush(); renderPersistence((n) => n + 1); }, 750);
    return () => clearTimeout(timer);
    // Persistence status rendering does not schedule another write.
  }, [revision, chatHistory]);
  useEffect(() => {
    const flush = () => chatHistory.flush();
    const hidden = () => { if (document.visibilityState === "hidden") flush(); };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hidden);
    return () => { window.removeEventListener("pagehide", flush); document.removeEventListener("visibilitychange", hidden); flush(); };
  }, [chatHistory]);
  const patchLast = (key: string, fn: (m: ChatMessage) => ChatMessage) =>
    patch(key, (c) => ({ ...c, messages: c.messages.map((m, i) => (i === c.messages.length - 1 ? fn(m) : m)) }));

  const sendMessage = async (key: string, agent: AgentInfo, runtime: Runtime, text: string, previous?: ChatMessage) => {
    const cur = chatHistory.chats.get(key);
    if (!text.trim() || !cur || cur.busy || cur.readOnly || cur.interrupted) return;
    const defaultModel = modelOf(live.models, agent.id, runtime)?.current ?? "";
    const submission = snapshotSubmission(agent, agent.deployments.filter((d) => d.runtime === runtime), text);
    const attempt = { number: previous ? (previous.attempt?.number ?? 1) + 1 : 1, submittedAt: submission.submittedAt, retryOf: previous?.submission?.submittedAt };
    patch(key, (c) => ({ ...c, model: c.messages.length ? c.model : defaultModel, draft: "", busy: true, messages: [...c.messages, { role: "user", text, tools: [] }, { role: "assistant", text: "", tools: [], submission, outcome: "running", attempt }] }));
    const chat = chatHistory.chats.get(key)!;
    chatHistory.flush();
    const ac = new AbortController();
    aborts.current.set(key, ac);
    const isCurrent = () => chatHistory.chats.get(key)?.conversationId === chat.conversationId && aborts.current.get(key) === ac;
    let transportError: string | undefined;
    try {
      for await (const ev of streamChat({ conversationId: chat.conversationId, agentId: agent.id, message: text, model: chat.model, runtime }, ac.signal)) {
        if (!isCurrent()) break;
        if (ac.signal.aborted) break;
        patchLast(key, (m) => applyEvent(m, ev));
      }
    } catch (e) {
      if (!ac.signal.aborted) transportError = (e as Error).message;
    } finally {
      if (isCurrent()) patch(key, (c) => {
        const messages = c.messages.map((m, i) => i === c.messages.length - 1 ? settleTurn(m, ac.signal.aborted, transportError) : m);
        const uncertain = messages.at(-1)?.outcome !== "completed";
        return { ...c, messages, busy: false, interrupted: uncertain, conversationId: uncertain ? undefined : c.conversationId };
      });
      if (aborts.current.get(key) === ac) aborts.current.delete(key);
      chatHistory.flush();
      changed();
    }
  };

  const newChat = (key: string, agent: AgentInfo, runtime: Runtime, draft = "") => {
    const chat = chatHistory.create(agent.id, agent.name, runtime, draft);
    selectedChats.current.set(key, chat.id);
    changed();
  };
  const selectAgent = (key: string, agent: AgentInfo, runtime: Runtime) => {
    if (!chatHistory.chats.has(selectedChats.current.get(key) ?? "")) {
      const existing = [...chatHistory.chats.values()].find((c) => c.agentId === agent.id && c.runtime === runtime);
      if (existing) selectedChats.current.set(key, existing.id);
      else newChat(key, agent, runtime);
    }
    setSelectedKey(key);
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
  const activeChat = selected ? chatHistory.chats.get(selectedChats.current.get(selected.key) ?? "") : undefined;
  const selectedModel = selected ? modelOf(live.models, selected.agent.id, runtime) : undefined;
  // Drafting does not lock a model. Resolve the saved per-agent default at the first send.
  const sdkChoice = (key: string) => {
    const info = modelOf(live.models, key.split("|")[0], "sdk");
    const c = chatHistory.chats.get(selectedChats.current.get(key) ?? "");
    const id = c?.messages.length ? c.model : info?.current;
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
      <HistoryControls history={chatHistory} onChange={changed} />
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
              <button key={key} className={`card ${a.vertical} ${selectedKey === key ? "selected" : ""}`} onClick={() => selectAgent(key, a, d.runtime)}>
                <div className="icon">{a.icon}</div>
                <div>
                  <h3>{a.name}</h3>
                  <p>{a.tagline}</p>
                  <small>{VERTICAL_LABEL[a.vertical]} · {d.runtime === "sdk" ? `${a.tools.length} ${a.tools.length === 1 ? "tool" : "tools"}` : d.ref}</small>
                  <div className="tags">
                    <span className={`runtime-tag ${d.runtime} on`}>{d.label}</span>
                    <span className="chat-state">{readiness.error ? "Status unknown" : (() => { const p = readiness.data?.platforms.find((p) => p.runtime === d.runtime); return p ? READINESS_LABEL[p.state] : "Status unchecked"; })()}</span>
                    {[...chatHistory.chats.values()].some((c) => c.agentId === a.id && c.runtime === d.runtime && c.busy) ? <span className="chat-state busy">● replying…</span> : [...chatHistory.chats.values()].some((c) => c.agentId === a.id && c.runtime === d.runtime && c.messages.length) ? <span className="chat-state">💬 chats kept</span> : null}
                  </div>
                  <ModelLine info={modelOf(live.models, a.id, d.runtime)} loading={live.loading} sdkChoice={d.runtime === "sdk" ? sdkChoice(key) : undefined} />
                </div>
              </button>
            ))}
          </div>
        </section>
        <section className="workspace">
          {selected && activeChat ? (
            <>
            <ConversationControls history={chatHistory} chat={activeChat}
              onSelect={(id) => { selectedChats.current.set(selected.key, id); changed(); }}
              onChange={changed}
              onDelete={() => {
                aborts.current.get(activeChat.id)?.abort();
                aborts.current.delete(activeChat.id);
                chatHistory.delete(activeChat.id);
                const next = [...chatHistory.chats.values()].find((c) => c.agentId === selected.agent.id && c.runtime === runtime);
                if (next) selectedChats.current.set(selected.key, next.id);
                else newChat(selected.key, selected.agent, runtime);
                changed();
              }} />
            <Chat
              key={activeChat.id}
              agent={selected.agent}
              runtime={runtime}
              chat={activeChat}
              modelInfo={selectedModel}
              onModelChanged={() => void live.refresh(true)}
              studioReady={studio.signedIn}
              onSend={(text) => void sendMessage(activeChat.id, selected.agent, runtime, text)}
              onDraft={(text) => patch(activeChat.id, (c) => ({ ...c, draft: text }))}
              onStop={() => aborts.current.get(activeChat.id)?.abort()}
              onNew={() => newChat(selected.key, selected.agent, runtime)}
              onReuse={(text) => newChat(selected.key, selected.agent, runtime, text ?? [...activeChat.messages].reverse().find((m) => m.role === "user")?.text ?? activeChat.draft)}
              onRetry={(message) => {
                const fresh = chatHistory.create(selected.agent.id, selected.agent.name, runtime);
                selectedChats.current.set(selected.key, fresh.id);
                changed();
                void sendMessage(fresh.id, selected.agent, runtime, message.submission!.prompt, message);
              }}
              onSetup={() => setView("setup")}
            />
            </>
          ) : <div className="empty">Pick an agent from the gallery to start chatting.</div>}
        </section>
      </main>
      </>
      )}
    </div>
  );
}

function Chat({ agent, runtime, chat, modelInfo, onModelChanged, studioReady, onSend, onDraft, onStop, onNew, onReuse, onRetry, onSetup }: {
  agent: AgentInfo;
  runtime: Runtime;
  chat: HistoryChat;
  modelInfo?: ModelInfo;
  onModelChanged: () => void;
  studioReady: boolean;
  onSend: (text: string) => void;
  onDraft: (text: string) => void;
  onStop: () => void;
  onNew: () => void;
  onReuse: (text?: string) => void;
  onRetry: (message: ChatMessage) => void;
  onSetup: () => void;
}) {
  const { messages, busy, draft: input } = chat;
  const endRef = useRef<HTMLDivElement>(null);
  const [retry, setRetry] = useState<ChatMessage>();
  const retrying = useRef(false);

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
          <button type="button" className="new-chat" onClick={onNew} title="Start a fresh conversation; keep existing chats and background replies">{chat.readOnly ? "Start new chat from transcript" : "New chat"}</button>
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
        {chat.readOnly && <div className="notice">Read-only transcript. Context was not restored; no remote conversation is resumed or prompts replayed. {chat.interrupted && "This chat was in flight when saved; its output is interrupted and may be partial."}
          <button type="button" onClick={() => onReuse()}>Reuse last prompt in new chat</button>
          {chat.draft && <p>Saved draft: {chat.draft}</p>}
        </div>}
        {studioUnavailable
          ? <div className="notice">{agent.name} has no {RUNTIME_LABEL[runtime]}. Available as: {agent.deployments.map((d) => d.label).join(", ")}.</div>
          : blocked && <div className="notice">Studio configuration or sign-in has not been established. <button type="button" onClick={onSetup}>Review platform readiness</button></div>}
        {messages.length === 0 && !chat.readOnly && (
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
                    <summary>{t.status === "interrupted" || (t.status === "running" && chat.readOnly) ? "Interrupted / remote outcome unknown" : t.status === "running" ? "⏳" : t.status === "ok" ? "✅" : "❌"} <code>{t.name}</code></summary>
                    <pre>{JSON.stringify(t.args, null, 2)}</pre>
                    {t.result !== undefined && <pre className="result">{t.result.length > 2000 ? t.result.slice(0, 2000) + "…" : t.result}</pre>}
                  </details>
                ))}
              </div>
            )}
            {m.role === "assistant" ? <Markdown text={m.text} /> : <p>{m.text}</p>}
            {m.role === "assistant" && busy && i === messages.length - 1 && !m.text && m.tools.every((t) => t.status !== "running") && <span className="thinking">thinking…</span>}
            {m.error && <div className="error">⚠ {m.error}</div>}
            {m.role === "assistant" && <p className="small" role="status">Outcome: {m.outcome ?? (m.error ? "failed" : m.completionObserved ? "completed" : "unknown")}</p>}
            {m.attempt && <p className="small">Attempt {m.attempt.number} · {m.attempt.submittedAt}{m.attempt.retryOf && <> · Fresh-context retry of {m.attempt.retryOf}</>}</p>}
            {m.role === "user" && <button type="button" onClick={() => onReuse(m.text)}>Edit / reuse prompt</button>}
            {m.role === "assistant" && ["failed", "interrupted", "stopped"].includes(m.outcome ?? "") && m.submission && !busy &&
              <button type="button" onClick={() => { retrying.current = false; setRetry(m); }}>Retry in fresh context</button>}
            {m.stats && <StatsLine stats={m.stats} />}
            {m.role === "assistant" && <CopyAnswer text={m.text} partial={m.outcome ? m.outcome !== "completed" : !m.completionObserved || !!m.error} />}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      {retry !== undefined && <div role="dialog" aria-label="Confirm chat retry" className="notice">
        This sends the exact original prompt as a new paid request in a fresh chat, without previous context. Remote work and billing may have continued; this can duplicate work. The original transcript is kept. Current model configuration will be captured for this new attempt.
        <pre>{retry.submission!.prompt}</pre>
        <button type="button" onClick={() => {
          if (retrying.current) return;
          retrying.current = true;
          onRetry(retry);
          setRetry(undefined);
        }}>Confirm paid retry</button>
        <button type="button" onClick={() => setRetry(undefined)}>Cancel retry</button>
      </div>}
      {chat.interrupted && !chat.readOnly && <div className="notice">Remote outcome is uncertain. This conversation cannot be continued; reuse a prompt or confirm a fresh-context retry.</div>}
      <p className="muted small">Stop ends local waiting only; it does not guarantee remote cancellation or stop billing. No automatic retry or replay.</p>
      {!chat.readOnly && !chat.interrupted && <form onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <input aria-label="Message" value={input} onChange={(e) => onDraft(e.target.value)} placeholder={`Message ${agent.name}…`} disabled={busy || blocked} />
        {busy ? <button type="button" onClick={onStop}>Stop</button> : <button type="submit" disabled={!input.trim()}>Send</button>}
      </form>}
    </div>
  );
}
