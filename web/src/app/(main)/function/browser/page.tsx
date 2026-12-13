"use client";

import { SharedBrowserView, useSharedBrowser } from "@/components/shared-browser-view";

export default function SharedBrowserPage() {
  const session = useSharedBrowser();
  return <SharedBrowserView session={session} variant="page" className="flex-1" />;
}
