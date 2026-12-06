import { createFileRoute } from "@tanstack/react-router";

import { HomeView } from "../components/HomeView";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { NoProjectsHero } from "../components/NoProjectsHero";
import { useAllEnvironmentShellsBootstrapped, useProjects } from "../state/entities";
import { useEnvironments } from "../state/environments";

function ChatIndexRouteView() {
  const { authGateState } = Route.useRouteContext();
  const { environments, isReady } = useEnvironments();

  if (authGateState.status === "hosted-static") {
    if (!isReady) return null;
    if (environments.length === 0) return <HostedEmptyState />;
  }

  return <HomeRouteLanding />;
}

function HomeRouteLanding() {
  const projects = useProjects();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const hasActiveProjects = projects.some((project) => project.archivedAt == null);

  if (hasActiveProjects) {
    return <HomeView />;
  }
  // A pending environment cannot prove the workspace is empty.
  return bootstrapped ? <NoProjectsHero /> : null;
}

export const Route = createFileRoute("/_chat/")({
  component: ChatIndexRouteView,
});
