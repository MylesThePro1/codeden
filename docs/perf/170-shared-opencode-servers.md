# #170 shared OpenCode servers: memory and start time

Bench: `packages/providers/scripts/opencode-servers-bench.ts` (real `opencode` v2.6.4,
one real session per count, isolated OpenCode home so the user's data is untouched).
It opens N sessions at once, waits 3 s, reads the RSS of the OpenCode process tree under
the bench process (the bench process itself is not counted), closes every session and
checks that no process is left.

Exact commands (baseline run in a worktree at the base commit `c43b00213`; after on this
branch):

```sh
node --import tsx packages/providers/scripts/opencode-servers-bench.ts --sessions 10 --label before-10
node --import tsx packages/providers/scripts/opencode-servers-bench.ts --sessions 20 --label before-20
node --import tsx packages/providers/scripts/opencode-servers-bench.ts --sessions 10 --label after-10
node --import tsx packages/providers/scripts/opencode-servers-bench.ts --sessions 20 --label after-20
node --import tsx packages/providers/scripts/opencode-servers-bench.ts --sessions 10,20 --label after-repeat
```

Machine: Windows 11, Intel Core i5-11400H (6 physical, 12 logical), 32 GB, Node v24.16.0,
OpenCode v2.6.4. The box was shared with other running agent sessions.

| Run | Sessions | Start (all open) | Session p50 / p95 | Tree RSS | Processes |
|---|---:|---:|---:|---:|---:|
| before-10 | 10 | 10,608 ms | 5,084 / 10,528 ms | 3,883.0 MB | 20 |
| after-10 | 10 | 7,957 ms | 7,804 / 7,953 ms | 496.7 MB | 2 |
| after-repeat | 10 | 1,894 ms | 1,817 / 1,890 ms | 536.3 MB | 2 |
| before-20 | 20 | 21,307 ms | 18,726 / 21,180 ms | 7,720.9 MB | 40 |
| after-20 | 20 | 3,379 ms | 3,261 / 3,315 ms | 663.8 MB | 2 |
| after-repeat | 20 | 4,962 ms | 4,932 / 4,962 ms | 483.6 MB | 2 |

The process count is the measured tree: baseline is one `opencode.exe` plus one
`conhost.exe` per session; sharing is one pair for all of them. Leftover processes after
closing every session: 0 in every run.

Caveats: one sample per row on a loaded shared box (the repeat after-10/20 rows show the
spread); RSS includes the bench's OpenCode children only, and start time is from the first
open call to the last one resolving.
