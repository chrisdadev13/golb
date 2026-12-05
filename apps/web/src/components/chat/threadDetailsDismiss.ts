import { createContext, use } from "react";

export const ThreadDetailsDismissContext = createContext<(() => void) | null>(null);

export function useDismissThreadDetailsPanel(): (() => void) | null {
  return use(ThreadDetailsDismissContext);
}
