import { createFileRoute } from "@tanstack/react-router";
import { ModelLoadoutSettingsPanel } from "../components/settings/ModelLoadoutSettingsPanel";

export const Route = createFileRoute("/_chat/settings/models")({
  component: ModelLoadoutSettingsPanel,
});
