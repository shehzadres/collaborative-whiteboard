export function isSocketRoomMember(socket, roomId) {
    return typeof roomId === "string" &&
        roomId.length >= 3 &&
        roomId.length <= 64 &&
        socket?.data?.roomId === roomId &&
        socket?.rooms instanceof Set &&
        socket.rooms.has(roomId);
}
