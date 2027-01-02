"use client";

import { Toaster } from "@nocoo/basalt/components/toast";
import { TooltipProvider } from "@nocoo/basalt/components/tooltip";
import { AccentProvider } from "@nocoo/basalt/providers/accent";
import { LinkProvider } from "@nocoo/basalt/providers/link";
import { ThemeProvider } from "@nocoo/basalt/providers/theme";
import NextLink from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { AuthProvider } from "@/components/auth-provider";
import { ChartAnimationProvider } from "@/components/chart-animation-provider";

/** Electric Violet — pew brand accent, locked as the default primary. */
const PEW_ACCENT = {
  primary: { light: "270 85% 52%", dark: "270 90% 65%" },
};

function AppLink({
  href,
  className,
  children,
  ...props
}: {
  href: string;
  className?: string;
  children?: ReactNode;
} & Omit<ComponentProps<"a">, "href">) {
  if (/^(https?:|mailto:|tel:)/.test(href)) {
    return (
      <a href={href} className={className} {...props}>
        {children}
      </a>
    );
  }
  return (
    <NextLink
      href={href}
      className={className}
      {...(props as Omit<ComponentProps<typeof NextLink>, "href">)}
    >
      {children}
    </NextLink>
  );
}

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider>
      <AccentProvider defaultAccent="primary" persist={false} paletteOverrides={PEW_ACCENT}>
        <LinkProvider render={AppLink}>
          <TooltipProvider delayDuration={0}>
            <ChartAnimationProvider>
              <AuthProvider>
                <Toaster />
                {children}
              </AuthProvider>
            </ChartAnimationProvider>
          </TooltipProvider>
        </LinkProvider>
      </AccentProvider>
    </ThemeProvider>
  );
}
