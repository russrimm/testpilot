import { useState } from "react";
import { EXPORT_DISCLOSURE } from "./exports";

export function downloadText(text: string, kind: "conversation" | "comparison", extension: "md" | "json") {
  const blob = new Blob([text], { type: extension === "json" ? "application/json;charset=utf-8" : "text/markdown;charset=utf-8" });
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  try {
    link.href = url;
    link.download = `testpilot-${kind}-${new Date().toISOString().replace(/[^a-z0-9]/gi, "-").toLowerCase()}.${extension}`;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    // Let the browser consume the download before releasing the URL.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function CopyAnswer({ text, partial }: { text: string; partial: boolean }) {
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const copy = async () => {
    setNotice(undefined);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard API is unavailable. Use a supported secure browser context.");
      await navigator.clipboard.writeText(text);
      setNotice({ text: partial ? "Answer copied (may be partial)." : "Answer copied.", error: false });
    } catch (e) {
      setNotice({ text: `Copy failed: ${e instanceof Error ? e.message : String(e)}`, error: true });
    }
  };
  return <div className="export-controls">
    <button type="button" disabled={!text} onClick={() => void copy()} title={partial ? "Copy current answer text; output may be partial" : "Copy answer text"}>Copy answer</button>
    {notice && <span role={notice.error ? "alert" : "status"} className={notice.error ? "error" : "muted"}>{notice.text}</span>}
  </div>;
}

export function ExportControls({ kind, disabled, markdown, json }: {
  kind: "conversation" | "comparison"; disabled: boolean; markdown: () => string; json?: () => string;
}) {
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const save = (extension: "md" | "json") => {
    setNotice(undefined);
    try {
      downloadText(extension === "json" ? json!() : markdown(), kind, extension);
      setNotice({ text: "Download requested. Check your browser's downloads; partial/error states are included.", error: false });
    } catch (e) {
      setNotice({ text: `Export failed: ${e instanceof Error ? e.message : String(e)}`, error: true });
    }
  };
  return <div className="export-area">
    <div className="export-controls">
      <button type="button" disabled={disabled} onClick={() => save("md")}>Export {kind} Markdown</button>
      {json && <button type="button" disabled={disabled} onClick={() => save("json")}>Export {kind} JSON</button>}
    </div>
    <p className="muted small">{EXPORT_DISCLOSURE} In-progress or incomplete outputs are labeled, not treated as successful.</p>
    {notice && <p role={notice.error ? "alert" : "status"} className={notice.error ? "error" : "muted small"}>{notice.text}</p>}
  </div>;
}
