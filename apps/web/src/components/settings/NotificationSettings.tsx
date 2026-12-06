import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_UNIFIED_SETTINGS,
  NotificationSoundId,
  type NotificationSoundId as NotificationSoundIdType,
} from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { Volume2Icon } from "lucide-react";
import { useEffect, useState } from "react";

import {
  hasDesktopNotifications,
  hasNotificationSound,
  NOTIFICATION_MODE_LABELS,
  NOTIFICATION_SOUND_GROUPS,
  NOTIFICATION_SOUND_LABELS,
  previewNotificationSound,
  stopNotificationSoundPreview,
  unlockNotificationAudio,
} from "../../threadNotifications";
import { Button } from "../ui/button";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const isNotificationSoundId = Schema.is(NotificationSoundId);

function NotificationSoundRow({
  searchId,
  description,
  value,
  defaultValue,
  ariaLabel,
  resetAriaLabel,
  previewAriaLabel,
  onChange,
}: {
  readonly searchId:
    | "notification-completion-sound"
    | "notification-input-sound"
    | "notification-error-sound";
  readonly description: string;
  readonly value: NotificationSoundIdType;
  readonly defaultValue: NotificationSoundIdType;
  readonly ariaLabel: string;
  readonly resetAriaLabel: string;
  readonly previewAriaLabel: string;
  readonly onChange: (next: NotificationSoundIdType) => void;
}) {
  const searchableSetting = useSearchableSetting();
  const m = useMessages();

  return (
    <SettingsRow
      {...searchableSetting(searchId)}
      description={description}
      resetAction={
        value !== defaultValue ? (
          <SettingResetButton
            ariaLabel={resetAriaLabel}
            onClick={() => {
              onChange(defaultValue);
              void previewNotificationSound(defaultValue);
            }}
          />
        ) : null
      }
      control={
        <div className="flex w-full items-center gap-1 sm:w-auto">
          <Select
            value={value}
            onValueChange={(next) => {
              if (!isNotificationSoundId(next)) return;
              onChange(next);
              void previewNotificationSound(next);
            }}
          >
            <SelectTrigger size="sm" className="w-full sm:w-48" aria-label={ariaLabel}>
              <SelectValue>{m(NOTIFICATION_SOUND_LABELS[value])}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false} className="max-h-72">
              <SelectItem hideIndicator value="none">
                {m(NOTIFICATION_SOUND_LABELS.none)}
              </SelectItem>
              {NOTIFICATION_SOUND_GROUPS.map((group) => (
                <SelectGroup key={group.id}>
                  <SelectGroupLabel>{m(group.label)}</SelectGroupLabel>
                  {group.options.map((option) => (
                    <SelectItem key={option.id} hideIndicator value={option.id}>
                      {m(option.label)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectPopup>
          </Select>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            disabled={value === "none"}
            aria-label={previewAriaLabel}
            title={previewAriaLabel}
            onClick={() => void previewNotificationSound(value)}
          >
            <Volume2Icon aria-hidden />
          </Button>
        </div>
      }
    />
  );
}

export function NotificationSettings() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const mode = useScopedSettings((settings) => settings.notificationMode);
  const completionSound = useScopedSettings((settings) => settings.notificationCompletionSound);
  const inputSound = useScopedSettings((settings) => settings.notificationInputSound);
  const errorSound = useScopedSettings((settings) => settings.notificationErrorSound);
  const updateSettings = useUpdateScopedSettings();
  const [permissionMessage, setPermissionMessage] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stop Web Audio preview playback when leaving notification settings.
  useEffect(() => stopNotificationSoundPreview, []);

  return (
    <>
      <SettingsRow
        {...searchableSetting("thread-notifications")}
        description={
          permissionMessage ??
          gt`System alerts when a thread finishes, fails, or needs input or approval. Applies to this device while T3 Code is open.`
        }
        control={
          <Select
            value={mode}
            disabled={requesting}
            onValueChange={async (value) => {
              if (
                value !== "off" &&
                value !== "notifications" &&
                value !== "sound" &&
                value !== "notifications-and-sound"
              )
                return;
              setPermissionMessage(null);
              if (hasNotificationSound(value)) {
                unlockNotificationAudio([completionSound, inputSound, errorSound]);
              }
              if (hasDesktopNotifications(value)) {
                if (typeof Notification === "undefined" || !window.isSecureContext) {
                  setPermissionMessage(
                    gt`Notifications need a supported browser over HTTPS, or the desktop app. Sound only is still available.`,
                  );
                  return;
                }
                setRequesting(true);
                const permission = await settlePromise(() => Notification.requestPermission());
                setRequesting(false);
                if (permission._tag === "Failure") {
                  setPermissionMessage(
                    gt`Notifications are unavailable in this browser. Sound only is still available.`,
                  );
                  return;
                }
                if (permission.value !== "granted") {
                  setPermissionMessage(
                    gt`Allow notifications in your browser or system settings, then choose this option again. Sound only is still available.`,
                  );
                  return;
                }
              }
              updateSettings({ notificationMode: value });
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full sm:w-56"
              aria-label={gt`Thread notifications`}
            >
              <SelectValue>{m(NOTIFICATION_MODE_LABELS[mode])}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {Object.entries(NOTIFICATION_MODE_LABELS).map(([value, label]) => (
                <SelectItem key={value} hideIndicator value={value}>
                  {m(label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {hasNotificationSound(mode) ? (
        <>
          <NotificationSoundRow
            searchId="notification-completion-sound"
            description={gt`Chime played when a thread or review guide finishes.`}
            value={completionSound}
            defaultValue={DEFAULT_UNIFIED_SETTINGS.notificationCompletionSound}
            ariaLabel={gt`Completion sound`}
            resetAriaLabel={gt`Reset completion sound to default`}
            previewAriaLabel={gt`Preview completion sound`}
            onChange={(next) => updateSettings({ notificationCompletionSound: next })}
          />
          <NotificationSoundRow
            searchId="notification-input-sound"
            description={gt`Chime played when a thread needs input, approval, or hits a usage limit.`}
            value={inputSound}
            defaultValue={DEFAULT_UNIFIED_SETTINGS.notificationInputSound}
            ariaLabel={gt`Input and approval sound`}
            resetAriaLabel={gt`Reset input and approval sound to default`}
            previewAriaLabel={gt`Preview input and approval sound`}
            onChange={(next) => updateSettings({ notificationInputSound: next })}
          />
          <NotificationSoundRow
            searchId="notification-error-sound"
            description={gt`Chime played when a thread or review guide fails.`}
            value={errorSound}
            defaultValue={DEFAULT_UNIFIED_SETTINGS.notificationErrorSound}
            ariaLabel={gt`Error sound`}
            resetAriaLabel={gt`Reset error sound to default`}
            previewAriaLabel={gt`Preview error sound`}
            onChange={(next) => updateSettings({ notificationErrorSound: next })}
          />
        </>
      ) : null}
    </>
  );
}
