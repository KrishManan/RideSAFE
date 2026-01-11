// providers/crashActionBridge.ts
type CrashActionHandler = (actionId: "OK" | "HELP" | "open") => void;

let handler: CrashActionHandler | null = null;

export function setCrashActionHandler(h: CrashActionHandler | null) {
  handler = h;
}

export function crashActionFromNotification(id: any) {
  if (id === "OK" || id === "HELP" || id === "open") handler?.(id);
}