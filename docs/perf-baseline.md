# Perf baseline

Measured by `node --import tsx apps/server/scripts/perf-bench.ts --sessions 1 --baseline`.
Not part of `pnpm test`. Repeat on the same class of machine when comparing; one run is one sample. The data set is the same shape each run (same temp-home structure, same scripted Fake prompts).

- Date: 2026-12-16
- Commit: 2330b049
- Machine: 12 logical cores, 31.8 GB RAM, win32/x64, node v24.16.0
- Load: 6 physical/12 logical cores visible, 31.8GB RAM, shared dev machine under heavy concurrent load during smoke run (numbers load-inflated; not canonical 6-core/32GB target baseline)
- Provider: Fake (scripted), real server + real runner in separate process
- Modes: `idle` = sessions started then retained idle; `active` = sessions kept turning with scripted messages (send/wait-idle/repeat loops)

## Results

| sessions req | mode | achieved | start ms | first list ms | session p50/p95 ms | starts/min | server rss MB | server heap MB | server external MB | runner tree rss MB | runner cpu % (1 core) | runner children | list p50/p95 ms | detail p50/p95 ms | snapshot bytes | db+wal MB | journal MB | max loop lag ms | turns ok | turns fail | turns/min | idle cpu/sess % | active cpu/sess % | invalid |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | idle | 1 | 81693.9 | 269.4 | 25508.2/25508.2 | 2.4 | 222.2 | 73.7 | 6.4 | 189.7 | 0.4 | 0 | 2.9/2.9 | 67.9/67.9 | 1177 | 1.3 | 0 | 94.2 | 0 | 0 |  | 0 |  | no |

## Notes

- Server memory/CPU are measured in the bench process (the process hosting the server). Runner memory/CPU are measured from the runner process tree (lock-file pid) and include provider child processes; the Fake provider runs in-process so provider children are expected to be 0.
- `snapshot bytes` is the JSON payload size of `GET /sessions` after sessions exist.
- `db+wal MB` is `codeden.db + codeden.db-wal + codeden.db-shm` in the bench home.
- `journal MB` is `runner/journal.jsonl`.
- Event-loop lag is sampled every 10ms during the measurement window only (not harness start/session creation); max lag is the worst observed pause in that window.
- Runner CPU is averaged over multiple samples (>=2s window) to reduce one-shot noise. Server CPU% is over the 20 list + 20 detail probe window.
- Throughput: `turns ok/fail` counts completed/failed scripted turns in active mode; `turns/min` is over the active measurement window. Loop failures are reported and invalidate the row.
- If a row is invalid (achieved < requested, or active mode had no completed turns / loop failures), treat its numbers as partial and re-run.

## 1-session read (2026-12-16)

Top bottleneck candidates at 1 idle sessions (reported per dimension; not compared across unlike units):
- memory (RSS): runner tree 189.7 MB vs server 222.2 MB (heap 73.7 MB, external 6.4 MB)
- CPU: runner 0.4% of one core (4 samples/71903.2ms window), server 0% of one core during list/detail probes
- latency/snapshot: list p50/p95 2.9/2.9 ms, detail p50/p95 67.9/67.9 ms, snapshot 1177 bytes (0 MB)
- storage: db+wal 1.3 MB, runner journal 0 MB
- event loop: max lag 94.2 ms (measurement window only)
- Achieved: 1/1 sessions. Starts/min: 2.4. Server CPU/session: 0%.
- Implication for #3 (Automatic turn-limit defaults): size the default from measured server+runner RSS/CPU at the target count, not server-only 30-session numbers. On this run, 1 idle sessions used ~411.9 MB combined (server+runner tree, Fake provider in-process) with server CPU 0% and runner CPU 0.4%. Real providers add child-process memory/CPU per session, so Automatic defaults should reserve headroom above this baseline and scale down on smaller machines.
- Implication for idle-suspend: idle-retained sessions still hold server heap (73.7 MB at 1) and runner tree RSS (189.7 MB). Suspending idle sessions should target releasing runner/provider process memory and reducing retained session state; snapshot/DB sizes (0 MB / 1.3 MB) show list/query cost also grows with retained session count.


## 100/300 target run (NOT completed on this machine)

Attempted on 2026-12-16 on this shared dev machine (6 physical/12 logical cores visible, 31.8GB RAM, heavy concurrent load). A 1-session idle smoke completed (above) with committed-code runner-tree metrics. A full `--sessions 100,300` (idle+active, 5/15/30 retained) was **not completed** here: session startup was extremely slow under load (single session start ~25s in this smoke; 300 sessions would exceed a reasonable turn window on this loaded machine). No 100/300 baseline numbers are claimed.

Exact command to run on the 6-core/32GB target (canonical baseline, low-load machine):

```sh
node --import tsx apps/server/scripts/perf-bench.ts --sessions 5,15,30,100,300 --modes idle,active --baseline --load-note "6 physical/12 logical cores, 32GB, idle machine / describe actual load"
```

Run in stages if needed (e.g. `--sessions 5,15,30 --baseline`, then `--sessions 100 --modes idle,active ...`, then `--sessions 300 ...`) and merge rows manually only if unavoidable; prefer one full run. If 300 fails, keep the partial JSON (`--json`) and record the exact achieved/requested counts, loop failures, and error.
