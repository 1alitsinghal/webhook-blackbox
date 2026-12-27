import { sender, tx } from "./db.ts";
export function accept(
	scope: string,
	token: string,
	targets = ["safe"],
	amount = 160,
) {
	const body = { type: "order.paid", amount };
	return tx(sender, async (c) => {
		const {
			rows: [row],
		} = await c.query(
			`insert into events(scope,token,body,targets) values($1,$2,$3,$4)
on conflict(scope,token) do update set token=excluded.token
where events.body=excluded.body and events.targets=excluded.targets returning id`,
			[scope, token, body, targets],
		);
		if (!row) throw Error("409 conflict");
		return (
			await c.query<{ event: string; id: string; target: string }>(
				`insert into deliveries(event,target)
select $1,unnest($2::text[]) on conflict(event,target) do update set target=excluded.target returning event,id,target`,
				[row.id, targets],
			)
		).rows;
	});
}
export type Job = {
	id: string;
	event: string;
	target: string;
	gen: number;
	tries: number;
	body: { type: string; amount: number };
};
export function claim(scope: string, worker: string, lease = 5000) {
	return tx(sender, async (c) => {
		const {
			rows: [j],
		} = await c.query<Job>(
			`select d.id,d.event,d.target,d.gen,d.tries,e.body from deliveries d join events e on e.id=d.event
where scope=$1 and state in ('pending','leased','unknown') and due<=clock_timestamp()
order by due,d.id limit 1 for update of d skip locked`,
			[scope],
		);
		if (!j) return;
		await c.query(
			"update attempts set outcome='unknown',reason='lease expired',finished=now() where id=$1 and outcome='open'",
			[j.id],
		);
		if (j.tries >= 3) {
			await c.query("update deliveries set state='dead' where id=$1", [j.id]);
			return;
		}
		j.gen++;
		j.tries++;
		await c.query(
			"update deliveries set state='leased',gen=$2,tries=$3,due=clock_timestamp()+$4*interval '1 millisecond' where id=$1",
			[j.id, j.gen, j.tries, lease],
		);
		await c.query("insert into attempts(id,gen,worker) values($1,$2,$3)", [
			j.id,
			j.gen,
			worker,
		]);
		return j;
	});
}
export function post(j: Job, fault = "") {
	return fetch("http://127.0.0.1:18421/deliver", {
		method: "POST",
		redirect: "error",
		headers: { "x-fault": fault },
		body: JSON.stringify({
			...j.body,
			event: j.event,
			id: j.id,
			target: j.target,
		}),
		signal: AbortSignal.timeout(fault === "ack" ? 250 : 2000),
	});
}
export async function send(j: Job, fault = "") {
	try {
		if (fault === "lost") {
			await new Promise((r) => setTimeout(r, 250));
			throw Error("timeout");
		}
		const r = await post(j, fault);
		await r.text();
		return {
			status: r.status,
			after: Number(r.headers.get("retry-after")) || 0,
		};
	} catch {
		return { status: 0, after: 0 };
	}
}
export function delay(tries: number, seed: number, after: number) {
	return Math.min(
		2000,
		Math.max(
			after * 1000,
			30 * 2 ** (tries - 1) +
				((Math.imul(seed + tries, 2654435761) >>> 0) % 30),
		),
	);
}
export function finish(
	j: Job,
	{ status, after }: Awaited<ReturnType<typeof send>>,
	seed = 42,
) {
	const outcome = !status
		? "unknown"
		: status >= 200 && status < 300
			? "done"
			: status === 429 || status >= 500
				? "retry"
				: "rejected";
	const state =
		outcome === "done"
			? "done"
			: outcome === "rejected" || j.tries >= 3
				? "dead"
				: outcome === "unknown"
					? "unknown"
					: "pending";
	return tx(sender, async (c) => {
		const result = await c.query(
			`update deliveries set state=$3,due=clock_timestamp()+$4*interval '1 millisecond'
where id=$1 and gen=$2 and state='leased' and due>clock_timestamp()`,
			[j.id, j.gen, state, delay(j.tries, seed, after)],
		);
		await c.query(
			"update attempts set finished=clock_timestamp(),status=$3,outcome=$4,stale=$5,reason=$6 where id=$1 and gen=$2",
			[
				j.id,
				j.gen,
				status || null,
				outcome,
				!result.rowCount,
				status === 200 ? null : status ? "HTTP " + status : "no reply",
			],
		);
		return !!result.rowCount;
	});
}
export async function replay(id: string) {
	return (
		await sender.query(
			`with moved as (update deliveries set state='pending',due=now(),tries=0 where id=$1 and state='dead' returning id,gen)
insert into replays(id,gen,actor) select id,gen,current_user from moved`,
			[id],
		)
	).rowCount;
}
