"use client";

import * as React from "react";

import {
  ArrowUpIcon,
  Bot,
  Check,
  ChevronDown,
  FolderOpen,
  FolderPlus,
  Loader2Icon,
  MessageSquare,
  Plus,
  Settings2,
  Sparkles,
  Trash2,
  User as UserIcon,
  Wrench,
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
  workspaces: number;
  tasks: number;
  findings: number;
  model_configured: boolean;
  provider: string;
  model: string;
  local: boolean;
  user: string;
  version: string;
};

type Workspace = {
  id: number;
  name: string;
  root_path: string;
  target_kind: string;
  target: string;
  supervisor_id: number;
  conversation_count: number;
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

type Activity = {
  kind?: string;
  worker?: string;
  tool?: string;
  summary?: string;
  detail?: string;
  is_error?: boolean;
  created_at: string;
};

const PROVIDERS = [
  { value: "deepseek", label: "DeepSeek", model: "deepseek-chat" },
  { value: "openai", label: "OpenAI", model: "gpt-4.1" },
  { value: "anthropic", label: "Anthropic", model: "claude-sonnet-4-20250514" },
  { value: "compatible", label: "OpenAI 兼容", model: "your-model" },
] as const;

const TARGET_KINDS = [
  { value: "domain", label: "域名 / 网站" },
  { value: "app", label: "应用" },
  { value: "repo", label: "开源软件" },
  { value: "other", label: "其他" },
] as const;

function providerLabel(value: string) {
  return PROVIDERS.find((p) => p.value === value)?.label ?? value;
}

function targetKindLabel(value: string) {
  return TARGET_KINDS.find((k) => k.value === value)?.label ?? "";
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

function folderLabel(path: string) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

type StreamEvent = { event: string; payload: Record<string, unknown> };

async function readSSE(res: Response, onEvent: (event: StreamEvent) => void) {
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
      if (dataLines.length) {
        onEvent({ event, payload: JSON.parse(dataLines.join("\n")) as Record<string, unknown> });
      }
    }
  }
}

