import { Skeleton } from "@nocoo/basalt/components/skeleton";

interface ChartCardSkeletonProps {
  /** Tailwind width class for the title bar (e.g. "w-24"). */
  titleWidth?: string;
  /** Tailwind height class(es) for the chart body (e.g. "h-50" or "h-60 md:h-70"). */
  chartHeight: string;
}

/**
 * Dashboard chart-card loading skeleton: title bar + full-width chart body
 * inside the standard `rounded-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-4 md:p-5` shell.
 *
 * Intentionally narrow — covers only "title + full-width chart" cards.
 * Donut cards, stat grids, hero composites, and any nested-grid composites
 * have their own shapes and stay inline.
 */
export function ChartCardSkeleton({ titleWidth = "w-24", chartHeight }: ChartCardSkeletonProps) {
  return (
    <div className="min-w-0 rounded-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-4 md:p-5">
      <Skeleton style={{ width: undefined }} className={`h-3 ${titleWidth} mb-4`} />
      <Skeleton style={{ width: undefined }} className={`${chartHeight} w-full`} />
    </div>
  );
}
