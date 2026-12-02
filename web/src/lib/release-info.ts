export const SOFTWARE_UPDATE_PATH = "/system/update";
export const RELEASES_URL = "https://github.com/BaaRai/ARTEX/releases";

export function formatBuildVersion(version: string, commit?: string) {
  const label = version.replace(/^v(?=\d)/, "");
  return label === "dev" && commit ? `${label} (${commit.slice(0, 7)})` : label;
}
