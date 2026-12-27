import { fork } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { sender, receiver, migrate } from "./db.ts";
import { accept, claim, send, finish } from "./sender.ts";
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
	return { attempts, effects };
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
await migrate();
const service = fork("receiver.ts");
try {
	await once(service, "message", { signal: AbortSignal.timeout(5000) });
	if (mode === "inspect") console.log(await inspect(process.argv[3]));
	else await demo();
} finally {
	service.kill();
	await Promise.all([sender.end(), receiver.end()]);
}
