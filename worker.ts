import assert from "node:assert/strict";
import { sender } from "./db.ts";
import { claim, finish, send } from "./sender.ts";

const job = await claim(process.argv[2], process.argv[3], 800);
assert(job);
const result = await send(job);
assert.equal(result.status, 200);
if (process.argv[3] === "victim") {
	process.send?.("response-read");
	setInterval(() => {}, 1000);
} else {
	assert(await finish(job, result));
	await sender.end();
}
