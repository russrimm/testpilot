const REPO_URL = "https://github.com/russrimm/testpilot";

export function Help() {
  return (
    <section className="help" aria-labelledby="help-title">
      <div className="help-content">
        <h2 id="help-title">Help &amp; About</h2>
        <p className="help-intro">TestPilot brings live-data specialist agents together across the Copilot SDK, Copilot Studio, and Microsoft Foundry.</p>
        <section className="panel" aria-labelledby="help-start">
          <h3 id="help-start">Getting started</h3>
          <ol>
            <li>Open <strong>Platform readiness</strong> for an SDK-first setup checklist, known account and target, and <strong>Recheck</strong>. Checks are nonbillable and advisory: cached sign-in and model reads cannot prove chat or tool access. All agent cards remain inspectable.</li>
            <li>Open <strong>Agents</strong>, filter by industry or agent type, and select a card. Each card represents one deployed agent.</li>
            <li>Try a sample prompt or ask your own question. Expand tool steps to see the live data behind the answer.</li>
            <li>Open <strong>Change model</strong> on any agent to choose from its harness's live catalog and review the change. SDK defaults are saved per agent; use <strong>New chat</strong> to apply one to a fresh conversation. Copilot Studio agents may require sign-in.</li>
            <li>Switch cards without losing your conversations. Replies keep streaming while you browse.</li>
          </ol>
          <p>Use <strong>Compare</strong> to ask an agent's platforms the same prompt: the original question plus two agent-specific questions. Prompts are editable; only the default prompt's original source check is scored where available, not the added questions. Open <strong>Monitoring</strong> for live health, latency, usage, and tool errors.</p>
          <p>Both Studio harnesses can call typed tools through MCP, but this app's Studio activity adapter does not expose their tool trace. No steps shown does not mean no tools ran. Comparison model labels capture configuration at run start, including saved SDK defaults; only a model explicitly reported in a service response is labeled service-confirmed.</p>
          <p>Use <strong>Copy answer</strong> under an assistant reply to copy its current text, or <strong>Export conversation Markdown</strong> to download the current chat. Compare offers <strong>Export comparison Markdown</strong> and <strong>Export comparison JSON</strong>. Downloads include the exact submitted prompt (not later edits), selected agent/deployments, available client/server timestamps, model snapshots, labeled costs, source checks, and tool trace. Missing metadata stays unknown; partial/error output is labeled and is not proof of success or billing.</p>
          <p>Exports are local browser downloads, not public links or server-stored history. They include user content and available tool arguments/results, which can contain sensitive data; review before sharing. Copy includes only answer text, including partial text. Clipboard or download initiation failures appear beside the controls; check your browser's downloads to confirm the file was saved.</p>
          <p><strong>New chat</strong> creates a separate conversation without deleting existing chats or stopping background replies. Use the <strong>Conversation</strong> selector to switch live chats with their own session context and drafts. Rename or delete a chat beside the selector. Deleting stops its request locally, but cannot guarantee remote cancellation or prevent billing.</p>
          <p><strong>Browser history</strong> is off by default. Enabling it stores prompts, answers, drafts, tool arguments/results, and visible metadata in THIS browser profile, not cloud/server history or a public link. Content may be sensitive; anyone with access to the profile may read it. Saving is limited to 50 chats / 5 MB. Storage denial, quota, or corrupt/version-invalid data is reported; live work stays in memory and is not claimed saved. Changes are debounced, with final and lifecycle flushes where feasible; browser crashes can lose the latest changes.</p>
          <p>After reload, saved chats are <strong>read-only transcripts</strong>; live remote context is not restored and old prompts are never replayed automatically. In-flight snapshots are labeled interrupted. <strong>Start new chat from transcript</strong> creates fresh context; <strong>Reuse last prompt in new chat</strong> only fills an editable draft and does not send it. Exports preserve recorded metadata, not today's model settings.</p>
          <p>Browser history offers disable-and-delete or disable-and-keep controls. Kept transcripts remain readable, but saving stops. <strong>Clear saved history</strong> removes all saved records and prevents existing live chats, including active streams, from saving themselves again; new chats can still be saved while enabled. A failed deletion is explicitly reported and must be retried before assuming disk data is gone.</p>
          <p>New assistant replies have explicit <strong>completed, stopped, interrupted, or failed</strong> outcomes. A stream without a completion marker is interrupted, not successful; a terminal error stays failed even if a completion marker follows. Partial answers and tool output are preserved. Unfinished tools have unknown remote outcomes, not confirmed remote failures. <strong>Stop</strong> ends local waiting only, not necessarily remote work or billing.</p>
          <p><strong>Edit / reuse prompt</strong> fills an editable draft in a fresh chat without sending. <strong>Retry in fresh context</strong> requires confirmation before sending the exact original prompt as another potentially paid request, without previous conversation context. The original record is kept. An uncertain conversation cannot be continued in the same context. No automatic retry, reconnect, replay, request resumability, or exactly-once execution is provided; a retry may duplicate remote work and charges.</p>
          <p>Compare lets you select unsuccessful platforms and <strong>Retry selected platforms</strong> after confirmation. It uses the original submitted agent and prompt, not edited form fields. Successful columns keep their original evidence; retried columns start clean with new attempt numbers, timestamps, and model snapshots when available. These are separate attempts at different times, not one simultaneous benchmark. Exports preserve explicit outcomes, attempt metadata, and whether the outer comparison completion marker was observed; old unknown metadata stays unknown.</p>
          <p>Use <strong>Build</strong> to create your own Copilot Studio agent with Microsoft's preview <code>msagent</code> CLI: sign in, pick a nonproduction environment, write or start from instructions, then deploy a draft, publish when ready, and test it. Uploading, publishing, and deleting each ask first, and live requests can use Copilot Credits.</p>
          <p>Answers are informational, not operational or financial advice. Check cited sources and timestamps before acting.</p>
        </section>
        <section className="panel" aria-labelledby="help-author">
          <h3 id="help-author">About the creator</h3>
          <p><strong>Russ Rimmerman</strong></p>
          <p>Microsoft Cloud Solution Architect focused on Artificial Intelligence, and Power Platform technologies.</p>
          <nav className="help-links" aria-label="Creator links">
            <a href="https://www.linkedin.com/in/russrimm" target="_blank" rel="noopener noreferrer">LinkedIn</a>
            <a href="https://github.com/russrimm" target="_blank" rel="noopener noreferrer">GitHub profile</a>
          </nav>
        </section>
        <section className="panel" aria-labelledby="help-resources">
          <h3 id="help-resources">Project &amp; support</h3>
          <nav className="help-links" aria-label="Project resources">
            <a href={REPO_URL} target="_blank" rel="noopener noreferrer">GitHub repository</a>
            <a href={`${REPO_URL}#readme`} target="_blank" rel="noopener noreferrer">Setup &amp; documentation</a>
            <a href={`${REPO_URL}/issues`} target="_blank" rel="noopener noreferrer">Report an issue</a>
          </nav>
          <p>When reporting a problem, include the agent, platform, error message, and steps to reproduce it. Do not include credentials or sensitive conversation data.</p>
        </section>
      </div>
    </section>
  );
}
