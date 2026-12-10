import { api } from "@/lib/api";

/** Chat and the first-run dialog listen for this after a profile is stored. */
export const LLM_PROFILES_CHANGED = "artex:llm-profiles-changed";

/** Opens the first-run key dialog from the composer when no model is configured. */
export const OPEN_FIRST_RUN_KEY = "artex:open-first-run-key";

export function notifyLLMProfilesChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(LLM_PROFILES_CHANGED));
}

/**
 * Creates the chat LLM profile and activates it. A repeat save of the same
 * name updates that profile's key instead of failing, so the first-run form
 * can be submitted again after a partial write.
 */
export async function saveAndActivateProfile(input: {
  name: string;
  format: string;
  model: string;
  base_url?: string;
  api_key: string;
}) {
  const body = {
    name: input.name,
    format: input.format,
    model: input.model,
    base_url: input.base_url,
    api_key: input.api_key,
    streaming: true,
  };
  const activate = async (id: number | string) => {
    const n = Number(id);
    if (!Number.isFinite(n) || n <= 0) throw new Error("保存没有返回配置编号");
    await api.activateLLMProfile(String(n));
  };
  try {
    const { id } = await api.saveLLMProfile(body);
    await activate(id);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!/duplicate|unique|llm_profiles_name/i.test(message)) throw err;
    const profiles = await api.llmProfiles();
    const existing = profiles.find((p) => p.name === input.name);
    if (!existing) throw err;
    const { id } = await api.saveLLMProfile({ ...body, id: Number(existing.id) });
    await activate(id);
  }
  notifyLLMProfilesChanged();
}
