import { Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { placesOf, type ViewPipeline, type ViewPlace } from "../stages";

const STORAGE = "codeden.factoryView.sound";
const notes = {
  handoff: [392, 523.25],
  merged: [523.25, 659.25, 783.99],
  attention: [493.88, 392],
};
type Cue = keyof typeof notes;

/** Short soft mallet sounds. A quick attack and an exponential tail keep each note click-free. */
function play(ctx: AudioContext, cue: Cue) {
  const short = cue === "handoff";
  for (const [i, hz] of notes[cue].entries()) {
    const time = ctx.currentTime + 0.01 + i * (short ? 0.055 : 0.095);
    const osc = ctx.createOscillator(),
      gain = ctx.createGain();
    osc.frequency.value = hz;
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(short ? 0.021 : 0.032, time + 0.009);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + (short ? 0.135 : 0.29));
    osc.connect(gain).connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.31);
  }
}

function cueFor(before: Map<string, ViewPlace>, after: Map<string, ViewPlace>): Cue | undefined {
  let cue: Cue | undefined;
  for (const [id, place] of after) {
    const prev = before.get(id);
    if (prev === place) continue;
    if (place === "needs_you") return "attention";
    if (!prev) continue;
    if (place === "merged") cue = "merged";
    else cue ??= "handoff";
  }
  return cue;
}

/** Sound is local to the visible floor. Never replay the initial snapshot or background events. */
export function FloorSound({ pipeline, stopped }: { pipeline: ViewPipeline; stopped: boolean }) {
  const [enabled, setEnabled] = useState(() => localStorage.getItem(STORAGE) === "on");
  const context = useRef<AudioContext | null>(null);
  const previous = useRef<Map<string, ViewPlace> | null>(null);
  const last = useRef(-Infinity);

  // When the preference is remembered, wait for a gesture before creating audio resources.
  useEffect(() => {
    if (!enabled) return;
    function unlock() {
      try {
        context.current ??= new AudioContext();
        const ctx = context.current;
        if (ctx.state !== "running") void ctx.resume().catch(() => {});
      } catch {
        /* Audio can be unavailable in a locked-down browser. */
      }
    }
    if (navigator.userActivation?.hasBeenActive) unlock();
    window.addEventListener("pointerup", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerup", unlock);
      window.removeEventListener("keydown", unlock);
      void context.current?.close().catch(() => {});
      context.current = null;
    };
  }, [enabled]);

  useEffect(() => {
    const before = previous.current;
    const after = placesOf(pipeline);
    previous.current = after;
    const ctx = context.current;
    if (!enabled || !before || document.hidden || stopped || ctx?.state !== "running") return;
    const cue = cueFor(before, after);
    const now = performance.now();
    if (cue && now - last.current > 1200) {
      last.current = now;
      play(ctx, cue);
    }
  }, [enabled, pipeline, stopped]);

  function toggle() {
    if (!enabled) {
      try {
        const ctx = new AudioContext();
        context.current = ctx;
        void ctx.resume().catch(() => {});
        play(ctx, "handoff");
      } catch {
        return;
      }
    }
    localStorage.setItem(STORAGE, enabled ? "off" : "on");
    setEnabled(!enabled);
  }
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label="Factory sounds"
      aria-pressed={enabled}
      title={
        enabled
          ? "Mute factory sounds"
          : "Enable factory sounds for handoffs, merges and work needing attention"
      }
      onClick={toggle}
    >
      {enabled ? <Volume2 className="text-primary" /> : <VolumeX />}
    </Button>
  );
}
