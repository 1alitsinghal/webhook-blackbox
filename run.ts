import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { migrate, receiver, sender } from "./db.ts";
import { accept, claim, finish, send } from "./sender.ts";

const mode = process.argv[2] || "demo";
const scope = randomUUID();
async function inspect(id: string) {
	const attempts = (
		await sender.query(
			"select gen,worker,started,finished,outcome,status,reason,stale from attempts where id=$1 order by gen",
			[id],
		)
	).rows;
	const effects = (
		await receiver.query(
			"select at,receipt from effects where id=$1 order by at",
			[id],
		)
	).rows;
	const delivery = (
		await sender.query(
			"select id,event,target,state,gen,due from deliveries where id=$1",
			[id],
		)
	).rows[0];
	const audit = (
		await sender.query("select gen,actor,at from replays where id=$1", [id])
	).rows;
	return { delivery, attempts, effects, audit };
}
async function take(worker: string) {
	for (let i = 0; i < 700; i++) {
		const j = await claim(scope, worker);
		if (j) return j;
		await sleep(10);
	}
	throw Error("No due work");
}
async function demo() {
	const traces = [];
	for (const fault of ["ack", "lost"])
		for (const target of ["naive", "safe"]) {
			const [{ id }] = await accept(scope, fault + target, [target]);
			const steps = [];
			console.log(fault, target, id);
			for (let i = 0; i < 2; i++) {
				const j = await take("demo");
				assert.equal(j.id, id);
				assert(await finish(j, await send(j, i ? "" : fault)));
				const snapshot = await inspect(id);
				const a = snapshot.attempts[i];
				assert.equal(a.outcome, i ? "done" : "unknown");
				assert.equal(
					snapshot.effects.length,
					i
						? 1 + Number(target === "naive" && fault === "ack")
						: Number(fault === "ack"),
				);
				console.log(
					"Sender",
					a.gen,
					a.status || a.reason,
					" | Receiver effects",
					snapshot.effects.length,
				);
				steps.push({
					gen: a.gen,
					status: a.status,
					outcome: a.outcome,
					effects: snapshot.effects.length,
				});
			}
			traces.push({ fault, target, id, steps });
		}
	return traces;
}

import { mkdirSync, writeFileSync } from "node:fs";
import { arch, platform, release } from "node:os";
import { post, replay } from "./sender.ts";

const seed = Number(process.env.SEED ?? 42);
const workers = mode === "stress" ? 8 : 4;
const count = mode === "stress" ? 400 : 12;
const schedule: string[] = [];
const start = Date.now();
const many = <T>(n: number, fn: (i: number) => Promise<T>) =>
	Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
