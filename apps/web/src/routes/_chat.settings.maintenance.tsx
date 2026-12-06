import { createFileRoute } from "@tanstack/react-router";
import { MaintenanceSettingsPanel } from "../components/settings/MaintenanceSettingsPanel";

export const Route = createFileRoute("/_chat/settings/maintenance")({
  component: MaintenanceSettingsPanel,
});
