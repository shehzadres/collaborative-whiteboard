import express from "express";
import http from "http";
import mongoose from "mongoose";
import cors from "cors";
import dotenv from "dotenv";
import { Server } from "socket.io";

import { connectDB } from "./db/connect.js";
import Board from "./models/Board.js";
import { isSocketRoomMember } from "./security/roomAccess.js";
import { allowSocketEvent } from "./security/socketRateLimit.js";

dotenv.config();

await connectDB();

const app = express();

app.use(
    cors({
        origin: [
            "http://localhost:3000",
            "https://collaborative-whiteboard-zeta-nine.vercel.app",
            /^http:\/\/(localhost|127\.0\.0\.1):\d+$/,
            /https:\/\/collaborative-whiteboard-.*\.vercel\.app$/,
        ],
        credentials: true,
    })
);

app.get("/health", (_req, res) => {
    const databaseReady = mongoose.connection.readyState === 1;
    res.status(databaseReady ? 200 : 503).json({
        status: databaseReady ? "ok" : "degraded",
        service: "whiteboard-backend",
        database: databaseReady ? "connected" : "disconnected",
    });
});

app.get("/api/health", (_req, res) => {
    const databaseReady = mongoose.connection.readyState === 1;
    res.status(databaseReady ? 200 : 503).json({
        status: databaseReady ? "ok" : "degraded",
        service: "whiteboard-backend",
        database: databaseReady ? "connected" : "disconnected",
    });
});

const server = http.createServer(app);

const io = new Server(server, {
    maxHttpBufferSize: 1_000_000,
    cors: {
        origin: [
            "http://localhost:3000",
            "https://collaborative-whiteboard-zeta-nine.vercel.app",
            /^http:\/\/(localhost|127\.0\.0\.1):\d+$/,
            /https:\/\/collaborative-whiteboard-.*\.vercel\.app$/,
        ],
        methods: ["GET", "POST"],
        credentials: true,
    },
});

// =====================================
// HELPERS
// =====================================

function isValidRoomId(roomId) {
    return typeof roomId === "string" &&
        /^[a-z0-9-]{3,64}$/i.test(roomId);
}

function replay(eventLog) {
    const activeStrokes = new Map();

    for (const event of eventLog) {
        switch (event.type) {
            case "draw":
                activeStrokes.set(
                    event.stroke.id,
                    event.stroke
                );
                break;

            case "undo":
                activeStrokes.delete(
                    event.strokeId
                );
                break;

            case "redo":
                activeStrokes.set(
                    event.stroke.id,
                    event.stroke
                );
                break;

            case "delete":
                activeStrokes.delete(
                    event.strokeId
                );
                break;

            case "move": {
                const stroke =
                    activeStrokes.get(
                        event.strokeId
                    );

                if (stroke) {
                    activeStrokes.set(
                        event.strokeId,
                        {
                            ...stroke,
                            x: event.x,
                            y: event.y,
                        }
                    );
                }

                break;
            }

            default:
                break;
        }
    }

    return Array.from(
        activeStrokes.values()
    );
}

function broadcastUsers(roomId) {
    const room =
        io.sockets.adapter.rooms.get(roomId);

    const count = room ? room.size : 0;

    io.to(roomId).emit(
        "online-users",
        count
    );

    console.log(
        `Room ${roomId} users:`,
        count
    );
}

// =====================================
// SOCKETS
// =====================================

