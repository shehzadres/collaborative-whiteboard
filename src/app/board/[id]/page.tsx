"use client";

import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import { useParams } from "next/navigation";
import Konva from "konva";
import Navbar from "@/components/Navbar";
import Toolbar from "@/components/Toolbar";
import Canvas from "@/components/Canvas";
import { Tool } from "@/types/whiteboard";

type ConnectionState = "connecting" | "connected" | "disconnected" | "error";

export default function BoardPage() {
    const { id: roomId } = useParams<{ id: string }>();
    const [selectedTool, setSelectedTool] = useState<Tool>("pen");
    const [color, setColor] = useState("#000000");
    const [strokeWidth, setStrokeWidth] = useState(3);
    const [onlineUsers, setOnlineUsers] = useState(0);
    const [connectionState, setConnectionState] = useState<ConnectionState>("connecting");
    const stageRef = useRef<Konva.Stage | null>(null);

    const handleOnlineUsersChange = useCallback((count: number) => {
        setOnlineUsers(count);
    }, []);

    const handleConnectionStateChange = useCallback((state: ConnectionState) => {
        setConnectionState(state);
    }, []);

    const exportPNG = useCallback(() => {
        if (!stageRef.current) return;
        const uri = stageRef.current.toDataURL({ pixelRatio: 2 });
        const link = document.createElement("a");
        link.download = "whiteboard-" + Date.now() + ".png";
        link.href = uri;
        link.click();
    }, []);

    const exportJPG = useCallback(() => {
        if (!stageRef.current) return;
        const uri = stageRef.current.toDataURL({
            mimeType: "image/jpeg",
            quality: 1,
            pixelRatio: 2,
        });
        const link = document.createElement("a");
        link.download = "whiteboard-" + Date.now() + ".jpg";
        link.href = uri;
        link.click();
    }, []);

    if (!/^[a-z0-9-]{3,64}$/i.test(roomId)) {
        return (
            <main style={{
                minHeight: "100vh",
                display: "grid",
                placeItems: "center",
                padding: 24,
                background: "#f8fafc",
                color: "#172033",
                fontFamily: "Arial, sans-serif",
            }}>
                <section style={{
                    maxWidth: 460,
                    padding: 28,
                    borderRadius: 16,
                    background: "#fff",
                    border: "1px solid #e2e8f0",
                    boxShadow: "0 12px 36px rgba(15,23,42,0.08)",
                }}>
                    <h1 style={{ margin: "0 0 10px", fontSize: 22 }}>Invalid board link</h1>
                    <p style={{ margin: "0 0 20px", color: "#64748b", lineHeight: 1.6 }}>
                        This room address is not valid. Create a new board or use a complete room link.
                    </p>
                    <Link href="/" style={{
                        display: "inline-flex",
                        padding: "10px 16px",
                        borderRadius: 9,
                        background: "#334155",
                        color: "#fff",
                        textDecoration: "none",
                        fontWeight: 600,
                    }}>
                        Create a new board
                    </Link>
                </section>
            </main>
        );
    }

    return (
        <>
            <Navbar
                roomId={roomId}
                onlineUsers={onlineUsers}
                connectionState={connectionState}
            />
            <Toolbar
                roomId={roomId}
                selectedTool={selectedTool}
                setSelectedTool={setSelectedTool}
                color={color}
                setColor={setColor}
                strokeWidth={strokeWidth}
                setStrokeWidth={setStrokeWidth}
                onExportPNG={exportPNG}
                onExportJPG={exportJPG}
            />
            <Canvas
                roomId={roomId}
                selectedTool={selectedTool}
                color={color}
                strokeWidth={strokeWidth}
                onlineUsersChange={handleOnlineUsersChange}
                connectionStateChange={handleConnectionStateChange}
                stageRef={stageRef}
            />
        </>
    );
}