# Perf baseline

Measured by `node --import tsx apps/server/scripts/perf-bench.ts --sessions 5,15,30,100,300 --baseline`.
Not part of `pnpm test`. Repeat on the same class of machine when comparing; one run is one sample.

- Date: 2026-12-15 (smoke run on dev machine; 100/300 pending on 6-core/32GB target)
- Commit: 010ee92d
- Machine (smoke): 12 cores, 31.8 GB RAM, win32/x64, node v24.16.0
- Provider: Fake (scripted), real server + real runner in separate process
- Modes: `idle` = sessions started then retained idle; `active` = sessions kept turning with scripted messages

## Results (smoke: 1 session, this machine)

| sessions | mode | start ms | session p50/p95 ms | server rss MB | server heap MB | runner tree rss MB | runner cpu % (1 core) | runner children | list p50/p95 ms | snapshot bytes | db+wal MB | journal MB | max loop lag ms |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | idle | 89270.3 | 30216.8/30216.8 | 163.1 | 71.6 | 0* | 0* | 0* | 3/3 | 1161 | 1.2 | 0 | 1126.7 |

\* Runner tree stats were 0 in this smoke run because PowerShell process sampling was not available in the initial script version; fixed to use `pwsh`/PowerShell 7 discovery. Re-run the command above to capture runner RSS/CPU/children.

## How to capture the 100/300 baseline (acceptance run)

Run on the 6-core/32GB target (or equivalent) and commit the regenerated file:

```sh
node --import tsx apps/server/scripts/perf-bench.ts --sessions 100,300 --baseline
```

The script prints one row per count/mode with server RSS/heap, runner process-tree RSS/CPU (from the runner lock-file pid, including provider child processes), child-process count, session-start latency median/p95, `GET /sessions` p50/p95, snapshot payload bytes, DB+WAL size, runner journal size, and max event-loop lag. It writes this file with the dated table and a 300-session bottleneck read.

For a quicker comparison run: `--sessions 5,15,30`. For JSON: `--json`. For active-only/idle-only: `--modes idle` or `--modes active`.

## Notes

- Server memory/CPU are measured in the bench process (the process hosting the server). Runner memory/CPU are measured from the runner process tree (lock-file pid) and include provider child processes; the Fake provider runs in-process so provider children are expected to be 0.
- `snapshot bytes` is the JSON payload size of `GET /sessions` after sessions exist.
- `db+wal MB` is `codeden.db + codeden.db-wal + codeden.db-shm` in the bench home.
- `journal MB` is `runner/journal.jsonl`.
- Event-loop lag is sampled every 10ms during the measurement window; max lag is the worst observed pause.

## 300-session read (pending target run)

Run `--sessions 100,300 --baseline` on the 6-core/32GB target. The generated section will name the top bottleneck at 300 with numbers and state implications:

- **#3 (Automatic turn-limit defaults):** size the default from measured server+runner RSS at the target count, not server-only 30-session numbers. Automatic defaults should reserve headroom above the measured combined (server+runner tree) RSS and scale down on smaller machines; real providers add child-process memory per session beyond the Fake in-process baseline.
- **Idle-suspend slice:** idle-retained sessions still hold server heap and runner tree RSS. Suspending idle sessions should target releasing runner/provider process memory and reducing retained session state; snapshot/DB sizes show list/query cost also grows with retained session count.
- **Bottleneck to name with numbers (from run):** compare runner/provider process memory (tree RSS, child count), server heap/rss, session-list snapshot bytes/latency, runner journal size, and DB+WAL size at 300. The script picks the largest by measured magnitude and reports it.
