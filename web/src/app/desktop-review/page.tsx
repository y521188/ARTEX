"use client";

import EvidenceReviewPage from "@/components/evidence-review";

export default function DesktopConnectionPage() {
  return (
    <main className="grid min-h-dvh place-items-center px-6 py-10">
      <EvidenceReviewPage connectionOnly />
    </main>
  );
}
