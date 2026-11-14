import { useEffect, useRef, useState } from "react";
import { rankedSources, snapshot } from "../../media/data-sources/assets/latency.mjs";

export function SourceLatency() {
  const [playing, setPlaying] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [error, setError] = useState("");
  const playButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => {
      setReducedMotion(preference.matches);
      if (preference.matches) setPlaying(false);
    };
    preference.addEventListener("change", change);
    return () => preference.removeEventListener("change", change);
  }, []);

  const stop = () => {
    setPlaying(false);
    playButton.current?.focus();
  };
  const maximum = Math.max(...rankedSources.map((source) => source.ms ?? 0));

  return (
    <figure className="source-latency" aria-label="Captured data-source latency snapshot">
      <figcaption id="source-latency-caption">
        <strong>Probe latency snapshot</strong>
        <span>Captured <time dateTime={snapshot.capturedAt}>Nov 14, 2026, 04:47:27 UTC</time></span>
        <span>Illustrative motion, not latency history. Longer means slower; amber marks the highest latency.</span>
      </figcaption>
      <ol className={`source-latency-values${playing ? " source-latency-sr" : ""}`}>
        {rankedSources.map((source, i) => (
          <li key={source.id} className={i === 0 ? "slowest" : ""}>
            <span>{source.label}</span>
            <span className={source.ms === null ? undefined : "source-latency-track"} aria-hidden="true">
              {source.ms !== null && <span style={{ width: `${maximum > 0 ? source.ms / maximum * 100 : 0}%` }} />}
            </span>
            <strong>{source.ms === null ? "Not measured" : `${source.ms} ms`}</strong>
          </li>
        ))}
      </ol>
      {playing && (
        <div className="source-latency-scroll" role="region" aria-label="Latency video; scroll horizontally on small screens" tabIndex={0}>
          <video
            className="source-latency-video"
            src="/media/data-sources-latency.mp4"
            muted
            playsInline
            autoPlay
            controls
            preload="auto"
            aria-label="Ten-second animation of the captured probe latency values"
            aria-describedby="source-latency-caption"
            onEnded={stop}
            onError={() => {
              setError("The latency video could not load. The captured values are shown instead.");
              stop();
            }}
          />
        </div>
      )}
      <div className="source-latency-actions">
        <button
          ref={playButton}
          type="button"
          disabled={reducedMotion}
          onClick={() => {
            setError("");
            setPlaying((value) => !value);
          }}
        >{playing ? "Show static snapshot" : "Play 10-second animation"}</button>
        <span>{reducedMotion ? "Reduced motion: static snapshot shown." : playing ? "Scroll the video horizontally on small screens." : "Silent. Plays only when requested, never loops."}</span>
      </div>
      {error && <p role="alert" className="bad-text">{error}</p>}
    </figure>
  );
}
