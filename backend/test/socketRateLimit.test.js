import test from "node:test";
import assert from "node:assert/strict";
import { allowSocketEvent } from "../security/socketRateLimit.js";

test("allows events up to the configured per-window limit", () => {
    const socket = { data: {} };
    assert.equal(allowSocketEvent(socket, "draw", 2, 1000, 100), true);
    assert.equal(allowSocketEvent(socket, "draw", 2, 1000, 200), true);
    assert.equal(allowSocketEvent(socket, "draw", 2, 1000, 300), false);
});

test("resets the event counter after the time window", () => {
    const socket = { data: {} };
    assert.equal(allowSocketEvent(socket, "draw", 1, 1000, 100), true);
    assert.equal(allowSocketEvent(socket, "draw", 1, 1000, 1099), false);
    assert.equal(allowSocketEvent(socket, "draw", 1, 1000, 1100), true);
});

test("keeps event types isolated and rejects invalid configurations", () => {
    const socket = { data: {} };
    assert.equal(allowSocketEvent(socket, "draw", 1, 1000, 100), true);
    assert.equal(allowSocketEvent(socket, "cursor", 1, 1000, 100), true);
    assert.equal(allowSocketEvent(socket, "draw", 0, 1000, 100), false);
    assert.equal(allowSocketEvent(null, "draw", 1, 1000, 100), false);
});
