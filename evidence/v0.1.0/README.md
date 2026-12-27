# Local evidence

A clean isolated worktree was checked byte for byte against the implementation files in 0cc5650cbf8b7b9ba1e4fa5be0a7badf866f313d. After npm ci, npm run lint and npm run check, I ran these commands on a fresh disposable PostgreSQL 17.5 cluster. Use a fresh checkout because RECORD=yes replaces generated evidence files.

```sh
export MEASURED_SHA=0cc5650cbf8b7b9ba1e4fa5be0a7badf866f313d RECORD=yes SEED=42
node db.ts
script -qefc "node run.ts demo" --log-timing ../timing ../record
node --test unit.ts
node run.ts small
node run.ts stress
```

PowerShell users can set $env:SEED="42" and run node run.ts demo directly. script is the Linux terminal recorder. The cast converts its timing and output to asciinema v2 without shell metadata.

The three JSON run files contain the platform, UTC start, elapsed milliseconds, seed, worker count, generated schedule and database observations. See the corresponding Markdown summaries. trace.json projects the demo snapshots immediately after each dispatch. Demo uses one sequential sender. The suites add a fixed race, real process kill and restart, two stale owner barriers, independent destinations, rate limit and exhaustion followed by replay. Then four or eight asynchronous workers drain 12 or 400 generated cases. The deterministic generator selects ok, lost, ack, down or reject on acquisition one. IDs, timestamps, scheduling and worker assignments vary. The fixed cases run before the random schedule. The terminal capture only covers the demo.
