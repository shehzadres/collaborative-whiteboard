"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Stage, Layer, Line, Rect, Ellipse, Group } from "react-konva";
import { socket } from "@/lib/socket";
import { KonvaEventObject } from "konva/lib/Node";
import Konva from "konva";
import { Stroke, Tool } from "@/types/whiteboard";
import { getUserId } from "@/lib/user";

const CHROME_HEIGHT = 100;
const CURSOR_TTL_MS = 12000;

type CursorPosition = { x: number; y: number; lastSeen: number };
type ConnectionState = "connecting" | "connected" | "disconnected" | "error";
type RoomAck = { ok: boolean; message?: string };

type CanvasProps = {
    roomId: string;
    selectedTool: Tool;
    color: string;
    strokeWidth: number;
    onlineUsersChange?: (count: number) => void;
    connectionStateChange?: (state: ConnectionState) => void;
    stageRef: React.RefObject<Konva.Stage | null>;
};

function cursorColor(userId: string): string {
    let hash = 0;
    for (let i = 0; i < userId.length; i++) {
        hash = userId.charCodeAt(i) + ((hash << 5) - hash);
    }
    return "hsl(" + (Math.abs(hash) % 360) + ", 70%, 46%)";
}

function isValidRoomId(roomId: string): boolean {
    return /^[a-z0-9-]{3,64}$/i.test(roomId);
}

