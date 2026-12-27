import { createServer } from "node:http";
import { receiver, tx } from "./db.ts";
export function listen() {
	const server = createServer(async (req, res) => {
		const reply = (status: number, result = "") => {
			res.writeHead(status);
			res.end(result);
		};
		try {
			if (req.method !== "POST" || req.url !== "/deliver") return reply(404);
			let data = "";
			for await (const chunk of req) {
				data += chunk;
				if (data.length > 1024) return reply(413);
			}
			const body = JSON.parse(data);
			const { id, target, type } = body;
			if (
				type !== "order.paid" ||
				!["safe", "naive", "secondary"].includes(target) ||
				typeof id !== "string"
			)
				return reply(400);
			const fault = req.headers["x-fault"];
			if (fault === "reject") return reply(422);
			if (fault === "busy") {
				res.setHeader("Retry-After", "1");
				return reply(429);
			}
			if (fault === "down") return reply(503);
			const result = await tx(receiver, async (c) => {
				if (target === "naive") {
					await c.query("insert into effects(id) values($1)", [id]);
					return "applied";
				}
				const r = await c.query(
					"insert into receipts(id,body) values($1,$2) on conflict do nothing returning receipt",
					[id, body],
				);
				if (!r.rowCount)
					return (
						await c.query(
							"select receipt from receipts where id=$1 and body=$2",
							[id, body],
						)
					).rows[0]?.receipt;
				await c.query("insert into effects(id,receipt) values($1,$2)", [
					id,
					r.rows[0].receipt,
				]);
				return r.rows[0].receipt;
			});
			if (!result) return reply(409);
			if (fault === "ack") return; // intentionally withhold reply only after COMMIT
			reply(200, result);
		} catch {
			reply(500);
		}
	});
	return server.listen(18421, "127.0.0.1");
}
if (import.meta.main) listen().once("listening", () => process.send?.("ready"));
