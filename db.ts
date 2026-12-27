import pg from "pg";
import { readFileSync } from "node:fs";
const options = {
	host: process.env.COMPOSE_DB === "yes" ? "db" : "127.0.0.1",
	port: process.env.COMPOSE_DB === "yes" ? 5432 : 55432,
	user: "postgres",
	password: "local-demo",
};
export const sender = new pg.Pool({ ...options, database: "box_sender" });
export const receiver = new pg.Pool({ ...options, database: "box_receiver" });
export async function migrate() {
	const admin = new pg.Client({ ...options, database: "postgres" });
	await admin.connect();
	try {
		for (const [name, pool] of [
			["sender", sender],
			["receiver", receiver],
		] as const) {
			if (
				!(
					await admin.query("select 1 from pg_database where datname=$1", [
						"box_" + name,
					])
				).rowCount
			)
				await admin.query("create database box_" + name);
			await pool.query(readFileSync("migrations/001_" + name + ".sql", "utf8"));
		}
	} finally {
		await admin.end();
	}
}
export async function tx<T>(
	pool: pg.Pool,
	fn: (c: pg.PoolClient) => Promise<T>,
) {
	const c = await pool.connect();
	try {
		await c.query("begin");
		const result = await fn(c);
		await c.query("commit");
		return result;
	} catch (e) {
		await c.query("rollback");
		throw e;
	} finally {
		c.release();
	}
}
if (import.meta.main) {
	await migrate();
	await Promise.all([sender.end(), receiver.end()]);
}
