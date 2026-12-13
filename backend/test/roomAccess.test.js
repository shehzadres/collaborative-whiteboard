import test from "node:test";
import assert from "node:assert/strict";
import { isSocketRoomMember } from "../security/roomAccess.js";

test("accepts a socket joined to its bound room", () => {
    const socket = { data: { roomId: "room-123" }, rooms: new Set(["socket-1", "room-123"]) };
    assert.equal(isSocketRoomMember(socket, "room-123"), true);
});

test("rejects a room supplied by a client but not joined by the socket", () => {
    const socket = { data: { roomId: "room-123" }, rooms: new Set(["socket-1", "room-123"]) };
    assert.equal(isSocketRoomMember(socket, "room-secret"), false);
});

test("rejects missing, malformed, and stale membership state", () => {
    assert.equal(isSocketRoomMember(null, "room-123"), false);
    assert.equal(isSocketRoomMember({ data: {}, rooms: new Set() }, "room-123"), false);
    assert.equal(isSocketRoomMember({ data: { roomId: "room-123" }, rooms: [] }, "room-123"), false);
    assert.equal(isSocketRoomMember({ data: { roomId: "room-123" }, rooms: new Set() }, "room-123"), false);
    assert.equal(isSocketRoomMember({ data: { roomId: "room-123" }, rooms: new Set(["room-123"]) }, "x"), false);
});
