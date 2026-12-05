import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useMatches } from "@tanstack/react-router";
import { useState } from "react";

import {
  getAppModalReturnThreadTarget,
  isAppModalPage,
  isSettingsPage,
} from "../components/sidebar/mainAppLocation";
import type { ThreadRouteTarget } from "../threadRoutes";
import { useThreadRouteTarget } from "./useThreadRouteTarget";

function threadRouteTargetKey(target: ThreadRouteTarget | null) {
  if (!target) return null;
  return target.kind === "server" ? scopedThreadKey(target.threadRef) : target.draftId;
}

/** Settings and Usage render over the thread that opened them; that thread stays the shown one. */
export function useShownThreadRouteTarget() {
  const routeTarget = useThreadRouteTarget();
  // Read matches, not location, so this agrees with the params useThreadRouteTarget reads.
  const modalOpen = useMatches({
    select: (matches) => matches.some((match) => isAppModalPage(match.pathname)),
  });
  const settingsOpen = useMatches({
    select: (matches) => matches.some((match) => isSettingsPage(match.pathname)),
  });
  const overlayOpen = modalOpen || settingsOpen;
  const [backgroundTarget, setBackgroundTarget] = useState(() =>
    overlayOpen ? getAppModalReturnThreadTarget() : routeTarget,
  );
  if (
    !overlayOpen &&
    threadRouteTargetKey(backgroundTarget) !== threadRouteTargetKey(routeTarget)
  ) {
    setBackgroundTarget(routeTarget);
  }
  return { shownTarget: overlayOpen ? backgroundTarget : routeTarget, modalOpen, settingsOpen };
}
