"use client";

import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { signIn } from "next-auth/react";
import { Suspense, useState } from "react";
import { Button } from "@nocoo/basalt/components/button";
import { Input } from "@nocoo/basalt/components/input";
import { LoadingScreen } from "@nocoo/basalt/components/loading-screen";
import { LoginBadge, LoginProviderButton, LoginScreen } from "@nocoo/basalt/components/login-badge";
import { Github } from "@/components/icons/github";
import { HeaderTooltip, HexlyLink } from "@/components/layout/hexly-link";
import { SiteFooter } from "@/components/layout/site-footer";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { chromeIconClassName } from "@/lib/ghost-icon";

function LoginContent() {
  const searchParams = useSearchParams();
  const error = searchParams.get("error");
  const rawCallback = searchParams.get("callbackUrl");
  const callbackUrl =
    rawCallback?.startsWith("/") && !rawCallback.startsWith("//") ? rawCallback : "/dashboard";

  const [inviteCode, setInviteCode] = useState("");
  const [inviteError, setInviteError] = useState("");
  const [verifying, setVerifying] = useState(false);

  const handleGoogleLogin = () => {
    signIn("google", { callbackUrl });
  };

  const handleInviteSubmit = async () => {
    setInviteError("");
    setVerifying(true);
    try {
      const res = await fetch("/api/auth/verify-invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: inviteCode.trim().toUpperCase() }),
      });
      const data = await res.json();
      if (res.ok && data.valid) {
        // Cookie is set by the server — now trigger Google sign-in
        signIn("google", { callbackUrl });
      } else {
        setInviteError(data.error ?? "Invalid or already used invite code");
      }
    } catch {
      setInviteError("Network error. Please try again.");
    } finally {
      setVerifying(false);
    }
  };

  const isInviteRequired = error === "InviteRequired";
  const badgeError =
    error && !isInviteRequired
      ? error === "AccessDenied"
        ? "Your account is not authorized to access this application."
        : "Sign in failed. Please try again."
      : isInviteRequired && inviteError
        ? inviteError
        : undefined;

  return (
    <LoginScreen
      actions={
        <>
          <HeaderTooltip label="GitHub repository">
            <Button variant="ghost" size="icon" className={chromeIconClassName} asChild>
              <a
                href="https://github.com/nocoo/pew"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="GitHub repository"
              >
                <Github aria-hidden="true" strokeWidth={1.5} />
              </a>
            </Button>
          </HeaderTooltip>
          <HexlyLink />
          <ThemeToggle />
        </>
      }
      footer={<SiteFooter />}
    >
      <LoginBadge
        brandName="pew"
        brandLogo={<Image src="/logo-80.png" alt="" width={16} height={16} aria-hidden="true" />}
        roleLabel="DEV"
        badgeId="ID PEW-001"
        mark={
          isInviteRequired ? null : (
            <Image
              src="/logo-80.png"
              alt="pew"
              width={80}
              height={80}
              className="size-16 object-contain"
            />
          )
        }
        title="Show your tokens"
        subtitle="Sign in to view your dashboard"
        error={badgeError}
        status="Secure Auth"
      >
        {isInviteRequired ? (
          <>
            <p className="text-center text-xs text-basalt-muted-foreground">
              An invite code is required to create your account.
            </p>
            <Input
              type="text"
              maxLength={8}
              placeholder="Enter invite code"
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
              onKeyDown={(e) => {
                if (e.key === "Enter" && inviteCode.trim().length > 0 && !verifying) {
                  handleInviteSubmit();
                }
              }}
              className="text-center font-mono tracking-widest placeholder:font-sans placeholder:tracking-normal"
            />
            <LoginProviderButton
              provider="google"
              variant="secondary"
              onClick={handleInviteSubmit}
              disabled={inviteCode.trim().length === 0 || verifying}
              loading={verifying}
            >
              {verifying ? "Verifying..." : "Verify & Sign In"}
            </LoginProviderButton>
          </>
        ) : (
          <LoginProviderButton provider="google" variant="secondary" onClick={handleGoogleLogin} />
        )}

        <p className="text-center text-[10px] leading-relaxed text-basalt-muted-foreground/60">
          By signing in you agree to our{" "}
          <Link
            href="/privacy"
            className="underline transition-colors hover:text-basalt-muted-foreground"
          >
            privacy policy
          </Link>
        </p>
      </LoginBadge>
    </LoginScreen>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <LoadingScreen
          label="Loading"
          mark={<Image src="/logo-80.png" alt="" width={32} height={32} />}
        />
      }
    >
      <LoginContent />
    </Suspense>
  );
}