io.on("connection", (socket) => {
    console.log(
        "User connected:",
        socket.id
    );

    // =========================
    // JOIN ROOM
    // =========================

    socket.on("join-room", async (payload, acknowledge) => {
        if (!allowSocketEvent(socket, "join-room", 10, 10_000)) return;
        const request = typeof payload === "string" ? { roomId: payload } : (payload || {});
        const roomId = request.roomId;
        const userId = typeof request.userId === "string" && request.userId.length <= 128
            ? request.userId
            : socket.id;

        if (!isValidRoomId(roomId)) {
            const message = "Invalid room ID. Use a room link containing 3–64 letters, numbers or hyphens.";
            socket.emit("room-error", { message });
            if (typeof acknowledge === "function") acknowledge({ ok: false, message });
            return;
        }

        try {
            const previousRoomId = socket.data.roomId;
            if (previousRoomId && previousRoomId !== roomId) {
                socket.leave(previousRoomId);
                io.to(previousRoomId).emit("cursor-left", { userId: socket.data.userId || socket.id });
                broadcastUsers(previousRoomId);
            }

            let board = await Board.findOne({ roomId });
            if (!board) {
                board = await Board.create({ roomId, eventLog: [] });
            }

            socket.join(roomId);
            socket.data.roomId = roomId;
            socket.data.userId = userId;

            socket.emit("board-history", replay(board.eventLog));
            setTimeout(() => broadcastUsers(roomId), 50);

            if (typeof acknowledge === "function") acknowledge({ ok: true });
        } catch (err) {
            console.error("JOIN ERROR:", err);
            const message = "The room could not be loaded because the server or database is unavailable.";
            socket.emit("room-error", { message });
            if (typeof acknowledge === "function") acknowledge({ ok: false, message });
        }
    });

    socket.on("leave-room", (payload = {}) => {
        const roomId = payload?.roomId;
        const userId = socket.data.userId || socket.id;
        if (!roomId || !isSocketRoomMember(socket, roomId)) return;

        socket.leave(roomId);
        io.to(roomId).emit("cursor-left", { userId });
        delete socket.data.roomId;
        delete socket.data.userId;
        broadcastUsers(roomId);
    });

    // =========================
    // DRAW
    // =========================

    socket.on(
        "draw",
        async (payload = {}) => {
            const { roomId, stroke } = payload || {};
            if (!isSocketRoomMember(socket, roomId) || !allowSocketEvent(socket, "draw", 60, 1_000) || !stroke || typeof stroke !== "object") return;
            if (typeof stroke.id !== "string" || stroke.id.length > 128) return;
            const userId = socket.data.userId || socket.id;
            const safeStroke = { ...stroke, userId };
            try {
                await Board.findOneAndUpdate(
                    { roomId },
                    {
                        $push: {
                            eventLog: {
                                type: "draw",
                                stroke: safeStroke,
                                userId,
                            },
                        },
                    },
                    {
                        upsert: true,
                    }
                );

                socket.to(roomId).emit(
                    "draw",
                    safeStroke
                );
            } catch (err) {
                console.error(
                    "DRAW ERROR:",
                    err
                );
                socket.emit("operation-error", { message: "This drawing could not be saved. Check your connection and retry." });
            }
        }
    );

    // =========================
    // MOVE STROKE
    // =========================

    socket.on(
        "move-stroke",
        async (payload = {}) => {
            const { roomId, strokeId, x, y } = payload || {};
            try {
                if (!isSocketRoomMember(socket, roomId) || !allowSocketEvent(socket, "move-stroke", 60, 1_000)) return;
                if (typeof strokeId !== "string" || strokeId.length > 128) return;
                if (!Number.isFinite(x) || !Number.isFinite(y)) return;
                const userId = socket.data.userId || socket.id;
                const board =
                    await Board.findOne({
                        roomId,
                    });

                if (!board) return;

                board.eventLog.push({
                    type: "move",
                    strokeId,
                    x,
                    y,
                    userId,
                });

                await board.save();

                socket.to(roomId).emit(
                    "stroke-moved",
                    {
                        strokeId,
                        x,
                        y,
                    }
                );
            } catch (err) {
                console.error(
                    "MOVE ERROR:",
                    err
                );
                socket.emit("operation-error", { message: "The selected item could not be moved. Check your connection and retry." });
            }
        }
    );

    // =========================
    // MOVE GROUP
    // =========================

    socket.on("move-group", async (payload = {}) => {
        const { roomId, strokeIds, dx, dy } = payload || {};
        try {
            if (!isSocketRoomMember(socket, roomId) || !allowSocketEvent(socket, "move-group", 10, 1_000)) return;
            if (!Array.isArray(strokeIds) || strokeIds.length > 500 ||
                !strokeIds.every((id) => typeof id === "string" && id.length <= 128) ||
                !Number.isFinite(dx) || !Number.isFinite(dy)) return;
            const board = await Board.findOne({ roomId });
            if (!board) return;

            for (const event of board.eventLog) {
                if (event.type === "draw" && strokeIds.includes(event.stroke?.id)) {
                    event.stroke.x = (event.stroke.x ?? 0) + dx;
                    event.stroke.y = (event.stroke.y ?? 0) + dy;
                }
            }

            await board.save();

            socket.to(roomId).emit("group-moved", {
                strokeIds,
                dx,
                dy,
            });
        } catch (err) {
            console.error("GROUP MOVE ERROR:", err);
            socket.emit("operation-error", { message: "The selected group could not be moved. Check your connection and retry." });
        }
    });

    // =========================
    // UNDO
    // =========================

    socket.on(
        "undo-stroke",
        async (payload = {}) => {
            const { roomId } = payload || {};
            try {
                if (!isSocketRoomMember(socket, roomId) || !allowSocketEvent(socket, "undo-stroke", 10, 1_000)) return;
                const userId = socket.data.userId || socket.id;
                const board =
                    await Board.findOne({
                        roomId,
                    });

                if (!board) return;

                let drawEvent =
                    null;

                for (
                    let i =
                        board.eventLog
                            .length - 1;
                    i >= 0;
                    i--
                ) {
                    const event =
                        board.eventLog[i];

                    if (
                        event.type ===
                        "draw" &&
                        event.userId ===
                        userId
                    ) {
                        drawEvent =
                            event;
                        break;
                    }
                }

                if (!drawEvent)
                    return;

                board.eventLog.push({
                    type: "undo",
                    strokeId:
                        drawEvent.stroke.id,
                    userId,
                });

                await board.save();

                io.to(roomId).emit(
                    "board-history",
                    replay(
                        board.eventLog
                    )
                );
            } catch (err) {
                console.error(
                    "UNDO ERROR:",
                    err
                );
                socket.emit("operation-error", { message: "Undo could not be saved. Check your connection and retry." });
            }
        }
    );

    // =========================
    // REDO
    // =========================

    socket.on(
        "redo-stroke",
        async (payload = {}) => {
            const { roomId } = payload || {};
            try {
                if (!isSocketRoomMember(socket, roomId) || !allowSocketEvent(socket, "redo-stroke", 10, 1_000)) return;
                const userId = socket.data.userId || socket.id;
                const board =
                    await Board.findOne({
                        roomId,
                    });

                if (!board) return;

                let undoEvent =
                    null;

                for (
                    let i =
                        board.eventLog
                            .length - 1;
                    i >= 0;
                    i--
                ) {
                    const event =
                        board.eventLog[i];

                    if (
                        event.type ===
                        "undo" &&
                        event.userId ===
                        userId
                    ) {
                        undoEvent =
                            event;
                        break;
                    }
                }

                if (!undoEvent)
                    return;

                const drawEvent =
                    board.eventLog.find(
                        (event) =>
                            event.type ===
                            "draw" &&
                            event.stroke
                                ?.id ===
                            undoEvent.strokeId
                    );

                if (!drawEvent)
                    return;

                board.eventLog.push({
                    type: "redo",
                    stroke:
                        drawEvent.stroke,
                    userId,
                });

                await board.save();

                io.to(roomId).emit(
                    "board-history",
                    replay(
                        board.eventLog
                    )
                );
            } catch (err) {
                console.error(
                    "REDO ERROR:",
                    err
                );
                socket.emit("operation-error", { message: "Redo could not be saved. Check your connection and retry." });
            }
        }
    );

    // =========================
    // DELETE
    // =========================

    socket.on(
        "delete-stroke",
        async (payload = {}) => {
            const { roomId, strokeId } = payload || {};
            try {
                if (!isSocketRoomMember(socket, roomId) || !allowSocketEvent(socket, "delete-stroke", 20, 1_000)) return;
                if (typeof strokeId !== "string" || strokeId.length > 128) return;
                const userId = socket.data.userId || socket.id;
                const board =
                    await Board.findOne({
                        roomId,
                    });

                if (!board) return;

                board.eventLog.push({
                    type: "delete",
                    strokeId,
                    userId,
                });

                await board.save();

                io.to(roomId).emit(
                    "board-history",
                    replay(
                        board.eventLog
                    )
                );
            } catch (err) {
                console.error(
                    "DELETE ERROR:",
                    err
                );
                socket.emit("operation-error", { message: "The deletion could not be saved. Check your connection and retry." });
            }
        }
    );

    // =========================
    // CURSORS
    // =========================

    socket.on("cursor-move", (payload = {}) => {
        const { roomId, x, y } = payload || {};
        if (!roomId || !isSocketRoomMember(socket, roomId) || !allowSocketEvent(socket, "cursor-move", 30, 1_000)) return;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;

        socket.to(roomId).emit("cursor-update", {
            userId: socket.data.userId || socket.id,
            x,
            y,
        });
    });

    // =========================
    // DISCONNECT
    // =========================

    socket.on(
        "disconnect",
        () => {
            const roomId = socket.data.roomId;
            const userId = socket.data.userId || socket.id;

            if (!roomId) return;

            io.to(roomId).emit("cursor-left", { userId });
            setTimeout(() => broadcastUsers(roomId), 50);

            console.log("User disconnected:", socket.id);
        }
    );
});

const PORT = process.env.PORT || 3001;

server.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
});