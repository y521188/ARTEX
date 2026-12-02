"use client";

import { useCallback, useEffect, useState } from "react";

import { ArrowUpRight, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { t } from "@/i18n";
import { api } from "@/lib/api";
import { formatBuildVersion, RELEASES_URL } from "@/lib/release-info";

type Health = Awaited<ReturnType<typeof api.health>>;

export default function SoftwareUpdatePage() {
  const [health, setHealth] = useState<Health | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      setHealth(await api.health());
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const version = health ? formatBuildVersion(health.version ?? "", health.build?.commit) : "";
  const latest = health?.latest_version;
  const releasesHref = latest ? `${RELEASES_URL}/tag/${encodeURIComponent(latest)}` : RELEASES_URL;

  return (
    <div className="flex max-w-2xl flex-col gap-4 md:gap-6">
      <h1 className="font-semibold text-xl tracking-tight">{t("Software update")}</h1>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("Current version")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div aria-live="polite" className="flex flex-col gap-2">
            {version && <p className="break-all font-medium font-mono text-lg tabular-nums">{version}</p>}
            {loading && <p className="text-muted-foreground text-sm">{t("Loading")}</p>}
            {!loading && failed && (
              <p className="text-destructive text-sm">{t("Could not load version information.")}</p>
            )}
            {!loading && !failed && latest && (
              <p className="font-medium text-sm">{t("Version {version} is available.", { version: latest })}</p>
            )}
            <p className="text-muted-foreground text-sm">{t("Install updates manually from the releases page.")}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button asChild className="max-sm:min-h-11">
              <a href={releasesHref} target="_blank" rel="noreferrer">
                {t("View releases")}
                <ArrowUpRight aria-hidden="true" />
              </a>
            </Button>
            <Button
              type="button"
              variant="outline"
              className="max-sm:min-h-11"
              disabled={loading}
              onClick={() => void load()}
            >
              <RefreshCw aria-hidden="true" className={loading ? "animate-spin" : undefined} />
              {failed ? t("Retry") : t("Refresh version information")}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
