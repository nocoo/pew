"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "@nocoo/basalt/icons";
import { Button } from "@nocoo/basalt/components/button";
import { LayerCard } from "@nocoo/basalt/components/layer-card";
import { Input } from "@nocoo/basalt/components/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableSortableHeader,
} from "@nocoo/basalt/components/table";
import { InfoTooltip } from "@/components/info-tooltip";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nocoo/basalt/components/select";
import { cn } from "@/lib/utils";
import type { DynamicPricingEntryDto } from "@/lib/rpc-types";
import {
  sortEntries,
  filterEntries,
  filterByFacets,
  originChipClass,
  formatPrice,
  formatContext,
  providerIconPath,
  OPENROUTER_FALLBACK_ICON,
  type SortKey,
  type SortDirection,
} from "./pricing-table-helpers";

interface Props {
  entries: DynamicPricingEntryDto[];
}

const PAGE_SIZE = 50;

const COLUMNS: { key: SortKey; label: string; numeric?: boolean }[] = [
  { key: "model", label: "Model" },
  { key: "provider", label: "Provider" },
  { key: "displayName", label: "Display name" },
  { key: "inputPerMillion", label: "Input", numeric: true },
  { key: "outputPerMillion", label: "Output", numeric: true },
  { key: "cachedPerMillion", label: "Cache read", numeric: true },
  { key: "cacheWritePerMillion", label: "Cache write", numeric: true },
  { key: "cacheWrite1hPerMillion", label: "Write (1h)", numeric: true },
  { key: "contextWindow", label: "Context", numeric: true },
  { key: "origin", label: "Origin" },
  { key: "updatedAt", label: "Updated" },
];

const KNOWN_ORIGINS = ["baseline", "openrouter", "models.dev"] as const;

