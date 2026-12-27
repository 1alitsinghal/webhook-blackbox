import assert from "node:assert/strict";
import { test } from "node:test";
import { delay } from "./sender.ts";

test("bounded Retry-After", () => {
	assert.equal(delay(1, 42, 1), 1000);
	assert.equal(delay(2, 42, 999), 2000);
});
test("repeatable backoff", () => {
	assert.equal(delay(2, 5, 0), delay(2, 5, 0));
	assert(delay(2, 5, 0) > delay(1, 5, 0));
	assert.notEqual(delay(1, 5, 0), delay(1, 6, 0));
});
