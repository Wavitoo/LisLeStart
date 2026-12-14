import type { SyncStatus } from "@lislestart/shared";
import { Chip } from "@/components/ui/chip";

const SYNC: Record<
  SyncStatus,
  { label: string; variant: "success" | "neutral" | "alert"; icon: string }
> = {
  ok: { label: "À jour", variant: "success", icon: "✓" },
  syncing: { label: "Synchro en cours", variant: "neutral", icon: "↻" },
  error: { label: "Source injoignable", variant: "alert", icon: "⚠" },
};

/** État de synchronisation d'un import start.gg : icône + mot. */
export function SyncChip({ status }: { status: SyncStatus }) {
  const { label, variant, icon } = SYNC[status];
  return (
    <Chip variant={variant} icon={icon}>
      {label}
    </Chip>
  );
}
