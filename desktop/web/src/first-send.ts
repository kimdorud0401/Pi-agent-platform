// The first message of the empty chat is sent by itself after the history read, but only if the input still holds it.
export const firstAction = (m: string, current: string): "send" | "drop" => (current === m ? "send" : "drop");
// A draft left in the box wins over the starter text (the user may have come back to the session).
export const firstInput = (draft: string, first: string | undefined): string => draft || (first ?? "");
// Synchronous guard against a second send in the same tick (state updates like `busy` are batched).
export const sendLock = () => { let on = false; return { enter: () => (on ? false : (on = true)), leave: () => { on = false; } }; };
// A send from the moment it shows (busy) until its POST goes out. A stop pressed meanwhile cancels it here: nothing reached the
// server, so there is no turn to stop there, and the message must not go out after the lookups it waits for.
export const presend = () => {
  let s: "idle" | "before" | "cancelled" = "idle";
  return {
    begin: () => { s = "before"; },
    cancel: (): boolean => (s === "before" ? ((s = "cancelled"), true) : false), // true: stopped before it was sent
    go: (): boolean => { const ok = s === "before"; s = "idle"; return ok; }, // false: cancelled, do not send
    end: () => { s = "idle"; },
  };
};
