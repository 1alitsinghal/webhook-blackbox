# Webhook Blackbox

**Two effects with a naive retry. One with an atomic receipt.** In a local PostgreSQL test both senders saw the same sequence, a timeout and HTTP 200. Only the receiver database revealed the difference. [Recorded replay](https://lalitlabs.com/webhook-blackbox/) · [Trace](evidence/v0.1.0/trace.json) · [Raw stress data](evidence/v0.1.0/stress.json) · [Contract](DESIGN.md)

## Quick start

From the repository root with Docker Compose v2 on Linux or Docker Desktop in Linux container mode on Windows PowerShell, run

```sh
docker compose run --build --rm app
```

The first build needs network access for images and npm. Runtime uses a private network, no host ports and synthetic order.paid data. One process runs the sender and forks a loopback receiver. Run one harness at a time. Copy a printed delivery UUID into the inspect command.

```sh
docker compose run --rm app node run.ts inspect DELIVERY_UUID
docker compose run --rm app npm test
docker compose run --rm app npm run stress
```

The expected acknowledgement-loss trace reads

| Sender observation | Naive effects | Safe effects |
|---|---:|---:|
| Attempt 1, no reply | 1 | 1 |
| Attempt 2, HTTP 200 | 2 | 1 |

The request-loss simulation starts at zero and ends at one in both modes. Each scenario gets a fresh key, held constant across its retries. A 200 on attempt two says the receiver answered that attempt. It says nothing about whether attempt one also committed.

```mermaid
flowchart TD
 A[Accept order.paid] --> B[(Sender DB, event and outbox)]
 B --> C[Claim and commit lease]
 C --> D[Local HTTP POST]
 D --> E[(Receiver DB, receipt and effect)]
 E -->|reply withheld| F[Unknown]
 F -->|same delivery ID| C
 E -->|HTTP 200| G[Finish if generation still owns lease]
```

## Reproduce

Measured on Linux x64, Node 24.24.0, pg 8.16.3 and PostgreSQL 17.5. The local run used native binaries from @embedded-postgres/linux-x64 17.5.0-beta.15. GitHub Actions uses a PostgreSQL service. For native execution use a disposable cluster on 127.0.0.1 port 55432 with postgres user and demo password local-demo. No other cluster should be listening there. The bootstrap creates box_sender and box_receiver.

```sh
npm ci
npm run lint
npm run check
node db.ts
npm run demo
npm test
npm run stress
```

[Measured code](https://github.com/1alitsinghal/webhook-blackbox/commit/0cc5650cbf8b7b9ba1e4fa5be0a7badf866f313d) · [CI](https://github.com/1alitsinghal/webhook-blackbox/actions/runs/52179927475) · [Run details and commands](evidence/v0.1.0/README.md)

| Local seed 42 | Events | Deliveries | Attempts | Done | Dead | Pending / unknown | Distinct keys with effects | Extra effects | Stale writes rejected |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| [Small](evidence/v0.1.0/small.json) | 23 | 24 | 42 | 20 | 4 | 0 / 0 | 20 | 1 | 2 |
| [Stress](evidence/v0.1.0/stress.json) | 411 | 412 | 672 | 334 | 78 | 0 / 0 | 334 | 1 | 2 |

Each run includes the intentionally unsafe control. Attempts count durable dispatch starts, including simulated losses. The receipt race additionally injects 11 duplicate requests and one conflicting request outside the worker ledger. The stress run took 10.136 seconds including setup and deliberate waits. This is a local fault exercise, not a throughput estimate.

## Failure matrix

[run.ts](run.ts) checks persisted state and exits nonzero on an invariant failure.

| Injection | Check |
|---|---|
| Normal POST | One effect and 200 |
| Suppress first send for 250 ms | No first effect, retry applies one |
| Withhold reply after commit | One first effect, only naive duplicates |
| SIGKILL after reading 200 | Fresh process recovers expired lease, original receipt survives |
| Pause before finish or before POST | Stale generation rejected, late HTTP still reaches receiver |
| 12 accepts and changed amount | Same stored IDs and a conflict |
| 12 claimers | One owner |
| 12 concurrent receiver POSTs | One receipt, changed payload rejected |
| Two destinations | One success and one 422 |
| 429, 503 | Respect seconds header or back off |
| Three 503s | Dead, audited replay with same ID succeeds |
| Permanent 422 | Dead without retry |

## Limits and cleanup

A receiver that sends an email outside its receipt transaction can still send twice. No guarantee of exactly-once delivery to arbitrary endpoints. No public relay, payment, receipt lookup API, production credentials or production incident. The two databases share one cluster. Fault controls trust local callers.

Stop the demo with `docker compose down`. To erase only this project's disposable database use `docker compose -p webhook-blackbox-demo down --volumes` from this directory. No global prune.

On PowerShell, start Docker Desktop and check `docker compose version`. Use Linux containers for SIGKILL. On Linux check Docker access with `docker info`. For native runs check that port 18421 is free and PostgreSQL accepts local connections on 55432. An old image needs the --build option again. [Demo narration and terminal transcript](DEMO.md).

No project license has been granted. npm lockfile declarations include MIT, ISC, Apache-2.0 and MIT OR Apache-2.0. Dependency licenses remain with their authors.