export default function LocalAgentPage() {
  const [status, setStatus] = React.useState<LocalStatus | null>(null);
  const [error, setError] = React.useState("");
  const [workspaces, setWorkspaces] = React.useState<Workspace[]>([]);
  const [activeID, setActiveID] = React.useState(0);
  const [messages, setMessages] = React.useState<LocalMessage[]>([]);
  const [activities, setActivities] = React.useState<Activity[]>([]);
  const [streaming, setStreaming] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [draft, setDraft] = React.useState("");
  const [showSettings, setShowSettings] = React.useState(false);
  const [showOpen, setShowOpen] = React.useState(false);
  const bottomRef = React.useRef<HTMLDivElement | null>(null);

  const active = React.useMemo(() => workspaces.find((w) => w.id === activeID) ?? null, [workspaces, activeID]);

  const loadWorkspaces = React.useCallback(async () => {
    const list = await localJSON<Workspace[]>("/api/local/workspaces");
    setWorkspaces(list);
    return list;
  }, []);

  const loadMessages = React.useCallback(async (workspace: Workspace) => {
    if (!workspace.supervisor_id) return;
    setMessages(await localJSON<LocalMessage[]>(`/api/local/conversations/${workspace.supervisor_id}/messages`));
  }, []);

  const selectWorkspace = React.useCallback(
    async (workspace: Workspace) => {
      setActiveID(workspace.id);
      setActivities([]);
      setStreaming("");
      setError("");
      try {
        await loadMessages(workspace);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [loadMessages],
  );

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const next = await localJSON<LocalStatus>("/api/local/status");
        if (cancelled) return;
        setStatus(next);
        setShowSettings(!next.model_configured);
        if (next.model_configured) {
          const list = await localJSON<Workspace[]>("/api/local/workspaces");
          if (cancelled) return;
          setWorkspaces(list);
          if (list.length) await selectWorkspace(list[0]);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectWorkspace]);

  React.useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages, streaming, activities]);

  async function send() {
    const text = draft.trim();
    if (!text || sending || !status?.model_configured || !active) return;
    setDraft("");
    setError("");
    setActivities([]);
    setStreaming("");
    setSending(true);
    const optimistic: LocalMessage = {
      id: -Date.now(),
      conversation_id: active.supervisor_id,
      role: "user",
      content: text,
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimistic]);
    try {
      const res = await fetch(`/api/local/workspaces/${active.id}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });
      await readSSE(res, ({ event, payload }) => {
        if (event === "activity") {
          const kind = String(payload.kind ?? "");
          if (kind === "text" || kind === "thinking") return;
          setActivities((prev) => [...prev, payload as Activity]);
        } else if (event === "done") {
          const content = String(payload.content ?? "");
          setMessages((prev) => [
            ...prev,
            {
              id: Number(payload.message_id ?? -Date.now()),
              conversation_id: active.supervisor_id,
              role: "assistant",
              content,
              created_at: new Date().toISOString(),
            },
          ]);
        } else if (event === "error") {
          throw new Error(String(payload.error ?? "model request failed"));
        }
      });
      await loadMessages(active);
      setWorkspaces(await loadWorkspaces());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
      setStreaming("");
    }
  }

  async function removeWorkspace(workspace: Workspace) {
    if (!window.confirm(`从列表移除「${workspace.name}」？磁盘上的文件夹不会被删除。`)) return;
    try {
      const res = await fetch(`/api/local/workspaces/${workspace.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error(`${res.status}`);
      const list = await loadWorkspaces();
      if (workspace.id === activeID) {
        if (list.length) await selectWorkspace(list[0]);
        else {
          setActiveID(0);
          setMessages([]);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
          const list = await loadWorkspaces();
          if (list.length) await selectWorkspace(list[0]);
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
              {workspaces.length} 个工作区
            </Badge>
          </div>
          <p className="mt-1 truncate text-xs text-muted-foreground">
            {providerLabel(status.provider)} / {status.model} · 数据只保存在本机 SQLite
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => setShowSettings(true)}>
            <Settings2 className="size-4" />
            模型设置
          </Button>
          <Button size="sm" className="gap-1.5" onClick={() => setShowOpen(true)}>
            <FolderPlus className="size-4" />
            打开文件夹
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-72 shrink-0 border-r md:flex md:flex-col">
          <div className="flex h-10 items-center justify-between px-4 text-xs font-medium text-muted-foreground">
            <span>工作区</span>
            <button type="button" className="rounded p-1 hover:bg-accent" onClick={() => setShowOpen(true)} aria-label="打开文件夹">
              <Plus className="size-3.5" />
            </button>
          </div>
          <ScrollArea className="min-h-0 flex-1">
            <div className="space-y-1 p-2">
              {workspaces.length === 0 ? (
                <div className="px-2 py-8 text-center text-xs text-muted-foreground">
                  <FolderOpen className="mx-auto mb-2 size-6 opacity-60" />
                  还没有工作区
                  <br />
                  打开一个文件夹开始
                </div>
              ) : (
                workspaces.map((workspace) => (
                  <div
                    key={workspace.id}
                    className={cn(
                      "group flex items-start gap-2 rounded-md px-2.5 py-2 transition-colors hover:bg-accent",
                      activeID === workspace.id && "bg-accent",
                    )}
                  >
                    <button type="button" className="min-w-0 flex-1 text-left" onClick={() => void selectWorkspace(workspace)}>
                      <div className="flex items-center gap-2">
                        <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate text-sm font-medium">{workspace.name}</span>
                      </div>
                      <p className="mt-1 truncate pl-5 text-[11px] text-muted-foreground">{workspace.root_path}</p>
                      {workspace.target ? (
                        <p className="mt-0.5 truncate pl-5 text-[11px] text-muted-foreground">
                          {targetKindLabel(workspace.target_kind) || "目标"} · {workspace.target}
                        </p>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      aria-label="移除工作区"
                      className="mt-1 hidden rounded p-1 text-muted-foreground hover:bg-background group-hover:block"
                      onClick={() => void removeWorkspace(workspace)}
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </ScrollArea>
          <div className="border-t p-3 text-[11px] leading-relaxed text-muted-foreground">
            每个文件夹只有一个主管会话。工具调用与中间步骤会显示在这条会话里，不再生成一堆独立记录。
          </div>
        </aside>

        <main className="flex min-w-0 flex-1 flex-col">
          {active ? (
            <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4 text-xs text-muted-foreground">
              <span className="truncate font-medium text-foreground">{active.name}</span>
              {active.target_kind || active.target ? (
                <Badge variant="outline" className="h-5 rounded px-1.5 text-[10px] font-normal">
                  {targetKindLabel(active.target_kind) || "目标"} {active.target ? `· ${active.target}` : ""}
                </Badge>
              ) : null}
              <span className="ml-auto truncate font-mono text-[11px]">{active.root_path}</span>
            </div>
          ) : null}

          <ScrollArea className="min-h-0 flex-1">
            <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8">
              {!active ? (
                <div className="flex flex-col items-center justify-center py-24 text-center">
                  <div className="mb-3 flex size-12 items-center justify-center rounded-full bg-muted">
                    <FolderPlus className="size-5 text-muted-foreground" />
                  </div>
                  <h1 className="text-lg font-medium">先打开一个文件夹</h1>
                  <p className="mt-2 max-w-md text-sm text-muted-foreground">
                    这个文件夹就是工作目录。主管会话会记录它的审查目标（域名、应用或开源软件），并在这里直接操作里面的文件。
                  </p>
                  <Button className="mt-4 gap-1.5" onClick={() => setShowOpen(true)}>
                    <FolderPlus className="size-4" />
                    打开文件夹
                  </Button>
                </div>
              ) : messages.length === 0 && !streaming && activities.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-24 text-center">
                  <div className="mb-3 flex size-12 items-center justify-center rounded-full bg-muted">
                    <MessageSquare className="size-5 text-muted-foreground" />
                  </div>
                  <h1 className="text-lg font-medium">{active.name} 的主管会话</h1>
                  <p className="mt-2 max-w-md text-sm text-muted-foreground">
                    直接说你想在这个文件夹里做什么。审查目标会随这条会话一起保存。
                  </p>
                </div>
              ) : (
                messages.map((message) => <MessageBubble key={message.id} role={message.role} content={message.content} />)
              )}

              {activities.length > 0 ? (
                <div className="space-y-1.5 rounded-lg border bg-muted/30 p-2.5">
                  <p className="px-1 text-[11px] font-medium text-muted-foreground">执行步骤</p>
                  {activities.map((activity, index) => (
                    <ActivityRow key={`${activity.created_at}-${index}`} activity={activity} />
                  ))}
                </div>
              ) : null}

              {streaming ? <MessageBubble role="assistant" content={streaming} streaming /> : null}
              {sending && !streaming ? (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Loader2Icon className="size-3.5 animate-spin" />
                  正在处理…
                </div>
              ) : null}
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
                placeholder={active ? `在 ${active.name} 里发消息…（Enter 发送，Shift+Enter 换行）` : "先打开一个文件夹…"}
                className="max-h-40 min-h-[44px] resize-none"
                rows={1}
                disabled={sending || !active}
              />
              <Button size="icon" className="size-11 shrink-0" onClick={() => void send()} disabled={!draft.trim() || sending || !active}>
                {sending ? <Loader2Icon className="size-4 animate-spin" /> : <ArrowUpIcon className="size-4" />}
              </Button>
            </div>
            <p className="mx-auto mt-2 w-full max-w-3xl text-[11px] text-muted-foreground">
              文件读写与命令执行以该文件夹为工作目录；数据目录 {status.root}
            </p>
          </div>
        </main>
      </div>

      {showOpen ? (
        <OpenFolderDialog
          onClose={() => setShowOpen(false)}
          onCreated={async (workspace) => {
            setShowOpen(false);
            await loadWorkspaces();
            await selectWorkspace(workspace);
          }}
        />
      ) : null}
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

function ActivityRow({ activity }: { activity: Activity }) {
  const label = activity.summary || activity.tool || activity.kind || "步骤";
  return (
    <details className="group rounded-md border bg-background/60 px-2.5 py-1.5 text-xs">
      <summary className="flex cursor-pointer list-none items-center gap-2">
        {activity.kind === "tool_use" || activity.tool ? (
          <Wrench className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronDown className="size-3.5 shrink-0 -rotate-90 text-muted-foreground transition-transform group-open:rotate-0" />
        )}
        <span className={cn("truncate", activity.is_error && "text-destructive")}>{label}</span>
        {activity.tool ? <span className="ml-auto shrink-0 font-mono text-[10px] text-muted-foreground">{activity.tool}</span> : null}
      </summary>
      {activity.detail ? (
        <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/50 p-2 font-mono text-[11px] text-muted-foreground">
          {activity.detail}
        </pre>
      ) : null}
    </details>
  );
}

function OpenFolderDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (workspace: Workspace) => Promise<void>;
}) {
  const [name, setName] = React.useState("");
  const [rootPath, setRootPath] = React.useState("");
  const [targetKind, setTargetKind] = React.useState("domain");
  const [target, setTarget] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      const workspace = await localJSON<Workspace>("/api/local/workspaces", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          root_path: rootPath.trim(),
          target_kind: targetKind,
          target: target.trim(),
        }),
      });
      await onCreated(workspace);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true">
      <Card className="w-full max-w-lg">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <FolderPlus className="size-4" />
            打开文件夹
          </CardTitle>
          <CardDescription>工作区就是磁盘上的一个文件夹。主管会话会记住它要审查什么。</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={(e) => void submit(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">文件夹绝对路径</label>
              <Input
                value={rootPath}
                onChange={(e) => setRootPath(e.target.value)}
                placeholder="D:\\work\\target 或 /Users/me/target"
                autoFocus
              />
              <p className="text-[11px] text-muted-foreground">文件夹不存在时会自动创建；同一个文件夹只能有一个工作区。</p>
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">显示名称（可选）</label>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="默认使用文件夹名" />
            </div>
            <div className="grid gap-3 sm:grid-cols-[140px_1fr]">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">审查目标类型</label>
                <Select value={targetKind} onValueChange={setTargetKind}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {TARGET_KINDS.map((kind) => (
                      <SelectItem key={kind.value} value={kind.value}>
                        {kind.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">审查目标</label>
                <Input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="example.com / 某应用 / org/repo" />
              </div>
            </div>
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
                取消
              </Button>
              <Button type="submit" className="gap-2" disabled={saving || !rootPath.trim()}>
                {saving ? <Loader2Icon className="size-4 animate-spin" /> : <FolderOpen className="size-4" />}
                {saving ? "打开中…" : "打开"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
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
            <CardDescription>Key 只保存在本机（AES-256 加密），不会上传到任何服务器。</CardDescription>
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
