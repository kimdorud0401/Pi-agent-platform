/**
 * The app's one state. starting -> ready -> stopping -> stopped; failed when the server did not come up
 * or the runner ended by itself. The window content, the close handler and the runner-exit handler all read it.
 * @typedef {"starting" | "ready" | "stopping" | "stopped" | "failed"} State
 * @typedef {"ready" | "timeout" | "runnerExit" | "close" | "stopped"} Event
 */
/** @type {Record<State, Partial<Record<Event, State>>>} */
const table = {
  starting: { ready: "ready", timeout: "failed", runnerExit: "failed", close: "stopping" },
  ready: { runnerExit: "failed", close: "stopping" },
  failed: { close: "stopping" },
  stopping: { stopped: "stopped" },
  stopped: {},
};

/** The state after `event`; an event that means nothing in `state` (a late runnerExit while stopping) leaves it. */
export const next = (/** @type {State} */ state, /** @type {Event} */ event) => table[state][event] ?? state;
