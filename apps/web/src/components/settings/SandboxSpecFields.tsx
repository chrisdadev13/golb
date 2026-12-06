import {
  DEFAULT_SANDBOX_IDLE_SLEEP_MINUTES,
  DEFAULT_SANDBOX_MAX_LIFETIME_MINUTES,
  DEFAULT_SANDBOX_SPEC,
  SANDBOX_PRESETS,
  resolveSandboxSpec,
  type SandboxPresetId,
  type SandboxSpec,
} from "@t3tools/contracts";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";

const PRESET_ORDER: ReadonlyArray<SandboxPresetId> = ["small", "medium", "large", "xl", "custom"];

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function SandboxSpecFields(props: {
  spec: SandboxSpec;
  onChange: (next: SandboxSpec) => void;
  defaultAdvancedOpen?: boolean;
  compact?: boolean;
}) {
  const gt = useGT();
  const [advancedOpen, setAdvancedOpen] = useState(
    props.defaultAdvancedOpen ?? props.spec.preset === "custom",
  );
  const resolved = resolveSandboxSpec(props.spec);

  const presetLabel = (preset: SandboxPresetId): string => {
    switch (preset) {
      case "small":
        return gt`Small (2 vCPU · 4 GB)`;
      case "medium":
        return gt`Medium (4 vCPU · 8 GB)`;
      case "large":
        return gt`Large (8 vCPU · 16 GB)`;
      case "xl":
        return gt`XL (16 vCPU · 32 GB)`;
      case "custom":
        return gt`Custom specs`;
    }
  };

  const presetItems = PRESET_ORDER.map((preset) => ({
    value: preset,
    label: presetLabel(preset),
  }));

  const handlePresetChange = (value: string | null) => {
    if (!value) return;
    const preset = value as SandboxPresetId;
    if (preset === "custom") {
      setAdvancedOpen(true);
      props.onChange({
        ...props.spec,
        preset: "custom",
        vcpus: resolved.vcpus,
        memoryMb: resolved.memoryMb,
        diskGb: resolved.diskGb,
      });
      return;
    }
    const presetValues = SANDBOX_PRESETS[preset];
    props.onChange({
      ...props.spec,
      preset,
      vcpus: presetValues.vcpus,
      memoryMb: presetValues.memoryMb,
      diskGb: presetValues.diskGb,
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <span className="font-medium text-xs text-muted-foreground">
          <T>Machine size</T>
        </span>
        <Select value={resolved.preset} onValueChange={handlePresetChange} items={presetItems}>
          <SelectTrigger size={props.compact ? "sm" : "default"}>
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {presetItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>

      <div>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => setAdvancedOpen((open) => !open)}
        >
          {advancedOpen ? (
            <ChevronDownIcon className="size-3.5" />
          ) : (
            <ChevronRightIcon className="size-3.5" />
          )}
          <T>Advanced specs</T>
        </Button>
      </div>

      {advancedOpen ? (
        <div className="flex flex-col gap-3 rounded-lg border border-border/70 bg-muted/25 p-3">
          <div className="grid grid-cols-3 gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">
                <T>vCPUs</T>
              </span>
              <Input
                size="sm"
                type="number"
                min={1}
                max={64}
                value={String(resolved.vcpus)}
                onChange={(event) =>
                  props.onChange({
                    ...props.spec,
                    preset: "custom",
                    vcpus: clampInt(event.target.value, 1, 64, resolved.vcpus),
                  })
                }
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">
                <T>RAM (MB)</T>
              </span>
              <Input
                size="sm"
                type="number"
                min={512}
                max={262144}
                step={512}
                value={String(resolved.memoryMb)}
                onChange={(event) =>
                  props.onChange({
                    ...props.spec,
                    preset: "custom",
                    memoryMb: clampInt(event.target.value, 512, 262144, resolved.memoryMb),
                  })
                }
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">
                <T>Disk (GB)</T>
              </span>
              <Input
                size="sm"
                type="number"
                min={5}
                max={2048}
                value={String(resolved.diskGb)}
                onChange={(event) =>
                  props.onChange({
                    ...props.spec,
                    preset: "custom",
                    diskGb: clampInt(event.target.value, 5, 2048, resolved.diskGb),
                  })
                }
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">
                <T>Region (optional)</T>
              </span>
              <Input
                size="sm"
                placeholder={gt`Provider default`}
                value={props.spec.region ?? ""}
                onChange={(event) => {
                  const trimmed = event.target.value.trim();
                  const { region: _omit, ...rest } = props.spec;
                  props.onChange(trimmed ? { ...rest, region: trimmed } : rest);
                }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">
                <T>Base snapshot ID (optional)</T>
              </span>
              <Input
                size="sm"
                placeholder={gt`Fresh image`}
                value={props.spec.snapshotId ?? ""}
                onChange={(event) => {
                  const trimmed = event.target.value.trim();
                  const { snapshotId: _omit, ...rest } = props.spec;
                  props.onChange(trimmed ? { ...rest, snapshotId: trimmed } : rest);
                }}
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">
                <T>Idle sleep (min)</T>
              </span>
              <Input
                size="sm"
                type="number"
                min={1}
                max={1440}
                value={String(resolved.idleSleepMinutes)}
                onChange={(event) =>
                  props.onChange({
                    ...props.spec,
                    idleSleepMinutes: clampInt(
                      event.target.value,
                      1,
                      1440,
                      DEFAULT_SANDBOX_SPEC.idleSleepMinutes ?? DEFAULT_SANDBOX_IDLE_SLEEP_MINUTES,
                    ),
                  })
                }
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">
                <T>Max lifetime (min)</T>
              </span>
              <Input
                size="sm"
                type="number"
                min={5}
                max={10080}
                value={String(resolved.maxLifetimeMinutes)}
                onChange={(event) =>
                  props.onChange({
                    ...props.spec,
                    maxLifetimeMinutes: clampInt(
                      event.target.value,
                      5,
                      10080,
                      DEFAULT_SANDBOX_SPEC.maxLifetimeMinutes ??
                        DEFAULT_SANDBOX_MAX_LIFETIME_MINUTES,
                    ),
                  })
                }
              />
            </label>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-col">
              <span className="text-xs font-medium">
                <T>Persistent disk snapshot</T>
              </span>
              <span className="text-xs text-muted-foreground">
                <T>Save filesystem state on sleep so the machine can resume quickly.</T>
              </span>
            </div>
            <Switch
              checked={resolved.persistent}
              onCheckedChange={(checked) => props.onChange({ ...props.spec, persistent: checked })}
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-col">
              <span className="text-xs font-medium">
                <T>Destroy when thread settles</T>
              </span>
              <span className="text-xs text-muted-foreground">
                <T>Automatically tear down the cloud machine once its thread is settled.</T>
              </span>
            </div>
            <Switch
              checked={resolved.destroyOnSettle}
              onCheckedChange={(checked) =>
                props.onChange({ ...props.spec, destroyOnSettle: checked })
              }
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
