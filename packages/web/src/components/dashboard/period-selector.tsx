"use client";

import { SegmentControl } from "@nocoo/basalt/components/segment-control";
import { PERIOD_OPTIONS, type Period } from "@/lib/date-helpers";

export { periodToDateRange, periodLabel } from "@/lib/date-helpers";
export type { Period } from "@/lib/date-helpers";

interface PeriodSelectorProps {
  value: Period;
  onChange: (p: Period) => void;
  options?: typeof PERIOD_OPTIONS;
}

export function PeriodSelector({ value, onChange, options = PERIOD_OPTIONS }: PeriodSelectorProps) {
  return (
    <SegmentControl
      aria-label="Time period"
      value={value}
      onValueChange={(next) => onChange(next as Period)}
      options={options.map((opt) => ({ value: opt.value, label: opt.label }))}
    />
  );
}
