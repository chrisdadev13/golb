import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useMessages } from "gt-react";
import { CloudIcon } from "lucide-react";

import { cloudLaunchShortStatus } from "~/components/chat/CloudLaunchCard";
import { Spinner } from "~/components/ui/spinner";
import { useNowSecond } from "~/hooks/useNowSecond";
import { cn } from "~/lib/utils";
import type { CloudLaunchProgress } from "~/state/sandbox";

function CloudLaunchElapsed({ startedAt }: { readonly startedAt: string }) {
  const m = useMessages();
  const now = useNowSecond();
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return null;
  return <>{formatDuration(Math.max(0, now - start), m)}</>;
}

export function SidebarCloudLaunchRow({
  launch,
  active,
  onSelect,
}: {
  readonly launch: CloudLaunchProgress;
  readonly active: boolean;
  readonly onSelect: () => void;
}) {
  const m = useMessages();
  const statusLabel = cloudLaunchShortStatus(launch, m);

  return (
    <div className="px-2 py-0.5">
      <button
        type="button"
        onClick={onSelect}
        className={cn(
          "flex w-full min-w-0 cursor-pointer flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
          active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex shrink-0 text-primary">
            <Spinner size="xs" />
          </span>
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
            {launch.title}
          </span>
        </div>
        <div className="flex min-w-0 items-center justify-between gap-2 pl-5 text-2xs text-muted-foreground tabular-nums">
          <span className="flex min-w-0 items-center gap-1.5 truncate">
            <span className="truncate font-medium text-foreground/75">{statusLabel}</span>
            <span className="shrink-0">
              <CloudLaunchElapsed startedAt={launch.startedAt} />
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1 truncate">
            <span className="max-w-20 truncate">{launch.projectTitle}</span>
            <CloudIcon aria-hidden className="size-3 shrink-0" />
          </span>
        </div>
      </button>
    </div>
  );
}
