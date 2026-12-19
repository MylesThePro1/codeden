---
section: added
---

- **GPU detection, and optional acceleration where a runtime has it.** Settings → Hardware, the
  setup page and `codeden doctor` now report this machine's graphics adapters with named states
  (no GPU, a GPU without a driver, or a working one with its CUDA version, backends and unified
  memory), and local Kokoro can ask for the GPU execution provider, falling back to the CPU when
  the runtime has none. CodeDen never installs a driver or bundles CUDA; `docs/gpu.md` has the
  audit, the matrix and the manual install rows.
