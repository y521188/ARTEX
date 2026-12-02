"use client";

import * as React from "react";

import {
  ArrowUpIcon,
  Bot,
  Check,
  Loader2Icon,
  MessageSquare,
  Plus,
  Settings2,
  Sparkles,
  User as UserIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

type LocalStatus = {
  root: string;
  db_path: string;
  workspace_dir: string;
  conversations: number;
  tasks: number;
  findings: number;
  model_configured: boolean;
  provider: string;
  model: string;
  local: boolean;
  user: string;
  version: string;
};

type LocalConversation = {
  id: number;
  title: string;
  created_at: string;
  updated_at: string;
};

type LocalMessage = {
  id: number;
  conversation_id: number;
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  created_at: string;
};

const PROVIDERS = [
  { value: "deepseek", label: "DeepSeek", model: "deepseek-chat" },
  { value: "openai", label: "OpenAI", model: "gpt-4.1" },
  { value: "anthropic", label: "Anthropic", model: "claude-sonnet-4-20250514" },
  { value: "compatible", label: "OpenAI 兼容", model: "your-model" },
] as const;

function providerLabel(value: string) {
  return PROVIDERS.find((p) => p.value === value)?.label ?? value;
}

async function localJSON<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), ...(init?.headers as Record<string, string>) },
  });
  if (!res.ok) {
    let message = `${res.status}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the status text
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

function timeLabel(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function LocalAgentPage() {
  const [status, setStatus] = React.useState<LocalStatus | null>(null);
  const [error, setError] = React.useState("");
  const [conversations, setConversations] = React.useState<LocalConversation[]>([]);
  const [activeID, setActiveID] = React.useState(0);
  const [messages, setMessages] = React.useState<LocalMessage[]>([]);
  const [streaming, setStreaming] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [draft, setDraft] = React.useState("");
  const [showSettings, setShowSettings] = React.useState(false);
  const bottomRef = React.useRef<HTMLDivElement | null>(null);

  const loadConversations = React.useCallback(async () => {
    const list = await localJSON<LocalConversation[]>("/api/local/conversations");
    setConversations(list);
    return list;
  }, []);

  React.useEffect(() => {
    localJSON<LocalStatus>("/api/local/status")
      .then((s) => {
        setStatus(s);
        setShowSettings(!s.model_configured);
        if (s.model_configured) void loadConversations();
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, [loadConversations]);

  React.useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages, streaming]);

  async function openConversation(id: number) {
    setActiveID(id);
    setStreaming("");
    setError("");
    try {
      setMessages(await localJSON<LocalMessage[]>(`/api/local/conversations/${id}/messages`));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function newChat() {
    setActiveID(0);
    setMessages([]);
    setStreaming("");
    setError("");
    setDraft("");
  }

  async function send() {
    const text = draft.trim();
    if (!text || sending || !status?.model_configured) return;
    setDraft("");
    setError("");
    setSending(true);
    setStreaming("");
    const optimistic: LocalMessage = {
      id: -Date.now(),
      conversation_id: activeID,
      role: "user",
      content: text,
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimistic]);
    try {
      const res = await fetch("/api/local/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: activeID, message: text }),
      });
      if (!res.ok || !res.body) {
        let message = `${res.status}`;
        try {
          const body = (await res.json()) as { error?: string };
          if (body.error) message = body.error;
        } catch {
          // keep status
        }
        throw new Error(message);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let answer = "";
      let conversationID = activeID;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index = buffer.indexOf("\n\n");
        while (index >= 0) {
          const chunk = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          index = buffer.indexOf("\n\n");
          let event = "message";
          const dataLines: string[] = [];
          for (const line of chunk.split("\n")) {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
          }
          if (!dataLines.length) continue;
          const payload = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
          if (event === "start") {
            conversationID = Number(payload.conversation_id || conversationID);
            setActiveID(conversationID);
          } else if (event === "delta") {
            answer += String(payload.text ?? "");
            setStreaming(answer);
          } else if (event === "error") {
            throw new Error(String(payload.error ?? "model request failed"));
          } else if (event === "done") {
            answer = String(payload.content ?? answer);
          }
        }
      }
      setMessages((prev) => [
        ...prev,
        {
          id: -Date.now() - 1,
          conversation_id: conversationID,
          role: "assistant",
          content: answer,
          created_at: new Date().toISOString(),
        },
      ]);
      setStreaming("");
      setConversations(await loadConversations());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  if (!status) {
    return (
      <div className="flex h-dvh items-center justify-center bg-background text-muted-foreground">
        {error ? <p className="text-sm text-destructive">{error}</p> : <Loader2Icon className="size-5 animate-spin" />}
      </div>
    );
  }

  if (showSettings || !status.model_configured) {
    return (
      <ModelSetup
        status={status}
        onSaved={async (next) => {
          setStatus(next);
          setShowSettings(false);
          await loadConversations();
        }}
      />
    );
  }

  return (
    <div className="flex h-dvh flex-col bg-background">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b px-4">
        <div className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <Sparkles className="size-4" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-semibold leading-none">
            ARTEX Local
            <Badge variant="secondary" className="h-5 rounded px-1.5 text-[10px] font-normal">
              local
            </Badge>
          </div>
          <p className="mt-1 truncate text-xs text-muted-foreground">
            {providerLabel(status.provider)} / {status.model} · {status.user}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => setShowSettings(true)}>
            <Settings2 className="size-4" />
            模型设置
          </Button>
          <Button variant="outline" size="sm" className="gap-1.5" onClick={newChat}>
            <Plus className="size-4" />
            新对话
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-64 shrink-0 border-r md:block">
          <div className="flex h-10 items-center px-4 text-xs font-medium text-muted-foreground">
            会话 · {conversations.length}
          </div>
          <ScrollArea className="h-[calc(100dvh-6rem)]">
            <div className="space-y-1 p-2">
              {conversations.length === 0 ? (
                <p className="px-2 py-6 text-center text-xs text-muted-foreground">还没有会话</p>
              ) : (
                conversations.map((conversation) => (
                  <button
                    key={conversation.id}
                    type="button"
                    onClick={() => void openConversation(conversation.id)}
                    className={cn(
                      "w-full rounded-md px-2.5 py-2 text-left transition-colors hover:bg-accent",
                      activeID === conversation.id && "bg-accent",
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate text-sm">{conversation.title || "未命名会话"}</span>
                    </div>
                    <p className="mt-1 pl-5 text-[11px] text-muted-foreground">{timeLabel(conversation.updated_at)}</p>
                  </button>
                ))
              )}
            </div>
          </ScrollArea>
        </aside>

        <main className="flex min-w-0 flex-1 flex-col">
          <ScrollArea className="min-h-0 flex-1">
            <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8">
              {messages.length === 0 && !streaming ? (
                <div className="flex flex-col items-center justify-center py-24 text-center">
                  <div className="mb-3 flex size-12 items-center justify-center rounded-full bg-muted">
                    <Sparkles className="size-5 text-muted-foreground" />
                  </div>
                  <h1 className="text-lg font-medium">这台电脑，就是你的 agent 工作台</h1>
                  <p className="mt-2 max-w-md text-sm text-muted-foreground">
                    直接说你想做什么。对话保存在本机 SQLite，API Key 加密存在
                    <code className="mx-1 rounded bg-muted px-1 py-0.5 text-xs">{status.root}</code>
                    ，不会上传。
                  </p>
                </div>
              ) : (
                messages.map((message) => <MessageBubble key={message.id} role={message.role} content={message.content} />)
              )}
              {streaming ? <MessageBubble role="assistant" content={streaming} streaming /> : null}
              {error ? (
                <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                  {error}
                </div>
              ) : null}
              <div ref={bottomRef} />
            </div>
          </ScrollArea>

          <div className="shrink-0 border-t bg-background px-4 py-3">
            <div className="mx-auto flex w-full max-w-3xl items-end gap-2">
              <Textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void send();
                  }
                }}
                placeholder="给 ARTEX 发消息…（Enter 发送，Shift+Enter 换行）"
                className="max-h-40 min-h-[44px] resize-none"
                rows={1}
                disabled={sending}
              />
              <Button size="icon" className="size-11 shrink-0" onClick={() => void send()} disabled={!draft.trim() || sending}>
                {sending ? <Loader2Icon className="size-4 animate-spin" /> : <ArrowUpIcon className="size-4" />}
              </Button>
            </div>
            <p className="mx-auto mt-2 w-full max-w-3xl text-[11px] text-muted-foreground">
              工具执行和文件访问还没接入；当前只是与模型对话。
            </p>
          </div>
        </main>
      </div>
    </div>
  );
}

function MessageBubble({
  role,
  content,
  streaming,
}: {
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  streaming?: boolean;
}) {
  const isUser = role === "user";
  return (
    <div className={cn("flex gap-3", isUser && "flex-row-reverse")}>
      <div
        className={cn(
          "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full",
          isUser ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
        )}
      >
        {isUser ? <UserIcon className="size-3.5" /> : <Bot className="size-3.5" />}
      </div>
      <div
        className={cn(
          "max-w-[85%] whitespace-pre-wrap rounded-lg px-3.5 py-2.5 text-sm leading-relaxed",
          isUser ? "bg-primary text-primary-foreground" : "bg-muted/60",
        )}
      >
        {content}
        {streaming ? <span className="ml-0.5 inline-block h-4 w-1 animate-pulse bg-current align-middle" /> : null}
      </div>
    </div>
  );
}

function ModelSetup({ status, onSaved }: { status: LocalStatus; onSaved: (next: LocalStatus) => Promise<void> }) {
  const [provider, setProvider] = React.useState(status.provider || "deepseek");
  const [model, setModel] = React.useState(status.model || "deepseek-chat");
  const [apiKey, setApiKey] = React.useState("");
  const [baseURL, setBaseURL] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      await localJSON("/api/local/settings", {
        method: "PUT",
        body: JSON.stringify({
          provider,
          model: model.trim(),
          api_key: apiKey.trim() || undefined,
          base_url: provider === "compatible" ? baseURL.trim() : "",
        }),
      });
      await onSaved(await localJSON<LocalStatus>("/api/local/status"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-lg">
        <div className="mb-8 flex items-center gap-3">
          <div className="flex size-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Sparkles className="size-5" />
          </div>
          <div>
            <div className="text-base font-semibold">ARTEX Local</div>
            <div className="text-xs text-muted-foreground">单机模式 · 无需登录 · {status.user}</div>
          </div>
        </div>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <Settings2 className="size-4" />
              连接模型
            </CardTitle>
            <CardDescription>
              Key 只保存在本机（AES-256 加密），不会上传到任何服务器。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={(e) => void submit(e)} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">服务商</label>
                <Select
                  value={provider}
                  onValueChange={(value) => {
                    setProvider(value);
                    const preset = PROVIDERS.find((p) => p.value === value);
                    if (preset) setModel(preset.model);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PROVIDERS.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">模型</label>
                <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder="deepseek-chat" />
              </div>
              {provider === "compatible" ? (
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Base URL</label>
                  <Input value={baseURL} onChange={(e) => setBaseURL(e.target.value)} placeholder="https://api.example.com/v1" />
                </div>
              ) : null}
              <div className="space-y-1.5">
                <label className="text-sm font-medium">API Key</label>
                <Input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="sk-…"
                  autoComplete="off"
                />
              </div>
              {error ? <p className="text-sm text-destructive">{error}</p> : null}
              <Button type="submit" className="w-full gap-2" disabled={saving || !model.trim() || (!apiKey.trim() && !status.model_configured)}>
                {saving ? <Loader2Icon className="size-4 animate-spin" /> : <Check className="size-4" />}
                {saving ? "连接中…" : "保存并连接"}
              </Button>
            </form>
          </CardContent>
        </Card>
        <p className="mt-4 text-center text-[11px] text-muted-foreground">
          数据目录 {status.root} · 仅监听本机回环地址
        </p>
      </div>
    </div>
  );
}
