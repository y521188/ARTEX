"use client";

import type { ReactNode } from "react";
import * as React from "react";
import { usePathname } from "next/navigation";

import { AppSidebar } from "@/app/(main)/_components/sidebar/app-sidebar";
import { FirstRunKeyDialog } from "@/components/first-run-key-dialog";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { api } from "@/lib/api";
import { auth } from "@/lib/auth";
import { getClientCookie } from "@/lib/cookie.client";
import {
  SIDEBAR_COLLAPSIBLE_VALUES,
  SIDEBAR_VARIANT_VALUES,
  type SidebarCollapsible,
  type SidebarVariant,
} from "@/lib/preferences/layout";
import { PREFERENCE_DEFAULTS } from "@/lib/preferences/preferences-config";
import { cn } from "@/lib/utils";

import { MainContent } from "./_components/main-content";

// Reads a layout-critical preference from the browser cookie (falls back to the
// default during static-export prerender where document is unavailable). Kept
// fully client-side so the app can be statically exported — no Server Actions /
// next/headers.
function readPref<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  if (typeof document === "undefined") return fallback;
  const value = getClientCookie(key);
  return value && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

export default function Layout({ children }: Readonly<{ children: ReactNode }>) {
  const pathname = usePathname();
  // The chat workspace is a multi-pane surface (conversation list + thread +
  // docked browser) that must sit flush against the sidebar and the viewport.
  // The centered content preference would wrap it in max-w-screen-2xl and leave
  // dead gutters on both sides, so /chat always spans the available width.
  const flushContent = (pathname ?? "").replace(/\/+$/, "") === "/chat";
  // Client-side auth gate — replaces the Next proxy/middleware that static export
  // disables. No token → bounce to /login; render nothing until confirmed so no
  // protected UI (or its API calls) flashes for a logged-out visitor.
  const [authed, setAuthed] = React.useState(false);
  React.useEffect(() => {
    if (auth.getToken()) {
      setAuthed(true);
      return;
    }
    // A loopback-only instance identifies the operator by the OS account that
    // runs the server, so sign in silently and stay on the page that was opened
    // (the desktop launcher's /dashboard) instead of bouncing through /login.
    let cancelled = false;
    api
      .authStatus()
      .then(async ({ local }) => {
        if (!local) {
          auth.clearToken();
          window.location.href = "/login";
          return;
        }
        const { token } = await api.localLogin();
        if (cancelled) return;
        auth.setToken(token);
        setAuthed(true);
      })
      .catch(() => {
        auth.clearToken();
        window.location.href = "/login";
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const defaultOpen = typeof document === "undefined" ? true : getClientCookie("sidebar_state") !== "false";
  const variant = readPref<SidebarVariant>(
    "sidebar_variant",
    SIDEBAR_VARIANT_VALUES,
    PREFERENCE_DEFAULTS.sidebar_variant,
  );
  const collapsible = readPref<SidebarCollapsible>(
    "sidebar_collapsible",
    SIDEBAR_COLLAPSIBLE_VALUES,
    PREFERENCE_DEFAULTS.sidebar_collapsible,
  );

  if (!authed) return null;

  return (
    <SidebarProvider
      defaultOpen={defaultOpen}
      style={
        {
          "--sidebar-width": "calc(var(--spacing) * 68)",
        } as React.CSSProperties
      }
    >
      <AppSidebar variant={variant} collapsible={collapsible} />
      <SidebarInset
        className={cn(
          !flushContent && [
            "[html[data-content-layout=centered]_&>*]:mx-auto",
            "[html[data-content-layout=centered]_&>*]:w-full",
            "[html[data-content-layout=centered]_&>*]:max-w-screen-2xl",
          ],
          "peer-data-[variant=inset]:border",
          "[--dashboard-header-height:--spacing(12)]",
          "min-w-0 overflow-x-hidden",
        )}
      >
        <MainContent>{children}</MainContent>
        <FirstRunKeyDialog />
      </SidebarInset>
    </SidebarProvider>
  );
}
