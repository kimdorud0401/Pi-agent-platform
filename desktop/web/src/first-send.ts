// The first message of the empty chat is sent by itself after the history read, but only if the input still holds it.
export const firstAction = (m: string, current: string): "send" | "drop" => (current === m ? "send" : "drop");
// A draft left in the box wins over the starter text (the user may have come back to the session).
export const firstInput = (draft: string, first: string | undefined): string => draft || (first ?? "");
// Synchronous guard against a second send in the same tick (state updates like `busy` are batched).
export const sendLock = () => { let on = false; return { enter: () => (on ? false : (on = true)), leave: () => { on = false; } }; };
