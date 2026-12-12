import {
  MAX_MODEL_LOADOUT_ENTRIES,
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
} from "@t3tools/contracts";
import type { ComposerHandleRef } from "../../composerHandleContext";
import type { BranchToolbarHandle } from "../BranchToolbar";
import { closeOpenPopups } from "../ui/open-popups";
import type { ChatComposerHandle } from "./ChatComposer";
import type { ChatShortcutCommands } from "./useChatShortcuts";

const openControl =
  (composerRef: ComposerHandleRef, control: Parameters<ChatComposerHandle["openControl"]>[0]) =>
  ({ event }: { readonly event: KeyboardEvent }) => {
    if (!event.repeat) composerRef.current?.openControl(control);
  };

/** Chords that open or step the composer's controls and its branch toolbar. Held keys do not repeat them. */
export function composerShortcutCommands(
  composerRef: ComposerHandleRef,
  branchToolbarRef: { readonly current: BranchToolbarHandle | null },
): ChatShortcutCommands {
  const loadoutJumpCommands: ChatShortcutCommands = Object.fromEntries(
    MODEL_PICKER_JUMP_KEYBINDING_COMMANDS.slice(0, MAX_MODEL_LOADOUT_ENTRIES).map(
      (command, index) => [
        command,
        ({ event }: { readonly event: KeyboardEvent }) => {
          if (event.repeat || !composerRef.current) return false;
          if (composerRef.current.isModelPickerOpen()) return false;
          return composerRef.current.selectLoadoutSlot(index);
        },
      ],
    ),
  );
  return {
    ...loadoutJumpCommands,
    "modelPicker.toggle": ({ event }) => {
      if (event.repeat || !composerRef.current) return;
      if (!composerRef.current.isModelPickerOpen()) closeOpenPopups();
      composerRef.current.toggleModelPicker();
    },
    "composer.focus": ({ event }) => {
      if (!composerRef.current) return false;
      if (!event.repeat) composerRef.current.focusAtEnd();
    },
    "composer.cycleEffort": ({ event }) => {
      if (!event.repeat) composerRef.current?.stepReasoningEffort(1);
    },
    "composer.toggleFast": ({ event }) => {
      if (!event.repeat) composerRef.current?.toggleFastMode();
    },
    "composer.increaseEffort": ({ event }) => {
      if (!event.repeat) composerRef.current?.stepReasoningEffort(1);
    },
    "composer.decreaseEffort": ({ event }) => {
      if (!event.repeat) composerRef.current?.stepReasoningEffort(-1);
    },
    "composer.host": openControl(composerRef, "composer.host"),
    "composer.effort": openControl(composerRef, "composer.effort"),
    "composer.mode": openControl(composerRef, "composer.mode"),
    "composer.workspace": openControl(composerRef, "composer.workspace"),
    "composer.branch": ({ event }) => {
      if (!event.repeat) branchToolbarRef.current?.openBranchPicker();
    },
    "composer.previousWorktree": ({ event }) => {
      if (!event.repeat) branchToolbarRef.current?.usePreviousWorktree();
    },
  } satisfies ChatShortcutCommands;
}
