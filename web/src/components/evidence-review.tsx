"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { reviewHttp as http } from "@/lib/local-review";
import { saveAndActivateProfile } from "@/lib/llm-profile-save";

type Connection = { connected: boolean; provider: string; model: string };
type Provider = { id: string; name: string };
const webProviders = [{ id: "openai", name: "OpenAI" }, { id: "anthropic", name: "Anthropic" }];

// Chat reads llm_profiles, not the review connection. A key saved on the welcome
// page has to land in both places or the first conversation still has no model.
const chatPresets: Record<string, { format: string; base_url: string; label: string }> = {
  openai: { format: "openai-responses", base_url: "https://api.openai.com/v1", label: "OpenAI" },
  anthropic: { format: "anthropic", base_url: "https://api.anthropic.com/v1", label: "Anthropic" },
  deepseek: { format: "openai", base_url: "https://api.deepseek.com", label: "DeepSeek" },
};

function finishWelcome() {
  localStorage.setItem("artex:review-onboarding-complete", "1");
  window.location.replace("/function/tasks");
}

export default function EvidenceReviewPage({ connectionOnly = false }: { connectionOnly?: boolean } = {}) {
  const [welcome, setWelcome] = useState(false);
  const [connection, setConnection] = useState<Connection>();
  const [editingConnection, setEditingConnection] = useState(false);
  const [providers, setProviders] = useState<Provider[]>();
  const [provider, setProvider] = useState("");
  const [query, setQuery] = useState("");
  const [key, setKey] = useState("");
  const keyRef = useRef<HTMLInputElement>(null);
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState("");
  const [material, setMaterial] = useState("");
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const firstVisit = new URLSearchParams(window.location.search).get("welcome") === "1";
    setWelcome(firstVisit);
    let active = true;
    if (window.artexLocalReview) {
      http<{ providers: Provider[] }>("/review/providers")
        .then((result) => { if (active) setProviders(result.providers); })
        .catch(() => { if (active) setError("无法加载服务商，请重启桌面端。"); });
    } else {
      setProviders(webProviders);
    }
    http<Connection>("/review/connection")
      .then((current) => {
        if (!active) return;
        setConnection(current);
        if (firstVisit && current.connected) finishWelcome();
      })
      .catch(() => {
        if (active) setError("无法读取连接状态，请重试或先进入工作台。");
      });
    return () => {
      active = false;
    };
  }, []);

  function selectProvider(id: string) {
    setProvider(id);
    setKey("");
    setModels([]);
    setModel("");
    setError("");
    setQuery("");
  }

  const selectedProvider = providers?.find(({ id }) => id === provider);
  const showSavedConnection = connectionOnly && connection?.connected && !editingConnection;
  const filter = query.trim().toLowerCase();
  const matchingProviders = providers?.filter(({ id, name }) =>
    id.includes(filter) || name.toLowerCase().includes(filter));

  async function run(action: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  function typedKey() {
    return (keyRef.current?.value ?? key).trim();
  }

  function verify() {
    const apiKey = typedKey();
    if (apiKey) setKey(apiKey);
    return run(async () => {
      const result = await http<{ models: string[] }>("/review/models", {
        method: "POST",
        body: JSON.stringify({ provider, api_key: apiKey }),
      });
      if (!result.models?.length) throw new Error("该密钥没有返回可用的文本模型。");
      setModels(result.models);
    });
  }

  function save() {
    const apiKey = typedKey();
    return run(async () => {
      const current = await http<Connection>("/review/connection", {
        method: "PUT",
        body: JSON.stringify({ provider, api_key: apiKey, model }),
      });
      const preset = chatPresets[provider];
      if (preset && apiKey && model.trim()) {
        await saveAndActivateProfile({
          name: `${preset.label} / ${model.trim()}`,
          format: preset.format,
          model: model.trim(),
          base_url: preset.base_url,
          api_key: apiKey,
        });
      }
      setConnection(current);
      setEditingConnection(false);
      setKey("");
      if (keyRef.current) keyRef.current.value = "";
      setModels([]);
      setModel("");
      if (welcome) finishWelcome();
    });
  }

  function openConsole() {
    return run(async () => {
      const { status } = await http<{ status: "opened" | "unavailable" }>(
        "/review/open-console", { method: "POST" },
      );
      if (status === "unavailable") throw new Error("无法打开原版控制台。请确认本地 ARTEX 服务已启动。");
    });
  }

  function summarize() {
    return run(async () => {
      setSummary("");
      const result = await http<{ summary: string }>("/review/summary", {
        method: "POST",
        body: JSON.stringify({ text: material }),
      });
      setSummary(result.summary);
    });
  }

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>{welcome || connectionOnly ? "连接模型" : "证据复核"}</CardTitle>
          <CardDescription role={connectionOnly ? "status" : undefined}>
            {connection?.connected
              ? `${connectionOnly ? "已保存" : "已连接"} ${providers?.find(({ id }) => id === connection.provider)?.name ?? connection.provider} · ${connection.model}`
              : selectedProvider ? `填写 ${selectedProvider.name} 的 API Key。` : "选择模型服务商。"}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4" aria-busy={busy}>
          {showSavedConnection ? (
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={() => {
                selectProvider(connection.provider);
                setEditingConnection(true);
              }}>
                修改模型配置
              </Button>
              <Button type="button" disabled={busy} onClick={() => void openConsole()}>
                {busy ? "正在打开…" : "打开原版控制台"}
              </Button>
            </div>
          ) : <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              const apiKey = typedKey();
              if (apiKey) setKey(apiKey);
              if (busy || !provider || !apiKey) return;
              if (connectionOnly || model) void save();
              else void verify();
            }}
          >
            {!selectedProvider && providers && (
              <div className="grid gap-2">
                <Label htmlFor="review-provider">服务商</Label>
                <Input id="review-provider" type="search" placeholder="搜索服务商" value={query}
                  onChange={(event) => setQuery(event.target.value)} />
                <ul className="max-h-64 space-y-1 overflow-y-auto rounded-md border p-1">
                  {matchingProviders?.map(({ id, name }) => (
                    <li key={id}>
                      <Button type="button" variant="ghost" className="w-full justify-start" onClick={() => selectProvider(id)}>
                        {name}
                      </Button>
                    </li>
                  ))}
                  {matchingProviders?.length === 0 && <li className="p-2 text-sm text-muted-foreground">没有匹配的服务商。</li>}
                </ul>
              </div>
            )}
            {selectedProvider && !models.length && (
              <div className="grid gap-2">
                <Label htmlFor="review-key">API Key</Label>
                <Input
                  ref={keyRef}
                  id="review-key"
                  type="password"
                  name="api_key"
                  autoFocus
                  autoComplete="new-password"
                  data-1p-ignore="true"
                  data-lpignore="true"
                  spellCheck={false}
                  defaultValue={key}
                  disabled={busy}
                  onInput={(event) => setKey(event.currentTarget.value)}
                  required
                />
              </div>
            )}
            {models.length > 0 && (
              <div className="grid gap-2">
                <Label htmlFor="review-model">模型</Label>
                <Select value={model} onValueChange={setModel} disabled={busy}>
                  <SelectTrigger id="review-model" className="w-full">
                    <SelectValue placeholder="选择模型" />
                  </SelectTrigger>
                  <SelectContent>
                    {models.map((name) => (
                      <SelectItem key={name} value={name}>
                        {name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              {connectionOnly && connection?.connected && editingConnection && (
                <Button type="button" variant="ghost" disabled={busy} onClick={() => {
                  selectProvider("");
                  setEditingConnection(false);
                }}>取消</Button>
              )}
              {welcome && (
                <Button type="button" variant="ghost" disabled={busy} onClick={finishWelcome}>
                  稍后连接
                </Button>
              )}
              {models.length > 0 && (
                <Button
                  type="button"
                  disabled={busy}
                  variant="outline"
                  onClick={() => {
                    setModels([]);
                    setModel("");
                  }}
                >
                  上一步
                </Button>
              )}
              {selectedProvider && (
                <>
                  <Button type="button" variant="ghost" disabled={busy} onClick={() => selectProvider("")}>更换服务商</Button>
                  <Button type="submit" disabled={busy || (models.length > 0 && !model)}>
                    {busy ? "正在连接…" : connectionOnly ? "连接" : models.length ? "保存连接" : "验证连接"}
                  </Button>
                </>
              )}
            </div>
          </form>}
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
        </CardContent>
      </Card>
      {!welcome && !connectionOnly && connection?.connected && (
        <Card>
          <CardHeader>
            <CardTitle>摘要已有材料</CardTitle>
            <CardDescription>摘要时，以下文字会发送给已连接的服务商。</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Label htmlFor="review-material">审查材料</Label>
            <textarea
              id="review-material"
              className="min-h-32 rounded-md border bg-background p-3 text-sm"
              maxLength={50_000}
              value={material}
              onChange={(event) => setMaterial(event.target.value)}
            />
            <Button className="self-end" disabled={busy || !material.trim()} onClick={() => void summarize()}>
              生成摘要
            </Button>
            {summary && (
              <p className="whitespace-pre-wrap rounded-md border p-3 text-sm" aria-live="polite">
                {summary}
              </p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
