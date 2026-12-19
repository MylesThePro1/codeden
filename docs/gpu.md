# GPU use

CodeDen is a harness: the heavy compute belongs to the agents and models it drives. Its own
local compute is small, and this document says honestly where a graphics card can help today,
where it cannot, and what would have to be installed for each.

Detection is built in: `GpuProbe` (`packages/contracts/src/gpu.ts`) is returned by
`GET /api/system/gpu`, shown in **Settings → Hardware**, summarised on the setup page and
printed by `codeden doctor`. It only runs bounded read-only commands (`nvidia-smi`,
`rocm-smi`, PowerShell's `Win32_VideoController`, macOS `system_profiler`) and checks for the
Vulkan and DirectML loaders. **CodeDen never installs a driver, a CUDA library or a runtime**;
the install rows below are for the user to run.

## Reality audit (file:line)

| Surface | What CodeDen actually does | Runs on | GPU backend exists? | What is needed |
|---|---|---|---|---|
| Local Whisper (dictation) | whisper.cpp as a Node-API addon; two builds on Windows/Linux (CPU and Vulkan GPU), one Metal-capable build on macOS. A per-model child-process check measures which one works (`apps/server/src/services/voice/local/gpu-check.ts:141`, `.../placement.ts:67`) | CPU or GPU, chosen by the check | **Yes, already wired**: Vulkan on Windows/Linux, Metal on Apple silicon (`.../local/catalog.ts:94` `GPU_RUNTIME_PINS`) | Nothing. A working graphics driver; CodeDen downloads its own pinned runtime |
| Local Kokoro (read aloud) | sherpa-onnx (ONNX Runtime) in a worker thread; the shipped npm runtime is ONNX Runtime's CPU build (`apps/server/src/services/voice/local-tts/catalog.ts:32`) | CPU by default | **Yes in the library** (sherpa-onnx takes `provider: cpu`, `cuda`, `coreml` or `directml`; verified in its C++/C API sources), but the runtime CodeDen ships has no CUDA/DirectML/CoreML provider | A GPU-enabled sherpa-onnx build of your own. Settings → Voice → Graphics card asks for the provider; a failed load is retried on the CPU, and a runtime without that provider falls back silently (sherpa-onnx logs it) |
| Memory embeddings | Nothing: memory is text recall, with no vector store and no embedding model (`docs/competitive-gaps.md` §13.1) | - | Not applicable today | If an embedding model is added later, ONNX Runtime's execution providers (CUDA, DirectML, CoreML, ROCm, WebGPU; verified in its docs) are the acceleration path |
| Local model servers (Ollama, LM Studio, vLLM, SGLang, llama.cpp) | CodeDen saves the endpoint and probes localhost; it never runs the model (`apps/server/src/services/model-providers/templates.ts:255`, `docs/model-providers.md:68`) | The server program's own choice | **Yes, in those programs** | Their own settings: `OLLAMA_NUM_GPU` / model options, LM Studio's GPU offload, vLLM's `--gpu-memory-utilization` and `--tensor-parallel-size`, llama.cpp's `-ngl` |
| System panel GPU load | `nvidia-smi` only, for usage percentages (`apps/server/src/services/system-usage.ts:144`) | CPU (the sampler) | Only NVIDIA is read | AMD (`rocm-smi`) and Intel adapters are not sampled; the Hardware page lists them but shows no load |
| Android emulator | Hypervisor acceleration (`emulator -accel-check`: WHPX, KVM, Hypervisor.framework) is detected (`apps/server/src/services/toolchains/android.ts:350`) | CPU | The emulator has its own GPU mode | Set it in the emulator; CodeDen does not launch or tune it |
| Web UI | Browser rendering and Web Audio; no WebGPU compute | Browser | Browser's own | Nothing CodeDen owns |
| Agent/model inference | Remote APIs, or the local servers above through the model-provider layer | Provider | The provider's own | CodeDen runs no model itself |

Every other local job is CPU-only work with no GPU library in the tree: SQLite's FTS5 search
(`apps/server/src/db/schema-search.ts`), the regex repo map
(`apps/server/src/services/sessions/repo-map.ts`), diff parsing, and the git, build and check
processes. Image generation is remote too (Codex, Gemini or OpenAI engines), not local compute.

## Named states

`GpuState` is one of:

- `no-gpu`: no graphics adapter was reported at all;
- `gpu-no-driver`: an adapter exists (or a basic display adapter does), but no usable driver or
  API answered;
- `gpu`: at least one adapter with a working driver.

Each device carries `vendor`, `backends` (`cuda`, `rocm`, `metal`, `vulkan`, `directml`),
`driverVersion`, `cudaVersion` (NVIDIA only, from `nvidia-smi`), `memoryTotalBytes` and
`unifiedMemory` (Apple silicon and other shared-memory designs).

The probes, each bounded and never retried in a loop:

| Platform | Commands | Timeout |
|---|---|---|
| Windows | PowerShell `Get-CimInstance Win32_VideoController`, `nvidia-smi` (query + header), Vulkan and DirectML DLL presence | 8 s / 3 s |
| Linux | `nvidia-smi` (query + header), `rocm-smi --showproductname --showmeminfo vram --showdriverversion`, `/dev/dri` or `/proc/driver/nvidia`, Vulkan loader | 3 s |
| macOS | `system_profiler SPDisplaysDataType -json` (Metal support, VRAM, unified memory) | 10 s |

## Matrix: what can use a graphics card today

| Engine | Backend | Default | Enable | Degrades to |
|---|---|---|---|---|
| Whisper dictation | Vulkan (Windows, Linux), Metal (macOS) | Automatic check | Nothing to set | CPU build |
| Kokoro read aloud | CUDA (Windows, Linux), CoreML (macOS) | CPU | Settings → Voice → Graphics card | The runtime's own CPU fallback, and a CPU retry when the load fails |
| Local model servers | The server's own | The server's own | The server's own settings | Its own CPU mode |
| Embeddings | - | - | Not built | - |
| System panel | NVIDIA only | `nvidia-smi` | Nothing | Panel leaves the GPU out |

## Manual install rows (the user runs these; CodeDen never does)

These are external tools, so no command here is run by an agent:

- **Graphics driver**: from your GPU vendor (NVIDIA, AMD, Intel). The probe's
  `gpu-no-driver` state means an adapter was found but no driver answered.
- **CUDA toolkit** (optional, for Kokoro CUDA): NVIDIA's own installer. CodeDen never bundles
  CUDA libraries; a sherpa-onnx build must itself be compiled with CUDA support.
- **ROCm** (optional, AMD on Linux): AMD's installer; `rocm-smi` is part of it.
- **Vulkan loader** (Linux, if missing): the distribution package (`vulkan-icd-loader`,
  `libvulkan1`), plus your GPU vendor's ICD. Windows drivers install it.
- **A GPU-enabled sherpa-onnx / ONNX Runtime build**: your own build from source. sherpa-onnx is
  built with `-DSHERPA_ONNX_ENABLE_GPU=ON` for CUDA (and `SHERPA_ONNX_ENABLE_DIRECTML=1` for
  DirectML on Windows), verified in its `session.cc`; the exact ONNX Runtime package and
  CUDA/cuDNN versions are **unverified** here.

## What this does not do

- No driver, CUDA, ROCm or runtime is downloaded or installed by CodeDen.
- No CUDA libraries are bundled, on any platform.
- No model is loaded in the main process to test a GPU: Whisper's check runs in a child
  process, and Kokoro's load runs in a worker thread, so a crashing driver cannot take the
  server down.
- No GPU memory is allocated just to show a number in the UI.