export function PricingTable({ entries }: Props) {
  const [filter, setFilter] = useState("");
  const [provider, setProvider] = useState("");
  const [origin, setOrigin] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("provider");
  const [sortDir, setSortDir] = useState<SortDirection>("asc");
  const [page, setPage] = useState(0);

  const providers = useMemo(() => {
    const set = new Set<string>();
    for (const e of entries) {
      if (e.provider) set.add(e.provider);
    }
    return Array.from(set).sort();
  }, [entries]);

  const visible = useMemo(() => {
    const faceted = filterByFacets(entries, {
      provider: provider || undefined,
      origin: origin || undefined,
    });
    return sortEntries(filterEntries(faceted, filter), sortKey, sortDir);
  }, [entries, filter, provider, origin, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const paged = visible.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);
  const rangeStart = visible.length === 0 ? 0 : safePage * PAGE_SIZE + 1;
  const rangeEnd = Math.min((safePage + 1) * PAGE_SIZE, visible.length);

  const resetPage = () => setPage(0);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
    resetPage();
  };

  if (entries.length === 0) {
    return (
      <LayerCard>
        <LayerCard.Empty title="No pricing data available" description="Try refreshing the page." />
      </LayerCard>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 items-center">
        <Input
          type="search"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            resetPage();
          }}
          placeholder="Filter by model, display name, or provider…"
          className="w-full max-w-sm"
        />
        <Select
          value={provider === "" ? "__all__" : provider}
          onValueChange={(next) => {
            setProvider(next === "__all__" ? "" : next);
            resetPage();
          }}
        >
          <SelectTrigger size="sm" aria-label="Provider" className="w-40">
            <SelectValue placeholder="Provider" />
          </SelectTrigger>
          <SelectContent className="max-h-[min(24rem,var(--radix-select-content-available-height))] overflow-y-auto">
            <SelectItem value="__all__">All providers</SelectItem>
            {providers.map((p) => (
              <SelectItem key={p} value={p}>
                {p}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={origin === "" ? "__all__" : origin}
          onValueChange={(next) => {
            setOrigin(next === "__all__" ? "" : next);
            resetPage();
          }}
        >
          <SelectTrigger size="sm" aria-label="Origin" className="w-36">
            <SelectValue placeholder="Origin" />
          </SelectTrigger>
          <SelectContent className="max-h-[min(24rem,var(--radix-select-content-available-height))] overflow-y-auto">
            <SelectItem value="__all__">All origins</SelectItem>
            {KNOWN_ORIGINS.map((o) => (
              <SelectItem key={o} value={o}>
                {o}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <LayerCard
        padding="none"
        data-basalt-table-container
        data-edge="attached"
        className="overflow-x-auto"
      >
        <Table>
          <TableHeader>
            <TableRow>
              {COLUMNS.map((col) => {
                const isActive = sortKey === col.key;
                const ariaSort = isActive
                  ? sortDir === "asc"
                    ? "ascending"
                    : "descending"
                  : "none";
                return (
                  <TableHead
                    key={col.key}
                    aria-sort={ariaSort}
                    textAlign={col.numeric ? "end" : "start"}
                  >
                    <TableSortableHeader
                      textAlign={col.numeric ? "end" : "start"}
                      {...(isActive ? { sorted: sortDir } : {})}
                      onClick={() => toggleSort(col.key)}
                    >
                      {col.label}
                    </TableSortableHeader>
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {paged.map((e) => (
              <TableRow key={`${e.provider}/${e.model}`}>
                <TableCell
                  className="text-sm font-mono text-basalt-foreground"
                  title={e.aliases?.join(", ")}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span>{e.model}</span>
                    {e.contextTiers?.length || Object.keys(e.routePrices ?? {}).length > 0 ? (
                      <InfoTooltip label={`Additional prices for ${e.model}`}>
                        <p>Prices vary with provider and input length.</p>
                        {e.contextTiers?.map((t) => (
                          <p key={t.minInputTokens}>
                            {`Input ≥ ${t.minInputTokens.toLocaleString()}: input ${formatPrice(t.inputPerMillion)}, output ${formatPrice(t.outputPerMillion)}, read ${formatPrice(t.cachedPerMillion)}, write ${formatPrice(t.cacheWritePerMillion ?? null)}, write 1h ${formatPrice(t.cacheWrite1hPerMillion ?? null)}`}
                          </p>
                        ))}
                        {Object.entries(e.routePrices ?? {}).map(([route, p]) => (
                          <div key={route}>
                            <p>{`${route}: input ${formatPrice(p.inputPerMillion)}, output ${formatPrice(p.outputPerMillion)}, read ${formatPrice(p.cachedPerMillion)}, write ${formatPrice(p.cacheWritePerMillion ?? null)}, write 1h ${formatPrice(p.cacheWrite1hPerMillion ?? null)}`}</p>
                            {p.contextTiers?.map((t) => (
                              <p
                                key={t.minInputTokens}
                              >{`${route}, input ≥ ${t.minInputTokens.toLocaleString()}: input ${formatPrice(t.inputPerMillion)}, output ${formatPrice(t.outputPerMillion)}, read ${formatPrice(t.cachedPerMillion)}, write ${formatPrice(t.cacheWritePerMillion ?? null)}`}</p>
                            ))}
                          </div>
                        ))}
                      </InfoTooltip>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell className="text-sm">
                  <span className="inline-flex items-center gap-2">
                    {(() => {
                      const icon =
                        providerIconPath(e.provider) ??
                        (e.origin === "openrouter" ? OPENROUTER_FALLBACK_ICON : null);
                      return icon ? (
                        // biome-ignore lint/performance/noImgElement: user-supplied image URL, not amenable to next/image domain allowlist
                        <img
                          src={icon.src}
                          alt=""
                          className={cn("h-3.5 w-3.5 shrink-0", icon.invert && "dark:invert")}
                        />
                      ) : null;
                    })()}
                    {e.provider ?? "—"}
                  </span>
                </TableCell>
                <TableCell className="text-sm text-basalt-muted-foreground">
                  {e.displayName ?? "—"}
                </TableCell>
                <TableCell textAlign="end" className="text-sm">
                  {formatPrice(e.inputPerMillion)}
                </TableCell>
                <TableCell textAlign="end" className="text-sm">
                  {formatPrice(e.outputPerMillion)}
                </TableCell>
                <TableCell textAlign="end" className="text-sm">
                  {formatPrice(e.cachedPerMillion)}
                </TableCell>
                <TableCell textAlign="end" className="text-sm">
                  {formatPrice(e.cacheWritePerMillion ?? null)}
                </TableCell>
                <TableCell textAlign="end" className="text-sm">
                  {formatPrice(e.cacheWrite1hPerMillion ?? null)}
                </TableCell>
                <TableCell textAlign="end" className="text-sm">
                  {formatContext(e.contextWindow)}
                </TableCell>
                <TableCell>
                  <span
                    className={cn(
                      "rounded-full px-2 py-1 text-basalt-xs font-medium",
                      originChipClass(e.origin),
                    )}
                  >
                    {e.origin}
                  </span>
                </TableCell>
                <TableCell
                  className="text-xs text-basalt-muted-foreground whitespace-nowrap"
                  title={e.updatedAt}
                >
                  {e.updatedAt.slice(0, 10)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </LayerCard>

      <div className="flex items-center justify-between text-xs text-basalt-muted-foreground">
        <span>
          Showing {rangeStart}–{rangeEnd} of {visible.length} models
        </span>
        {totalPages > 1 && (
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={safePage === 0}
              aria-label="Previous page"
            >
              <ChevronLeft strokeWidth={1.5} />
            </Button>
            <span className="px-2">
              {safePage + 1} / {totalPages}
            </span>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              disabled={safePage >= totalPages - 1}
              aria-label="Next page"
            >
              <ChevronRight strokeWidth={1.5} />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
