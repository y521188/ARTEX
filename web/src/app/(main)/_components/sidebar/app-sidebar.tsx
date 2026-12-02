"use client";

import Link from "next/link";

import { useShallow } from "zustand/react/shallow";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { APP_CONFIG } from "@/config/app-config";
import { useCurrentUser } from "@/hooks/use-current-user";
import { sidebarItems } from "@/navigation/sidebar/sidebar-items";
import { usePreferencesStore } from "@/stores/preferences/preferences-provider";

import { CompanySwitcher } from "./company-switcher";
import { NavMain } from "./nav-main";
import { NavUser } from "./nav-user";

type LocalNavigation = { items: React.ReactNode; onHome: () => void };

export function AppSidebar({
  localNavigation,
  ...props
}: React.ComponentProps<typeof Sidebar> & { localNavigation?: LocalNavigation }) {
  const currentUser = useCurrentUser();
  const { sidebarVariant, sidebarCollapsible, isSynced } = usePreferencesStore(
    useShallow((s) => ({
      sidebarVariant: s.sidebarVariant,
      sidebarCollapsible: s.sidebarCollapsible,
      isSynced: s.isSynced,
    })),
  );

  const variant = isSynced ? sidebarVariant : props.variant;
  const collapsible = isSynced ? sidebarCollapsible : props.collapsible;
  const brand = (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <picture className="contents">
        <source srcSet="/logo.webp" type="image/webp" />
        <img src="/logo.png" alt="ARTEX" width={40} height={40} className="shrink-0" />
      </picture>
      <span className="font-semibold text-base">{APP_CONFIG.name}</span>
    </>
  );

  return (
    <Sidebar {...props} variant={variant} collapsible={collapsible}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            {localNavigation ? (
              <SidebarMenuButton onClick={localNavigation.onHome}>{brand}</SidebarMenuButton>
            ) : (
              <SidebarMenuButton asChild>
                <Link prefetch={false} href="/function/tasks">
                  {brand}
                </Link>
              </SidebarMenuButton>
            )}
          </SidebarMenuItem>
        </SidebarMenu>
        {!localNavigation && <CompanySwitcher />}
      </SidebarHeader>
      <SidebarContent>
        {localNavigation ? localNavigation.items : <NavMain items={sidebarItems} />}
        {/* <NavDocuments items={data.documents} /> */}
        {/* <NavSecondary items={data.navSecondary} className="mt-auto" /> */}
      </SidebarContent>
      {!localNavigation && (
        <SidebarFooter>
          <NavUser user={currentUser} />
        </SidebarFooter>
      )}
    </Sidebar>
  );
}
