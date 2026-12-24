const RETRY_DELAYS_MS = [0, 50, 150, 300];
const RETRY_LIMIT_MS = 1000;
const UNANSWERED_MS = 2000;
// Only what is over by itself soon. A refused login, a missing table or a bad statement fails the same way again.
const TEMPORARY_ERRORS = new Set([
    "PROTOCOL_CONNECTION_LOST",
    "ECONNRESET",
    "ECONNREFUSED",
    "EPIPE",
    "ER_CON_COUNT_ERROR",
    "ER_SERVER_SHUTDOWN",
    "ER_QUERY_INTERRUPTED",
]);

function isTemporary(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error
        && typeof error.code === "string" && TEMPORARY_ERRORS.has(error.code);
}

/**
 * Sends a read that many callers wait for, so that one lost connection does not fail or hang all of them. Only for
 * reads: a write whose connection was lost may have been stored.
 *
 * Whatever the number of callers, a read is sent at most once more per retry delay, and of the reads that share a
 * sender at most one at a time is repeated because its answer is missing.
 */
function createSharedReadSender() {
    let repeating = false;

    return async function sendSharedRead<T>(send: () => Promise<T>): Promise<T> {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;

        async function sendWithRetries(): Promise<T> {
            let failedAt = 0;
            for (let attempt = 0; ; attempt += 1) {
                try { return await send(); }
                catch (error) {
                    failedAt ||= Date.now();
                    const delay = RETRY_DELAYS_MS[attempt];
                    if (delay === undefined || !isTemporary(error) || Date.now() + delay - failedAt > RETRY_LIMIT_MS) throw error;
                    // Connections that die together are reported one after another. Without a timer, even one of 0 ms,
                    // the retry would be sent in between and take the next dead connection.
                    await new Promise<void>((resolve) => { setTimeout(resolve, delay); });
                    if (settled) throw error;
                }
            }
        }

        // The first answer counts, and both were sent after the last caller asked. The repeated read may fail or stay
        // unanswered as well; then the first one decides.
        const repeated = new Promise<T>((resolve) => {
            const repeatLater = () => {
                timer = setTimeout(() => {
                    if (repeating) {
                        repeatLater();
                        return;
                    }
                    repeating = true;
                    send().then(resolve, () => {}).finally(() => { repeating = false; });
                }, UNANSWERED_MS);
            };
            repeatLater();
        });

        try { return await Promise.race([sendWithRetries(), repeated]); }
        finally {
            settled = true;
            clearTimeout(timer);
        }
    };
}

export = { createSharedReadSender };
