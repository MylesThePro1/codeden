import type { GpuDevice, GpuProbe } from "@codeden/contracts";
import { Cpu, Monitor, RefreshCw, Zap } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/format";
import { useGpu, useRefreshGpu } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { SettingRow, SettingsSection } from "./settings-ui";

const STATE_LABEL: Record<GpuProbe["state"], string> = {
  "no-gpu": "No graphics card detected",
  "gpu-no-driver": "A graphics card was found, but no usable driver answered",
  gpu: "Graphics acceleration available",
};

const STATE_CLASS: Record<GpuProbe["state"], string> = {
  "no-gpu": "text-muted-foreground",
  "gpu-no-driver": "text-status-waiting",
  gpu: "text-status-done",
};

const BACKEND_LABEL: Record<GpuDevice["backends"][number], string> = {
  cuda: "CUDA",
  rocm: "ROCm",
  metal: "Metal",
  vulkan: "Vulkan",
  directml: "DirectML",
};

function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-md border border-border bg-muted/50 px-1.5 py-0.5 text-2xs text-muted-foreground">
      {children}
    </span>
  );
}

/** One adapter: what it is and which acceleration it exposes. */
function DeviceRow({ device }: { device: GpuDevice }) {
  const facts = [
    device.driverVersion ? `driver ${device.driverVersion}` : null,
    device.cudaVersion ? `CUDA ${device.cudaVersion}` : null,
    device.unifiedMemory
      ? "unified memory"
      : device.memoryTotalBytes
        ? formatBytes(device.memoryTotalBytes)
        : null,
  ].filter(Boolean);
  return (
    <SettingRow
      stacked
      label={device.name}
      help={
        <span>
          <span className="capitalize">{device.vendor}</span>
          {facts.length > 0 ? ` · ${facts.join(" · ")}` : ""}
        </span>
      }
    >
      <div className="flex flex-wrap gap-1.5">
        {device.backends.length === 0 ? (
          <Chip>no acceleration API</Chip>
        ) : (
          device.backends.map((backend) => <Chip key={backend}>{BACKEND_LABEL[backend]}</Chip>)
        )}
      </div>
    </SettingRow>
  );
}

/**
 * A compact graphics-card line for the setup page: the named state and the adapters, read
 * from the same bounded probe as Settings → Hardware.
 */
export function GpuSummary() {
  const { data } = useGpu();
  return (
    <div className="flex items-center gap-3 px-4 py-3.5">
      <Zap className="size-4 text-muted-foreground" />
      <div className="flex-1">
        <div className="text-[13.5px] font-medium">Graphics acceleration</div>
        <div className="text-2xs text-muted-foreground">
          {data
            ? `${STATE_LABEL[data.state]}${data.devices.length > 0 ? `: ${data.devices.map((d) => d.name).join(", ")}` : ""}`
            : "Checking this computer's graphics card…"}
        </div>
      </div>
      <span className={cn("text-2xs", data ? STATE_CLASS[data.state] : "text-muted-foreground")}>
        {data?.state === "gpu" ? "Available" : data ? "CPU only" : ""}
      </span>
    </div>
  );
}

/**
 * Settings > Hardware: what this machine's graphics adapters are and which local engine can
 * use them. Detection only (docs/gpu.md has the matrix and the manual install rows); the
 * engines keep a CPU path, and nothing here downloads or installs anything.
 */
export function HardwareSettings() {
  const { data, isLoading, error } = useGpu();
  const refresh = useRefreshGpu();
  return (
    <>
      <SettingsSection
        title="Graphics cards"
        description="Detected locally with bounded probes. Nothing is installed or launched."
        hint="CodeDen runs nvidia-smi, rocm-smi, PowerShell's Win32_VideoController query or macOS system_profiler, each with a short timeout, then reads the Vulkan and DirectML loaders. A driver, CUDA toolkit or runtime is always the user's own install; CodeDen never bundles one. docs/gpu.md lists the engines and what each can accelerate."
      >
        {isLoading ? (
          <div className="px-4 py-3.5 text-2xs text-muted-foreground" role="status">
            Checking this computer's graphics card…
          </div>
        ) : error ? (
          <div className="px-4 py-3.5 text-2xs text-destructive">
            Detection failed: {error.message}
          </div>
        ) : data ? (
          <>
            <SettingRow
              label="State"
              help={data.detail ?? undefined}
              hint="Named states: no graphics card, a card without a usable driver, or a working card."
            >
              <span className={cn("flex items-center gap-1.5 text-xs", STATE_CLASS[data.state])}>
                {data.state === "gpu" ? (
                  <Zap className="size-3.5" />
                ) : data.state === "gpu-no-driver" ? (
                  <Monitor className="size-3.5" />
                ) : (
                  <Cpu className="size-3.5" />
                )}
                {STATE_LABEL[data.state]}
              </span>
            </SettingRow>
            {data.devices.map((device) => (
              <DeviceRow key={device.name} device={device} />
            ))}
            {data.devices.length === 0 && (
              <SettingRow label="Adapters" help="Nothing reported a graphics adapter.">
                <span className="text-2xs text-muted-foreground">none</span>
              </SettingRow>
            )}
          </>
        ) : null}
        <SettingRow
          label="Check again"
          help="Re-runs the probes instead of using the one-minute cache. Install your graphics driver first if the state says none answered."
        >
          <Button
            size="sm"
            variant="outline"
            disabled={refresh.isPending}
            onClick={() => refresh.mutate()}
          >
            <RefreshCw className={refresh.isPending ? "animate-spin" : undefined} /> Refresh
          </Button>
        </SettingRow>
      </SettingsSection>

      <SettingsSection
        title="Local engines"
        description="Where CodeDen's own compute can use a graphics card today."
      >
        <SettingRow
          label="Local Whisper (dictation)"
          help="Runs on the graphics card when its Vulkan (Windows, Linux) or Metal (macOS) build works, after a one-off check; otherwise on the processor."
        >
          <Chip>GPU when available</Chip>
        </SettingRow>
        <SettingRow
          label="Local Kokoro (read aloud)"
          help="The runtime shipped today is ONNX Runtime's CPU build. Settings → Voice can ask for the CUDA (Windows, Linux) or CoreML (macOS) provider; it falls back to the CPU when the loaded runtime has no such provider."
        >
          <Chip>CPU; GPU optional</Chip>
        </SettingRow>
        <SettingRow
          label="Local model servers"
          help="Ollama, LM Studio, vLLM, SGLang and llama.cpp are separate programs CodeDen only connects to: GPU offload is their own setting (OLLAMA_NUM_GPU, their GPU sliders, --gpu-memory-utilization, -ngl)."
        >
          <Chip>external</Chip>
        </SettingRow>
        <SettingRow
          label="Memory embeddings"
          help="CodeDen's memory has no vector search or embedding model; memory entries are text recall. If one is added, ONNX Runtime's execution providers are the acceleration path."
        >
          <Chip>none today</Chip>
        </SettingRow>
      </SettingsSection>
    </>
  );
}
