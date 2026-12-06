// Match the sidebar gap during a drag, before pointer-up commits its visibility.
export const COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS =
  "[[data-sidebar-state=collapsed]:not([data-sidebar-drag-state=expanded])_&]:pl-[var(--workspace-titlebar-content-left)] [[data-sidebar-drag-state=collapsed]_&]:pl-[var(--workspace-titlebar-content-left)] max-md:[[data-sidebar-state=expanded]_&]:pl-[var(--workspace-titlebar-content-left)] [[data-sidebar-drag-state]_&]:transition-none!";

export const WORKSPACE_TAB_CLASS =
  "group/tab relative isolate flex h-8 w-32 shrink-0 items-center gap-2 rounded-md px-2.5 text-[13px] font-medium text-muted-foreground hover:bg-foreground/6 hover:text-foreground data-[active-tab=true]:bg-foreground/12 data-[active-tab=true]:text-foreground sm:w-38";
