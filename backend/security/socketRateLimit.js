export function allowSocketEvent(socket, event, limit, windowMs, now = Date.now()) {
    if (!socket?.data || typeof event !== "string" || limit < 1 || windowMs < 1) return false;

    if (!(socket.data.rateLimits instanceof Map)) {
        socket.data.rateLimits = new Map();
    }

    const counters = socket.data.rateLimits;
    let state = counters.get(event);

    if (!state || now - state.startedAt >= windowMs || now < state.startedAt) {
        state = { startedAt: now, count: 0 };
    }

    if (state.count >= limit) {
        counters.set(event, state);
        return false;
    }

    state.count += 1;
    counters.set(event, state);
    return true;
}