async function state(id: string) {
	return (await sender.query("select state from deliveries where id=$1", [id]))
		.rows[0].state;
}
async function suite() {
	const results = await many(12, () => accept(scope, "race"));
	for (const result of results) assert.deepEqual(result, results[0]);
	await assert.rejects(accept(scope, "race", ["safe"], 999), /409/);
	const claims = (await many(12, (i) => claim(scope, `w${i}`))).filter(
		(j) => j !== undefined,
	);
	assert.equal(claims.length, 1);
	const [job] = claims;
	const receipts = await many(12, async () => {
		const r = await post(job);
		assert.equal(r.status, 200);
		return r.text();
	});
	assert.equal(new Set(receipts).size, 1);
	assert.equal(
		(await post({ ...job, body: { ...job.body, amount: 99 } })).status,
		409,
	);
	assert(await finish(job, { status: 200, after: 0 }));

	await accept(scope, "kill");
	const child = fork("worker.ts", [scope, "victim"]);
	const exited = once(child, "exit");
	try {
		const [message] = await once(child, "message", {
			signal: AbortSignal.timeout(5000),
		});
		assert.equal(message, "response-read");
	} finally {
		child.kill("SIGKILL");
	}
	assert.equal((await exited)[1], "SIGKILL");
	while (
		!(
			await sender.query(
				"select 1 from deliveries where id=(select d.id from deliveries d join events e on e.id=d.event where scope=$1 and token='kill') and due<=now()",
				[scope],
			)
		).rowCount
	)
		await sleep(15);
	assert.equal(
		(await once(fork("worker.ts", [scope, "restart"]), "exit"))[0],
		0,
	);

	await accept(scope, "stale");
	const old = await claim(scope, "old", 80);
	assert(old);
	const reply = await send(old);
	assert.equal(reply.status, 200);
	const fresh = await take("replacement");
	assert.equal(fresh.gen, 2);
	assert.equal(fresh.id, old.id);
	assert.equal(await finish(old, reply), false);
	assert.equal(await state(old.id), "leased");
	assert(await finish(fresh, await send(fresh)));

	// A fencing token cannot revoke a request already prepared by a paused worker.
	await accept(scope, "late-arrival");
	const paused = await claim(scope, "paused", 80);
	assert(paused);
	const next = await take("new-owner");
	assert(await finish(next, await send(next)));
	const late = await send(paused);
	assert.equal(late.status, 200);
	assert.equal(await finish(paused, late), false);
	assert.equal(await state(paused.id), "done");

	await accept(scope, "fanout", ["safe", "secondary"]);
	for (let i = 0; i < 2; i++) {
		const j = await take("fanout");
		assert(
			await finish(j, await send(j, j.target === "secondary" ? "reject" : "")),
		);
		assert.equal(await state(j.id), j.target === "secondary" ? "dead" : "done");
	}
	for (const fault of ["busy", "down"]) {
		const [{ id }] = await accept(scope, fault);
		for (let i = 0; i < (fault === "busy" ? 1 : 3); i++) {
			const j = await take("limit");
			assert.equal(j.id, id);
			const result = await send(j, fault);
			assert.equal(result.status, fault === "busy" ? 429 : 503);
			assert(await finish(j, result));
		}
		if (fault === "down") {
			assert.equal(await state(id), "dead");
			assert.equal(await replay(id), 1);
			assert.equal(await replay(id), 0);
		}
		const j = await take("recovery");
		assert.equal(j.id, id);
		assert(await finish(j, await send(j)));
	}
	let s = seed;
	const faults = new Map<string, string>();
	for (let i = 0; i < count; i++) {
		s = (Math.imul(1664525, s) + 1013904223) >>> 0;
		const fault = ["ok", "lost", "ack", "down", "reject"][s % 5];
		schedule.push(fault);
		const [{ id }] = await accept(scope, `seed-${i}`);
		faults.set(id, fault);
	}
	let remaining = count;
	const deadline = Date.now() + 120000;
	await many(workers, async (i) => {
		while (remaining) {
			assert(Date.now() < deadline, "drain stalled");
			const j = await claim(scope, `pool-${i}`);
			if (!j) {
				await sleep(15);
				continue;
			}
			const fault = faults.get(j.id);
			assert(fault);
			const result = await send(j, j.gen === 1 ? fault : "");
			assert(await finish(j, result, seed + i));
			if (j.gen === 1 && ["down", "lost", "ack"].includes(fault)) {
				assert.equal(result.status, fault === "down" ? 503 : 0);
				continue;
			}
			assert.equal(result.status, fault === "reject" ? 422 : 200);
			remaining--;
		}
	});
}
async function reconcile(full: boolean) {
	const rows = (
		await sender.query(
			`select d.id,d.event,d.target,d.gen,d.state,e.token,
(select count(*)::int from replays r where r.id=d.id) replays
from deliveries d join events e on e.id=d.event where e.scope=$1 order by e.token,target`,
			[scope],
		)
	).rows;
	const accepted = (
		await sender.query("select id from events where scope=$1", [scope])
	).rows.length;
	assert.equal(accepted, 4 + (full ? 7 + count : 0));
	assert.equal(rows.length, accepted + Number(full));
	assert.equal(new Set(rows.map((r) => r.event)).size, accepted);
	const totals = {
		accepted,
		deliveries: rows.length,
		done: 0,
		pending: 0,
		unknown: 0,
		dead: 0,
		uniqueEffects: 0,
		duplicates: 0,
		attempts: 0,
		stale: 0,
		receipts: 0,
		replays: 0,
		ambiguousAttempts: 0,
	};
	for (const row of rows) {
		const { attempts, effects, audit } = await inspect(row.id);
		const receipts = (
			await receiver.query("select receipt from receipts where id=$1", [row.id])
		).rows;
		Object.assign(row, { attempts, effects, receipts, audit });
		const fault = row.token.startsWith("seed-")
			? schedule[Number(row.token.slice(5))]
			: "";
		const dead = row.target === "secondary" || fault === "reject";
		assert.equal(row.state, dead ? "dead" : "done");
		assert.equal(effects.length, dead ? 0 : row.token === "acknaive" ? 2 : 1);
		assert.equal(receipts.length, dead || row.target === "naive" ? 0 : 1);
		if (receipts.length) assert.equal(receipts[0].receipt, effects[0].receipt);
		assert.equal(row.gen, attempts.length);
		assert.equal(row.replays, Number(row.token === "down"));
		assert(
			attempts.every(
				(a, i) => a.gen === i + 1 && a.finished && a.outcome !== "open",
			),
		);
		assert.equal(attempts.at(-1)?.status, dead ? 422 : 200);
		totals[row.state as "done" | "dead" | "pending" | "unknown"]++;
		totals.uniqueEffects += Number(effects.length > 0);
		totals.duplicates += Math.max(0, effects.length - 1);
		totals.attempts += attempts.length;
		totals.stale += attempts.filter((a) => a.stale).length;
		totals.ambiguousAttempts += attempts.filter(
			(a) => a.outcome === "unknown",
		).length;
		totals.receipts += receipts.length;
		totals.replays += row.replays;
	}
	assert.equal(totals.done + totals.dead, rows.length);
	assert.equal(totals.duplicates, 1);
	assert.equal(totals.stale, 2 * Number(full));
	console.log(totals);
	return { totals, rows };
}
await migrate();
const service = fork("receiver.ts");
try {
	await once(service, "message", { signal: AbortSignal.timeout(5000) });
	if (mode === "inspect") console.log(await inspect(process.argv[3]));
	else {
		assert(["small", "stress", "demo"].includes(mode));
		const traces = await demo();
		if (mode !== "demo") await suite();
		const { totals, rows } = await reconcile(mode !== "demo");
		const meta = {
			mode,
			seed,
			started: new Date(start),
			durationMs: Date.now() - start,
			commit: process.env.MEASURED_SHA ?? "local",
			platform: [platform(), release(), arch()],
			node: process.version,
			pg: (await sender.query("show server_version")).rows[0].server_version,
			poolWorkers: schedule.length ? workers : 1,
			contenders: schedule.length ? 12 : 0,
			extraReceiverProbes: schedule.length ? 12 : 0,
			command: `node run.ts ${mode}`,
			schedule,
			totals,
		};
		if (process.env.RECORD === "yes") {
			const dir = "evidence/v0.1.0/";
			mkdirSync(dir, { recursive: true });
			writeFileSync(
				`${dir + mode}.json`,
				`${JSON.stringify({ ...meta, rows })}\n`,
			);
			writeFileSync(
				`${dir + mode}.md`,
				`# Local ${mode} run\n\n${meta.commit} in ${meta.durationMs} ms\n\n${Object.entries(
					totals,
				)
					.map(([k, v]) => `- ${k} = ${v}`)
					.join("\n")}\n`,
			);
			if (mode === "demo")
				writeFileSync(
					`${dir}trace.json`,
					`${JSON.stringify(traces, null, 2)}\n`,
				);
		}
	}
} finally {
	service.kill();
	await Promise.all([sender.end(), receiver.end()]);
}
