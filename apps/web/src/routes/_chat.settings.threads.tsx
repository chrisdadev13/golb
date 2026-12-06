import { createFileRoute } from "@tanstack/react-router";
import { ThreadsSettingsPanel } from "../components/settings/ThreadsSettingsPanel";

export const Route = createFileRoute("/_chat/settings/threads")({
  component: ThreadsSettingsPanel,
});