export default function Canvas({
    roomId,
    selectedTool,
    color,
    strokeWidth,
    onlineUsersChange,
    connectionStateChange,
    stageRef,
}: CanvasProps) {
    const [strokes, setStrokes] = useState<Stroke[]>([]);
    const [currentStroke, setCurrentStroke] = useState<Stroke | null>(null);
    const [isDrawing, setIsDrawing] = useState(false);
    const [selectedStrokeIds, setSelectedStrokeIds] = useState<string[]>([]);
    const [selectionBox, setSelectionBox] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
    const [cursors, setCursors] = useState<Record<string, CursorPosition>>({});
    const [size, setSize] = useState({ width: 0, height: 0 });
    const [connectionState, setConnectionState] = useState<ConnectionState>("connecting");
    const [connectionMessage, setConnectionMessage] = useState("");
    const [operationError, setOperationError] = useState("");

    const isSelectingRef = useRef(false);
    const justBoxSelectedRef = useRef(false);
    const selectionBoxRef = useRef<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
    const startPointRef = useRef<{ x: number; y: number } | null>(null);
    const [userId] = useState(() => getUserId());

    const updateConnectionState = useCallback((state: ConnectionState) => {
        setConnectionState(state);
        connectionStateChange?.(state);
    }, [connectionStateChange]);

    useEffect(() => {
        const updateSize = () => {
            setSize({
                width: window.innerWidth,
                height: Math.max(240, window.innerHeight - CHROME_HEIGHT),
            });
        };
        updateSize();
        window.addEventListener("resize", updateSize);
        return () => window.removeEventListener("resize", updateSize);
    }, []);

    useEffect(() => {
        if (!isValidRoomId(roomId)) return;

        let active = true;
        const joinRoom = () => {
            if (!active) return;
            socket.emit("join-room", { roomId, userId }, (ack: RoomAck) => {
                if (!active) return;
                if (ack?.ok) {
                    updateConnectionState("connected");
                    setConnectionMessage("");
                    setOperationError("");
                } else {
                    updateConnectionState("error");
                    setConnectionMessage(ack?.message || "Unable to join this room.");
                }
            });
        };

        const handleConnect = () => {
            updateConnectionState("connecting");
            joinRoom();
        };
        const handleDisconnect = () => {
            updateConnectionState("disconnected");
            setConnectionMessage("Connection lost. Reconnecting automatically…");
            setCursors({});
            onlineUsersChange?.(0);
        };
        const handleConnectError = (error: Error) => {
            updateConnectionState("disconnected");
            setConnectionMessage("Unable to reach the whiteboard server. Reconnecting…");
            console.error("[whiteboard] connection error:", error.message);
        };
        const handleRoomError = (payload: { message?: string }) => {
            updateConnectionState("error");
            setConnectionMessage(payload?.message || "The room could not be loaded.");
        };
        const handleOperationError = (payload: { message?: string }) => {
            setOperationError(payload?.message || "This change could not be saved. Check your connection and retry.");
        };
        const handleDraw = (stroke: Stroke) => {
            setStrokes((prev) => prev.some((item) => item.id === stroke.id) ? prev : [...prev, stroke]);
        };
        const handleHistory = (history: Stroke[]) => {
            setStrokes(Array.isArray(history) ? history : []);
            setSelectedStrokeIds([]);
            setOperationError("");
        };
        const handleOnlineUsers = (count: number) => {
            onlineUsersChange?.(Number.isFinite(count) ? count : 0);
        };
        const handleCursorUpdate = ({ userId: remoteId, x, y }: { userId: string; x: number; y: number }) => {
            if (!remoteId || remoteId === userId || !Number.isFinite(x) || !Number.isFinite(y)) return;
            setCursors((prev) => ({ ...prev, [remoteId]: { x, y, lastSeen: Date.now() } }));
        };
        const handleCursorLeft = ({ userId: remoteId }: { userId: string }) => {
            if (!remoteId) return;
            setCursors((prev) => {
                const next = { ...prev };
                delete next[remoteId];
                return next;
            });
        };
        const handleStrokeMoved = ({ strokeId, x, y }: { strokeId: string; x: number; y: number }) => {
            setStrokes((prev) => prev.map((item) => item.id === strokeId ? { ...item, x, y } : item));
        };
        const handleStrokeDeleted = ({ strokeId }: { strokeId: string }) => {
            setStrokes((prev) => prev.filter((item) => item.id !== strokeId));
            setSelectedStrokeIds((prev) => prev.filter((id) => id !== strokeId));
        };

        socket.on("connect", handleConnect);
        socket.on("disconnect", handleDisconnect);
        socket.on("connect_error", handleConnectError);
        socket.on("room-error", handleRoomError);
        socket.on("operation-error", handleOperationError);
        socket.on("draw", handleDraw);
        socket.on("board-history", handleHistory);
        socket.on("online-users", handleOnlineUsers);
        socket.on("cursor-update", handleCursorUpdate);
        socket.on("cursor-left", handleCursorLeft);
        socket.on("stroke-moved", handleStrokeMoved);
        socket.on("stroke-deleted", handleStrokeDeleted);
        socket.on("undo-history", handleHistory);
        socket.on("redo-history", handleHistory);

        if (socket.connected) {
            joinRoom();
        } else {
            socket.connect();
        }

        return () => {
            active = false;
            socket.emit("leave-room", { roomId, userId });
            socket.off("connect", handleConnect);
            socket.off("disconnect", handleDisconnect);
            socket.off("connect_error", handleConnectError);
            socket.off("room-error", handleRoomError);
            socket.off("operation-error", handleOperationError);
            socket.off("draw", handleDraw);
            socket.off("board-history", handleHistory);
            socket.off("online-users", handleOnlineUsers);
            socket.off("cursor-update", handleCursorUpdate);
            socket.off("cursor-left", handleCursorLeft);
            socket.off("stroke-moved", handleStrokeMoved);
            socket.off("stroke-deleted", handleStrokeDeleted);
            socket.off("undo-history", handleHistory);
            socket.off("redo-history", handleHistory);
            socket.disconnect();
        };
    }, [roomId, userId, updateConnectionState, onlineUsersChange]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement | null;
            const tagName = target?.tagName?.toLowerCase();
            if (tagName === "input" || tagName === "textarea" || target?.isContentEditable) return;

            const modifier = event.ctrlKey || event.metaKey;
            const key = event.key.toLowerCase();
            if (modifier && key === "z") {
                event.preventDefault();
                socket.emit("undo-stroke", { roomId, userId });
                return;
            }
            if (modifier && key === "y") {
                event.preventDefault();
                socket.emit("redo-stroke", { roomId, userId });
                return;
            }
            if (event.key === "Delete" && selectedStrokeIds.length > 0) {
                event.preventDefault();
                const ids = [...selectedStrokeIds];
                setStrokes((prev) => prev.filter((stroke) => !ids.includes(stroke.id)));
                setSelectedStrokeIds([]);
                ids.forEach((strokeId) => socket.emit("delete-stroke", { roomId, strokeId, userId }));
            }
        };
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [roomId, userId, selectedStrokeIds]);

    useEffect(() => {
        let lastSent = 0;
        const handleMouseMove = (event: MouseEvent) => {
            const now = Date.now();
            if (!socket.connected || now - lastSent < 40) return;
            lastSent = now;
            socket.emit("cursor-move", { roomId, userId, x: event.clientX, y: event.clientY });
        };
        window.addEventListener("mousemove", handleMouseMove);
        return () => window.removeEventListener("mousemove", handleMouseMove);
    }, [roomId, userId]);

    useEffect(() => {
        const cleanupStaleCursors = () => {
            const cutoff = Date.now() - CURSOR_TTL_MS;
            setCursors((prev) => {
                const entries = Object.entries(prev).filter(([, cursor]) => cursor.lastSeen >= cutoff);
                return entries.length === Object.keys(prev).length ? prev : Object.fromEntries(entries);
            });
        };
        const interval = window.setInterval(cleanupStaleCursors, 3000);
        return () => window.clearInterval(interval);
    }, []);

    const getPoint = (event: KonvaEventObject<MouseEvent>) => {
        const position = event.target.getStage()?.getPointerPosition();
        return { x: position?.x ?? 0, y: position?.y ?? 0 };
    };

    const strokeBounds = (stroke: Stroke) => {
        const offsetX = stroke.x ?? 0;
        const offsetY = stroke.y ?? 0;
        if (stroke.tool === "pen") {
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            for (let index = 0; index < stroke.points.length; index += 2) {
                const px = stroke.points[index];
                const py = stroke.points[index + 1];
                minX = Math.min(minX, px);
                minY = Math.min(minY, py);
                maxX = Math.max(maxX, px);
                maxY = Math.max(maxY, py);
            }
            return {
                minX: minX + offsetX - (stroke.strokeWidth ?? 2),
                minY: minY + offsetY - (stroke.strokeWidth ?? 2),
                maxX: maxX + offsetX + (stroke.strokeWidth ?? 2),
                maxY: maxY + offsetY + (stroke.strokeWidth ?? 2),
            };
        }
        const [x1, y1, x2, y2] = stroke.points;
        const padding = (stroke.strokeWidth ?? 2) / 2;
        return {
            minX: Math.min(x1, x2) + offsetX - padding,
            minY: Math.min(y1, y2) + offsetY - padding,
            maxX: Math.max(x1, x2) + offsetX + padding,
            maxY: Math.max(y1, y2) + offsetY + padding,
        };
    };

    const boxesIntersect = (
        bounds: { minX: number; minY: number; maxX: number; maxY: number },
        box: { x1: number; y1: number; x2: number; y2: number }
    ) => {
        const left = Math.min(box.x1, box.x2);
        const right = Math.max(box.x1, box.x2);
        const top = Math.min(box.y1, box.y2);
        const bottom = Math.max(box.y1, box.y2);
        return bounds.minX <= right && bounds.maxX >= left && bounds.minY <= bottom && bounds.maxY >= top;
    };

    const toggleSelection = useCallback((strokeId: string) => {
        setSelectedStrokeIds((previous) =>
            previous.includes(strokeId)
                ? previous.filter((id) => id !== strokeId)
                : [...previous, strokeId]
        );
    }, []);

    const deleteStroke = useCallback((strokeId: string) => {
        setStrokes((previous) => previous.filter((stroke) => stroke.id !== strokeId));
        setSelectedStrokeIds((previous) => previous.filter((id) => id !== strokeId));
        socket.emit("delete-stroke", { roomId, strokeId, userId });
    }, [roomId, userId]);

    const handleShapeClick = useCallback((strokeId: string) => {
        if (selectedTool === "eraser") {
            deleteStroke(strokeId);
            return;
        }
        if (selectedTool === "select") toggleSelection(strokeId);
    }, [selectedTool, deleteStroke, toggleSelection]);

    const handleMouseDown = (event: KonvaEventObject<MouseEvent>) => {
        const point = getPoint(event);
        startPointRef.current = point;

        if (selectedTool === "select") {
            if (event.target === event.target.getStage()) {
                isSelectingRef.current = true;
                const box = { x1: point.x, y1: point.y, x2: point.x, y2: point.y };
                selectionBoxRef.current = box;
                setSelectionBox(box);
            }
            return;
        }

        if (selectedTool === "pen" || selectedTool === "rectangle" || selectedTool === "circle") {
            const stroke: Stroke = {
                id: crypto.randomUUID(),
                userId,
                tool: selectedTool,
                color,
                strokeWidth,
                points: selectedTool === "pen"
                    ? [point.x, point.y]
                    : [point.x, point.y, point.x, point.y],
            };
            setCurrentStroke(stroke);
            setIsDrawing(true);
        }
    };

    const handleMouseMove = (event: KonvaEventObject<MouseEvent>) => {
        if (isSelectingRef.current) {
            const point = getPoint(event);
            const nextBox = selectionBoxRef.current
                ? { ...selectionBoxRef.current, x2: point.x, y2: point.y }
                : null;
            selectionBoxRef.current = nextBox;
            setSelectionBox(nextBox);
            return;
        }

        if (!isDrawing || !currentStroke) return;
        const point = getPoint(event);
        if (currentStroke.tool === "pen") {
            setCurrentStroke((previous) => previous ? { ...previous, points: [...previous.points, point.x, point.y] } : previous);
        } else {
            const start = startPointRef.current;
            if (!start) return;
            setCurrentStroke((previous) => previous ? { ...previous, points: [start.x, start.y, point.x, point.y] } : previous);
        }
    };

    const finishStroke = () => {
        if (isSelectingRef.current) {
            isSelectingRef.current = false;
            const box = selectionBoxRef.current;
            selectionBoxRef.current = null;
            setSelectionBox(null);
            if (!box || (Math.abs(box.x2 - box.x1) < 4 && Math.abs(box.y2 - box.y1) < 4)) return;

            const selectedIds = strokes
                .filter((stroke) => boxesIntersect(strokeBounds(stroke), box))
                .map((stroke) => stroke.id);
            setSelectedStrokeIds(selectedIds);
            justBoxSelectedRef.current = true;
            return;
        }

        if (!currentStroke) {
            setIsDrawing(false);
            return;
        }
        const finalized = currentStroke;
        const isTinyShape = finalized.tool !== "pen"
            && Math.abs(finalized.points[2] - finalized.points[0]) < 2
            && Math.abs(finalized.points[3] - finalized.points[1]) < 2;
        if (!isTinyShape && finalized.points.length >= 4) {
            setStrokes((previous) => [...previous, finalized]);
            socket.emit("draw", { roomId, stroke: finalized });
        }
        setCurrentStroke(null);
        setIsDrawing(false);
        startPointRef.current = null;
    };

    const moveSelectedGroup = (event: KonvaEventObject<DragEvent>) => {
        const deltaX = event.target.x();
        const deltaY = event.target.y();
        event.target.position({ x: 0, y: 0 });
        if (Math.abs(deltaX) < 0.5 && Math.abs(deltaY) < 0.5) return;

        const selectedIds = [...selectedStrokeIds];
        const selectedSet = new Set(selectedIds);
        setStrokes((previous) => previous.map((stroke) => {
            if (!selectedSet.has(stroke.id)) return stroke;
            return { ...stroke, x: (stroke.x ?? 0) + deltaX, y: (stroke.y ?? 0) + deltaY };
        }));

        selectedIds.forEach((strokeId) => {
            const stroke = strokes.find((item) => item.id === strokeId);
            if (!stroke) return;
            socket.emit("move-stroke", {
                roomId,
                strokeId,
                x: (stroke.x ?? 0) + deltaX,
                y: (stroke.y ?? 0) + deltaY,
                userId,
            });
        });
    };

    const renderStroke = (stroke: Stroke) => {
        const selected = selectedStrokeIds.includes(stroke.id);
        const strokeColor = selected ? "#6366f1" : stroke.color ?? "#000000";
        const width = selected ? (stroke.strokeWidth ?? 2) + 2 : stroke.strokeWidth ?? 2;
        const dash = selected ? [8, 4] : undefined;
        const common = {
            stroke: strokeColor,
            strokeWidth: width,
            dash,
            fill: "transparent" as const,
            onClick: () => handleShapeClick(stroke.id),
            onTap: () => handleShapeClick(stroke.id),
            listening: true,
            draggable: false,
        };

        if (stroke.tool === "rectangle") {
            const [x1, y1, x2, y2] = stroke.points;
            return <Rect
                key={stroke.id}
                {...common}
                x={Math.min(x1, x2) + (stroke.x ?? 0)}
                y={Math.min(y1, y2) + (stroke.y ?? 0)}
                width={Math.abs(x2 - x1)}
                height={Math.abs(y2 - y1)}
            />;
        }

        if (stroke.tool === "circle") {
            const [x1, y1, x2, y2] = stroke.points;
            return <Ellipse
                key={stroke.id}
                {...common}
                x={(x1 + x2) / 2 + (stroke.x ?? 0)}
                y={(y1 + y2) / 2 + (stroke.y ?? 0)}
                radiusX={Math.abs(x2 - x1) / 2}
                radiusY={Math.abs(y2 - y1) / 2}
            />;
        }

        return <Line
            key={stroke.id}
            {...common}
            points={stroke.points}
            x={stroke.x ?? 0}
            y={stroke.y ?? 0}
            tension={0.5}
            lineCap="round"
            lineJoin="round"
        />;
    };

    const otherCursors = Object.entries(cursors).filter(([cursorUserId]) => cursorUserId !== userId);
    const selectedSet = new Set(selectedStrokeIds);
    const selectedStrokes = strokes.filter((stroke) => selectedSet.has(stroke.id));
    const unselectedStrokes = strokes.filter((stroke) => !selectedSet.has(stroke.id));

    return (
        <div
            style={{
                position: "fixed",
                top: CHROME_HEIGHT,
                left: 0,
                width: "100%",
                height: "calc(100vh - 100px)",
                overflow: "hidden",
                background: "#f8fafc",
            }}
            data-testid="whiteboard-canvas-shell"
        >
            {strokes.length === 0 && !currentStroke && (
                <div style={{
                    position: "absolute",
                    inset: 0,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    pointerEvents: "none",
                    zIndex: 10,
                }}>
                    <div style={{
                        background: "rgba(15,23,42,0.06)",
                        border: "1px dashed #cbd5e1",
                        padding: "12px 20px",
                        borderRadius: "10px",
                        fontSize: "13px",
                        color: "#64748b",
                    }}>
                        Pick a tool and start drawing
                    </div>
                </div>
            )}

            {selectedStrokeIds.length > 0 && (
                <div
                    data-testid="selection-count"
                    style={{
                        position: "fixed",
                        top: 112,
                        left: "50%",
                        transform: "translateX(-50%)",
                        zIndex: 998,
                        padding: "7px 12px",
                        borderRadius: 999,
                        background: "rgba(30,41,59,0.88)",
                        color: "#f8fafc",
                        fontSize: 12,
                        fontWeight: 600,
                        pointerEvents: "none",
                        boxShadow: "0 4px 14px rgba(15,23,42,0.14)",
                    }}
                >
                    {selectedStrokeIds.length} selected · drag to move · Delete to remove
                </div>
            )}

            {otherCursors.map(([cursorUserId, position]) => {
                const background = cursorColor(cursorUserId);
                return (
                    <div
                        key={cursorUserId}
                        data-testid="remote-cursor"
                        data-user-id={cursorUserId}
                        style={{
                            position: "fixed",
                            left: position.x,
                            top: position.y,
                            pointerEvents: "none",
                            zIndex: 9999,
                            transform: "translate(4px, 4px)",
                        }}
                    >
                        <svg width="16" height="16" viewBox="0 0 16 16" fill={background}
                            style={{ filter: "drop-shadow(0 1px 2px rgba(0,0,0,0.4))" }}>
                            <path d="M0 0 L0 13 L3.5 9.5 L6.5 15 L8.5 14 L5.5 8 L10 8 Z" />
                        </svg>
                        <div style={{
                            position: "absolute",
                            top: "14px",
                            left: "10px",
                            background,
                            color: "#fff",
                            padding: "2px 7px",
                            borderRadius: "999px",
                            fontSize: "11px",
                            fontWeight: 600,
                            whiteSpace: "nowrap",
                        }}>
                            {cursorUserId.slice(0, 6)}
                        </div>
                    </div>
                );
            })}

            {operationError && (
                <div
                    role="alert"
                    data-testid="operation-error"
                    style={{
                        position: "fixed",
                        top: 112,
                        right: 18,
                        zIndex: 10001,
                        maxWidth: 360,
                        display: "flex",
                        alignItems: "center",
                        gap: 10,
                        padding: "10px 12px",
                        borderRadius: 10,
                        background: "#fff7ed",
                        border: "1px solid #fed7aa",
                        color: "#9a3412",
                        fontSize: 12,
                        boxShadow: "0 4px 16px rgba(15,23,42,0.12)",
                    }}
                >
                    <span>{operationError}</span>
                    <button
                        type="button"
                        aria-label="Dismiss error"
                        onClick={() => setOperationError("")}
                        style={{ border: 0, background: "transparent", color: "inherit", cursor: "pointer", fontWeight: 700 }}
                    >
                        ×
                    </button>
                </div>
            )}

            {connectionState !== "connected" && (
                <div
                    role="alert"
                    data-testid="connection-status"
                    style={{
                        position: "fixed",
                        right: 16,
                        bottom: 16,
                        zIndex: 10000,
                        maxWidth: 360,
                        padding: "10px 14px",
                        borderRadius: 10,
                        background: connectionState === "error" ? "#7f1d1d" : "#334155",
                        color: "#fff",
                        fontSize: 12,
                        boxShadow: "0 4px 16px rgba(0,0,0,0.2)",
                    }}
                >
                    {connectionMessage || (connectionState === "connecting" ? "Connecting to whiteboard…" : "Disconnected. Reconnecting…")}
                </div>
            )}

            <Stage
                ref={stageRef}
                width={size.width}
                height={size.height}
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={finishStroke}
                onTouchEnd={finishStroke}
                onClick={(event) => {
                    if (justBoxSelectedRef.current) {
                        justBoxSelectedRef.current = false;
                        return;
                    }
                    if (event.target === event.target.getStage()) {
                        setSelectedStrokeIds([]);
                    }
                }}
                style={{ display: "block" }}
            >
                <Layer>
                    {unselectedStrokes.map(renderStroke)}

                    {selectedStrokes.length > 0 && (
                        <Group
                            x={0}
                            y={0}
                            draggable={selectedTool === "select"}
                            onDragEnd={moveSelectedGroup}
                            data-testid="selected-strokes-group"
                        >
                            {selectedStrokes.map(renderStroke)}
                        </Group>
                    )}

                    {currentStroke?.tool === "pen" && (
                        <Line
                            points={currentStroke.points}
                            stroke={currentStroke.color ?? "#000"}
                            strokeWidth={currentStroke.strokeWidth ?? 2}
                            tension={0.5}
                            lineCap="round"
                            lineJoin="round"
                        />
                    )}

                    {currentStroke?.tool === "rectangle" && (() => {
                        const [x1, y1, x2, y2] = currentStroke.points;
                        return <Rect
                            x={Math.min(x1, x2)}
                            y={Math.min(y1, y2)}
                            width={Math.abs(x2 - x1)}
                            height={Math.abs(y2 - y1)}
                            stroke={currentStroke.color ?? "#000"}
                            strokeWidth={currentStroke.strokeWidth ?? 2}
                            fill="transparent"
                        />;
                    })()}

                    {currentStroke?.tool === "circle" && (() => {
                        const [x1, y1, x2, y2] = currentStroke.points;
                        return <Ellipse
                            x={(x1 + x2) / 2}
                            y={(y1 + y2) / 2}
                            radiusX={Math.abs(x2 - x1) / 2}
                            radiusY={Math.abs(y2 - y1) / 2}
                            stroke={currentStroke.color ?? "#000"}
                            strokeWidth={currentStroke.strokeWidth ?? 2}
                            fill="transparent"
                        />;
                    })()}

                    {selectionBox && (
                        <Rect
                            x={Math.min(selectionBox.x1, selectionBox.x2)}
                            y={Math.min(selectionBox.y1, selectionBox.y2)}
                            width={Math.abs(selectionBox.x2 - selectionBox.x1)}
                            height={Math.abs(selectionBox.y2 - selectionBox.y1)}
                            fill="rgba(99,102,241,0.12)"
                            stroke="#6366f1"
                            strokeWidth={1}
                            dash={[4, 3]}
                            listening={false}
                        />
                    )}
                </Layer>
            </Stage>
        </div>
    );
}