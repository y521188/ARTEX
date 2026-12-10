"use client";

import * as React from "react";

import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api } from "@/lib/api";
import { auth } from "@/lib/auth";
import { OPEN_FIRST_RUN_KEY, saveAndActivateProfile } from "@/lib/llm-profile-save";

type Preset = {
  id: string;
  label: string;
  format: string;
  baseUrl: string;
  model: string;
};

// The same provider presets the LLM settings page uses, reduced to the fields a
// first-run user needs. "compatible" is an OpenAI-format endpoint the user types in.
const PRESETS: Preset[] = [
  { id: "deepseek", label: "DeepSeek", format: "openai", baseUrl: "https://api.deepseek.com", model: "deepseek-chat" },
  {
    id: "openai",
    label: "OpenAI",
    format: "openai-responses",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4.1",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    format: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    model: "claude-sonnet-4-5",
  },
  { id: "compatible", label: "兼容 OpenAI 的端点", format: "openai", baseUrl: "", model: "" },
];

/**
 * Local first-run prompt: when the console runs with local OS sign-in and no
 * model profile exists yet, ask for the API key once. Saving creates and
 * activates the profile through the same API the LLM settings page uses, so the
 * rest of the console behaves exactly as before.
 */
export function FirstRunKeyDialog() {
  const [open, setOpen] = React.useState(false);
  const [checked, setChecked] = React.useState(false);
  const [presetId, setPresetId] = React.useState("deepseek");
  const [model, setModel] = React.useState("deepseek-chat");
  const [baseUrl, setBaseUrl] = React.useState(PRESETS[0].baseUrl);
  const [saving, setSaving] = React.useState(false);
  const keyRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    const openDialog = () => {
      setChecked(true);
      setOpen(true);
    };
    window.addEventListener(OPEN_FIRST_RUN_KEY, openDialog);
    return () => window.removeEventListener(OPEN_FIRST_RUN_KEY, openDialog);
  }, []);

  React.useEffect(() => {
    if (auth.getCurrentUser()?.local !== true) return;
    let cancelled = false;
    api
      .llmProfiles()
      .then((profiles) => {
        if (!cancelled && profiles.length === 0) setOpen(true);
      })
      .catch(() => {
        // A console that cannot read profiles is not a first-run case; stay quiet.
      })
      .finally(() => {
        if (!cancelled) setChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const preset = PRESETS.find((p) => p.id === presetId) ?? PRESETS[0];

  function choosePreset(id: string) {
    const next = PRESETS.find((p) => p.id === id) ?? PRESETS[0];
    setPresetId(next.id);
    setModel(next.model);
    setBaseUrl(next.baseUrl);
  }

  async function save(event?: React.FormEvent) {
    event?.preventDefault();
    if (saving) return;
    // Read the DOM value. Password managers fill the field without React onChange,
    // which used to leave the button disabled and the key unsaved.
    const typedKey = (keyRef.current?.value ?? "").trim();
    if (!model.trim() || !typedKey) {
      toast.error("请填写模型和 API Key");
      return;
    }
    if (preset.id === "compatible" && !/^https?:\/\//i.test(baseUrl.trim())) {
      toast.error("兼容端点需要以 http:// 或 https:// 开头的 Base URL");
      return;
    }
    setSaving(true);
    try {
      await saveAndActivateProfile({
        name: `${preset.label} / ${model.trim()}`,
        format: preset.format,
        model: model.trim(),
        base_url: baseUrl.trim(),
        api_key: typedKey,
      });
      toast.success("模型已连接");
      setOpen(false);
      if (keyRef.current) keyRef.current.value = "";
    } catch (e) {
      toast.error(`保存失败：${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  if (!checked) return null;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>先连接一个模型</DialogTitle>
          <DialogDescription>
            本机模式已经用 Windows 账号登录，不需要密码。填一次 API Key 就能开始使用，之后可在「系统 → 大语言模型」里修改。
          </DialogDescription>
        </DialogHeader>

        <form id="first-run-key-form" className="grid gap-4 py-2" onSubmit={save}>
          <div className="grid gap-1.5">
            <Label htmlFor="first-run-provider">服务商</Label>
            <Select value={presetId} onValueChange={choosePreset}>
              <SelectTrigger id="first-run-provider" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PRESETS.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="first-run-model">模型</Label>
            <Input
              id="first-run-model"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="deepseek-chat"
              autoComplete="off"
            />
          </div>

          {preset.id === "compatible" && (
            <div className="grid gap-1.5">
              <Label htmlFor="first-run-base">Base URL</Label>
              <Input
                id="first-run-base"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.example.com/v1"
                autoComplete="off"
              />
            </div>
          )}

          <div className="grid gap-1.5">
            <Label htmlFor="first-run-key">API Key</Label>
            <Input
              ref={keyRef}
              id="first-run-key"
              type="password"
              name="api_key"
              placeholder="sk-…"
              autoComplete="new-password"
              data-1p-ignore="true"
              data-lpignore="true"
              spellCheck={false}
            />
            <p className="text-xs text-muted-foreground">Key 只保存在本机数据库里，不会上传到别处。</p>
          </div>
        </form>

        <DialogFooter className="gap-2 sm:justify-between">
          <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={saving}>
            稍后再说
          </Button>
          <Button type="submit" form="first-run-key-form" disabled={saving}>
            {saving ? "保存中…" : "保存并继续"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
