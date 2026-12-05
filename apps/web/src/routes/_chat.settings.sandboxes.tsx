import { createFileRoute } from "@tanstack/react-router";
import { CloudSandboxesSettings } from "../components/settings/CloudSandboxesSettings";

function SettingsSandboxesRoute() {
  return <CloudSandboxesSettings />;
}

export const Route = createFileRoute("/_chat/settings/sandboxes")({
  component: SettingsSandboxesRoute,
});
