import { useState } from "react";
import { ChatHistory, type HistoryChat } from "./history";

export function HistoryControls({ history, onChange }: { history: ChatHistory; onChange: () => void }) {
  const [confirmClear, setConfirmClear] = useState(false);
  const act = (fn: () => void) => { fn(); onChange(); };
  return <div className="history-controls">
    {history.error && <div role="alert" className="error">{history.error}</div>}
    <details>
      <summary>Browser history</summary>
      <p>Opt-in saving stores prompts, answers, drafts, tool arguments/results, and visible run metadata in THIS browser. These may contain sensitive data. No cloud/server history storage or public sharing is created. Anyone with access to this browser profile may read it. Agent requests still go to their configured services.</p>
      <p>Live chats remain in memory. Reloaded chats are read-only transcripts, not restored remote context. Saving is bounded to 50 chats / a 5 MB UTF-16 storage budget; no chats are silently evicted. Browser quotas may be lower.</p>
      <p role="status">{history.enabled ? history.saved ? "Browser history saved." : "Browser saving enabled; changes not yet saved." : "Browser saving is off. Live work is memory-only."}</p>
      {!history.enabled ? <button type="button" onClick={() => act(() => history.enable())}>Enable browser saving</button> : <>
        <button type="button" onClick={() => act(() => history.disable(true))}>Disable saving and delete saved history</button>
        <button type="button" onClick={() => act(() => history.disable(false))}>Disable saving; keep existing saved history</button>
      </>}
      <button type="button" onClick={() => setConfirmClear(true)}>Clear saved history</button>
      {confirmClear && <div>
        <p>Delete all saved transcripts in this browser? Live chats remain in memory, but these existing chats will no longer be saved, even if still streaming. New chats can be saved when saving is enabled.</p>
        <button type="button" onClick={() => { act(() => history.clear()); setConfirmClear(false); }}>Confirm clear saved history</button>
        <button type="button" onClick={() => setConfirmClear(false)}>Cancel clear</button>
      </div>}
      {history.error && <button type="button" onClick={() => act(() => history.flush())}>Retry history operation</button>}
    </details>
  </div>;
}

export function ConversationControls({ history, chat, onSelect, onChange, onDelete }: {
  history: ChatHistory; chat: HistoryChat; onSelect: (id: string) => void; onChange: () => void; onDelete: () => void;
}) {
  const [rename, setRename] = useState(false);
  const [name, setName] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  return <div className="conversation-controls">
    <label>Conversation <select aria-label="Conversation" value={chat.id} onChange={(e) => { setRename(false); setConfirmDelete(false); onSelect(e.target.value); }}>
      {[...history.chats.values()].filter((c) => c.agentId === chat.agentId && c.runtime === chat.runtime).map((c) =>
        <option key={c.id} value={c.id}>{c.name} — {c.readOnly ? "read-only transcript" : `live (in memory)${c.busy ? " — replying" : ""}`}</option>)}
    </select></label>
    <button type="button" onClick={() => { setName(chat.name); setRename(true); }}>Rename chat</button>
    <button type="button" onClick={() => setConfirmDelete(true)}>Delete chat</button>
    {rename && <form onSubmit={(e) => { e.preventDefault(); history.rename(chat.id, name); onChange(); setRename(false); }}>
      <input aria-label="Chat name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
      <button type="submit" disabled={!name.trim()}>Save name</button>
      <button type="button" onClick={() => setRename(false)}>Cancel rename</button>
    </form>}
    {confirmDelete && <div>
      <p>Delete this chat and its saved transcript? An active request will be stopped locally; remote work or billing cancellation is not guaranteed.</p>
      <button type="button" onClick={() => { onDelete(); setConfirmDelete(false); }}>Confirm delete chat</button>
      <button type="button" onClick={() => setConfirmDelete(false)}>Cancel delete</button>
    </div>}
  </div>;
}
