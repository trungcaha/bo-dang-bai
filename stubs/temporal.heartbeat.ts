// STUB for '@gitroom/nestjs-libraries/temporal/temporal.heartbeat'.
// No Temporal worker here: heartbeats are no-ops. We keep the last detail for
// debugging so a stalled call can still be named in logs.
export let lastHeartbeatDetails = '';

export const setHeartbeatDetails = (details: string) => {
  lastHeartbeatDetails = details;
};

export const withHeartbeat = async <T>(fn: () => Promise<T>): Promise<T> =>
  fn();
