import { SettingsGroup } from "./SettingsGroup";
import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { cn } from "~/lib/utils";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { useSettingsSearchTarget, useSettingsSearchTargetId } from "./settingsLayout";

export function FoldedSettingsSection({
  id,
  targetIds,
  title,
  summary,
  control,
  headerPlacement = "inside",
  variant = "grouped",
  collapsedContent,
  children,
}: {
  readonly id: string;
  readonly targetIds?: ReadonlyArray<string>;
  readonly title: ReactNode;
  readonly summary?: string | null;
  readonly control?: ReactNode;
  readonly headerPlacement?: "inside" | "outside";
  readonly variant?: "grouped" | "flat";
  /** Shown under the header only while folded. */
  readonly collapsedContent?: ReactNode;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const searchTargetId = useSettingsSearchTargetId();
  const targetRef = useSettingsSearchTarget<HTMLElement>(id);
  const matchesTarget =
    searchTargetId !== null &&
    (searchTargetId === id || (targetIds?.includes(searchTargetId) ?? false));
  // A search jump lands inside the fold, so open it before the scroll runs.
  const [openedForTarget, setOpenedForTarget] = useState<string | null>(null);
  if (matchesTarget && openedForTarget !== searchTargetId) {
    setOpenedForTarget(searchTargetId);
    if (!open) setOpen(true);
  }

  if (headerPlacement === "outside") {
    return (
      <section id={id} ref={targetRef} tabIndex={-1} className="outline-none">
        <Collapsible open={open} onOpenChange={setOpen}>
          <div className="space-y-2">
            <div
              data-settings-scroll-target
              className="flex min-h-6 items-center justify-between gap-4 px-0.5"
            >
              <h2>
                <CollapsibleTrigger className="flex min-h-6 cursor-pointer items-center gap-1.5 rounded-md text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                  <ChevronRightIcon
                    aria-hidden
                    className={cn(
                      "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                      open && "rotate-90",
                    )}
                  />
                  {title}
                </CollapsibleTrigger>
              </h2>
              {control}
            </div>
            <CollapsiblePanel>
              <SettingsGroup>{children}</SettingsGroup>
            </CollapsiblePanel>
          </div>
        </Collapsible>
      </section>
    );
  }

  const isFlat = variant === "flat";

  return (
    <section id={id} ref={targetRef} tabIndex={-1} className="outline-none">
      <Collapsible
        open={open}
        onOpenChange={setOpen}
        render={isFlat ? undefined : <SettingsGroup divided={false} />}
      >
        {/* On a narrow screen the controls drop below the title instead of covering it. */}
        <div
          className={cn(
            "flex flex-wrap items-center gap-x-4 px-4 transition-colors hover:bg-muted/25",
            !isFlat && (open || collapsedContent ? "rounded-t-xl" : "rounded-xl"),
          )}
        >
          <CollapsibleTrigger className="group/fold-trigger flex min-h-12 min-w-0 flex-1 basis-40 cursor-pointer items-center gap-2 rounded-md py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-[transform,color] duration-150 group-hover/fold-trigger:text-foreground motion-reduce:transition-none",
                open && "rotate-90",
              )}
            />
            <span className="shrink-0 text-sm font-medium text-foreground">{title}</span>
            {summary ? (
              <span className="ms-auto min-w-0 truncate text-xs text-muted-foreground">
                {summary}
              </span>
            ) : null}
          </CollapsibleTrigger>
          {control ? (
            <div className="ms-auto flex max-w-full items-center py-1.5">{control}</div>
          ) : null}
        </div>
        {!open && collapsedContent ? (
          <div className="border-t border-border/55 empty:hidden">{collapsedContent}</div>
        ) : null}
        <CollapsiblePanel>
          <div
            className={cn(
              "border-t border-border/55 *:not-first:border-t *:not-first:border-border/55",
              isFlat && "bg-muted/15 [&>[data-slot=settings-row]]:rounded-none",
            )}
          >
            {children}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </section>
  );
}
