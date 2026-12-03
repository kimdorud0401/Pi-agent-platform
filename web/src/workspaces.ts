import { joinUnder } from "./extra-paths.ts";

// An empty sub path sends the root as given: joinUnder would turn "D:\\" into "D:" and "/" into "".
export const workspacePath = (root: string, sub: string): string | null => (sub.trim() ? joinUnder(root, sub.trim()) : root);
