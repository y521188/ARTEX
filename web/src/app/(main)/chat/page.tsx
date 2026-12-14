"use client";

import * as React from "react";

import {
  ArrowUpIcon,
  Bot,
  ChevronDownIcon,
  ChevronRightIcon,
  EyeIcon,
  EyeOffIcon,
  FolderInputIcon,
  FolderPlus,
  Globe,
  ListChecksIcon,
  Loader2Icon,
  MoreHorizontalIcon,
  PanelLeftClose,
  PanelLeftOpen,
  PaperclipIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  Square,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { toast } from "sonner";

import { ApprovalExecutionFocus, useApprovalFocus, useApprovalHistory } from "@/components/approval-execution-focus";
import { MentionTextarea } from "@/components/mention-textarea";
import {
  ChatBrowserBar,
  type SharedBrowserSession,
  SharedBrowserView,
  useSharedBrowser,
} from "@/components/shared-browser-view";
import { SideQuestionButton, SideQuestionWorkspace } from "@/components/side-question-workspace";
import { TodoPopover } from "@/components/todo-popover";
import { Transcript } from "@/components/transcript";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useQueryState } from "@/hooks/use-query-state";
import { useSideQuestions } from "@/hooks/use-side-questions";
import { intlLocale, t } from "@/i18n";
import { mergeActivities } from "@/lib/activity-merge";
import { api } from "@/lib/api";
import { resolveDraftAgentKey } from "@/lib/chat-agent-filter";
import { shouldSubmitOnKey, useChatSendMode } from "@/lib/chat-send-mode";
import { formatBytes, formatTokens } from "@/lib/format";
import { LLM_PROFILES_CHANGED, OPEN_FIRST_RUN_KEY } from "@/lib/llm-profile-save";
import { getLocalStorageValue, removeLocalStorageValue, setLocalStorageValue } from "@/lib/local-storage.client";
import { updateQuery } from "@/lib/navigation";
import { isBtwCommand } from "@/lib/side-questions";
import type { Activity, Agent, ChatAttachment, Conversation, LLMProfile, Workspace } from "@/lib/types";
import { cn } from "@/lib/utils";

// HISTORY_PAGE is how many steps one history page loads: the latest page on open,
// then one more page each time the user scrolls to the top. Kept modest so a long
// thread stays snappy (only ~a page of rows is in the DOM until you scroll up).
const HISTORY_PAGE = 200;
const CONVERSATION_LIST_PAGE = 100;

// Which agent groups the user has collapsed in the left rail. Persisted so the
// rail looks the same after a reload; unknown keys are harmless (a deleted agent
// simply never renders a group again).
const COLLAPSED_AGENTS_KEY = "artex.chat.collapsed-agents";
// Whether the conversation list column is folded away so the chat pane can use
// the whole width. Persisted like the agent groups above.
const CONVERSATION_LIST_COLLAPSED_KEY = "artex.chat.conversation-list-collapsed";
const CONVERSATION_LIST_ID = "chat-conversation-list";
// The conversation that was open when the user last left the chat page. The
// sidebar links to a bare /chat, so without this, coming back from another page
// always lands on the empty draft view. A ?c= in the URL takes precedence.
const LAST_CONVERSATION_KEY = "artex.chat.last-conversation";

function conversationIsPinned(conversation: Conversation): boolean {
  return conversation.pinned ?? Boolean(conversation.pinned_at);
}

// WorkspaceGroup is one collapsible section of the left rail: the conversations
// of a single audit-target workspace (or the 未归类 bucket), newest first.
interface WorkspaceGroup {
  key: string;
  name: string;
  target: string;
  conversations: Conversation[];
  runningCount: number;
}

// Triggered report-writer threads ("Tool trigger · …") are recorder output, not
// user chats: they live in one collapsed "自动记录" bucket so they stop flooding
// the sidebar. Everything else is grouped by workspace_id, ungrouped last.
function groupByWorkspace(conversations: Conversation[], workspaceByID: Map<number, Workspace>): WorkspaceGroup[] {
  const groups = new Map<string, WorkspaceGroup>();
  for (const conversation of conversations) {
    const workspace = conversation.workspace_id ? workspaceByID.get(conversation.workspace_id) : undefined;
    const key = conversation.workspace_id ? `w:${conversation.workspace_id}` : "none";
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        name: workspace?.name || t("Unfiled"),
        target: workspace?.target || "",
        conversations: [],
        runningCount: 0,
      };
      groups.set(key, group);
    }
    group.conversations.push(conversation);
    if (conversation.running) group.runningCount++;
  }
  // Map iteration keeps first-appearance order (= server updated_at DESC), which
  // is the order we want; just push the 未归类 bucket to the end.
  return [...groups.values()].sort((a, b) => (a.key === "none" ? 1 : 0) - (b.key === "none" ? 1 : 0));
}

function isTriggeredConversation(conversation: Conversation): boolean {
  return conversation.title.startsWith("Tool trigger ·");
}

// LiveBadge is the small pulsing "live" chip reused from the task's main-agent
// console — shown while a turn is streaming.
function LiveBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 dark:text-blue-400">
      <span className="size-1 animate-pulse rounded-full bg-blue-500" />
      {t("Live")}
    </span>
  );
}

// Composer is the shared bottom input. The text sits on top of a rounded card;
// the agent picker, attachment button, model switch and send button sit in a
// toolbar underneath, the same arrangement as the ZCode composer.
function Composer({
  value,
  onChange,
  onSend,
  disabled,
  placeholder,
  leftSlot,
  footer,
  running,
  onStop,
  stopDisabled,
  attachments,
  onPickFiles,
  onRemoveAttachment,
  uploading,
  allowBtw,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  disabled: boolean;
  placeholder: string;
  leftSlot?: React.ReactNode;
  footer?: React.ReactNode;
  running?: boolean;
  onStop?: () => void;
  stopDisabled?: boolean;
  // Upload method 1: the paperclip button + attachment chip preview only appear when onPickFiles is provided.
  attachments?: ChatAttachment[];
  onPickFiles?: (files: File[]) => void;
  onRemoveAttachment?: (path: string) => void;
  uploading?: boolean;
  allowBtw?: boolean;
}) {
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const atts = attachments ?? [];
  // The send key binding comes from system settings (localStorage); Enter sends by default.
  const sendMode = useChatSendMode();
  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (!shouldSubmitOnKey(e, sendMode)) return;
    e.preventDefault();
    onSend();
  }
  const sendButton = (
    <>
      {running && allowBtw && isBtwCommand(value) && (
        <Button
          size="icon"
          className="rounded-full"
          onClick={onSend}
          aria-label={t("Send side question")}
          title={t("Send side question")}
        >
          <ArrowUpIcon />
        </Button>
      )}
      {running ? (
        // while a run is in flight the send button becomes a stop button —
        // aborts just this session (the trigger queue keeps going).
        <Button
          size="icon"
          variant="destructive"
          className="rounded-full"
          onClick={onStop}
          disabled={stopDisabled}
          title={t("Stop this run")}
        >
          <Square className="size-3.5 fill-current" />
        </Button>
      ) : (
        <Button
          size="icon"
          className="rounded-full"
          onClick={onSend}
          disabled={disabled || (!value.trim() && atts.length === 0)}
          title={t("Send message")}
          aria-label={t("Send message")}
        >
          <ArrowUpIcon />
        </Button>
      )}
    </>
  );
  return (
    <div className="px-3 pb-3">
      <div className="flex flex-col gap-2 rounded-2xl border bg-background p-3 shadow-sm transition-colors focus-within:border-ring">
        {atts.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {atts.map((a) => (
              <div
                key={a.path}
                className="flex items-center gap-1.5 rounded-md border bg-muted/50 px-2 py-1 text-xs"
                title={a.path}
              >
                <PaperclipIcon className="size-3 shrink-0 text-primary" />
                <span className="max-w-[160px] truncate">{a.name}</span>
                <span className="text-muted-foreground">{formatBytes(a.size)}</span>
                {onRemoveAttachment && (
                  <button
                    type="button"
                    className="ml-0.5 text-muted-foreground hover:text-foreground"
                    onClick={() => onRemoveAttachment(a.path)}
                    title={t("Remove")}
                  >
                    <XIcon className="size-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        <MentionTextarea
          className="max-h-40 min-h-14 w-full resize-none border-0 bg-transparent px-1 py-1 shadow-none focus-visible:border-transparent focus-visible:ring-0 dark:bg-transparent"
          rows={2}
          placeholder={placeholder}
          value={value}
          disabled={disabled && !(running && allowBtw)}
          onValueChange={onChange}
          onKeyDown={onKeyDown}
        />
        <div className="flex items-center gap-1.5">
          {leftSlot ? <div className="flex min-w-0 shrink items-center gap-1.5">{leftSlot}</div> : null}
          {onPickFiles && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  // A FileList is live-bound to the input element: snapshot it into an array first, then clear value,
                  // otherwise the async onPickFiles (which may need to create a conversation first in draft mode) resumes with an empty list.
                  const picked = Array.from(e.target.files ?? []);
                  e.target.value = ""; // allow re-picking the same file
                  if (picked.length > 0) onPickFiles(picked);
                }}
              />
              <Button
                size="icon"
                variant="ghost"
                onClick={() => fileInputRef.current?.click()}
                disabled={disabled || uploading}
                title={t("Upload files")}
              >
                {uploading ? <Loader2Icon className="size-4 animate-spin" /> : <PaperclipIcon className="size-4" />}
              </Button>
            </>
          )}
          <div className="min-w-0 flex-1">{footer}</div>
          {sendButton}
        </div>
      </div>
    </div>
  );
}

function profileUsable(profile: LLMProfile | undefined) {
  if (!profile) return false;
  return profile.format === "ollama" || Boolean(profile.api_key_hint);
}

// LLMProfileRow is the model control in the composer toolbar. No saved key shows
// 无; a usable profile shows its model id. `selected` null follows the active profile.
function LLMProfileRow({
  profiles,
  selected,
  onChange,
  disabled,
  rightSlot,
}: {
  profiles: LLMProfile[];
  selected: number | null;
  onChange: (id: number | null) => void;
  disabled?: boolean;
  rightSlot?: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const activeDefault = profiles.find((p) => p.is_default);
  const current = selected != null ? profiles.find((p) => Number(p.id) === selected) : activeDefault;
  const ready = profileUsable(current);
  const label = ready && current ? current.model || current.name : t("None");

  return (
    <div className="flex min-w-0 items-center gap-1">
      <Popover open={open} onOpenChange={disabled ? undefined : setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            aria-label={t("Model")}
            title={ready && current ? `${current.name} · ${current.model}` : t("None")}
            className="inline-flex h-8 max-w-44 min-w-16 items-center gap-1 rounded-lg border bg-transparent px-2 text-xs hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
          >
            <span className="truncate">{label}</span>
            <ChevronDownIcon className="size-3 shrink-0 opacity-60" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-1">
          <p className="text-muted-foreground px-2 py-1 text-[11px] font-medium">{t("Model")}</p>
          {profiles.length === 0 ? (
            <button
              type="button"
              className="flex w-full rounded px-2 py-1.5 text-left text-sm hover:bg-accent"
              onClick={() => {
                setOpen(false);
                window.dispatchEvent(new Event(OPEN_FIRST_RUN_KEY));
              }}
            >
              {t("Enter an API key")}
            </button>
          ) : (
            profiles.map((p) => {
              const usable = profileUsable(p);
              const chosen = current != null && Number(p.id) === Number(current.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    onChange(Number(p.id));
                    setOpen(false);
                  }}
                  className={cn(
                    "flex w-full flex-col rounded px-2 py-1.5 text-left hover:bg-accent",
                    chosen && "bg-accent",
                  )}
                >
                  <span className="text-sm">{usable ? p.model || p.name : t("None")}</span>
                  <span className="text-muted-foreground text-[11px]">
                    {p.name}
                    {usable ? "" : ` · ${t("Enter an API key")}`}
                  </span>
                </button>
              );
            })
          )}
        </PopoverContent>
      </Popover>
      {rightSlot}
    </div>
  );
}

// DraftChat is the default right-pane view: a fresh chat (agent picker in the
// header, centered empty state, composer) with NO conversation created yet. The
// conversation is created lazily on the first send (ChatGPT-style), then the
// parent switches to the real ChatView.
function DraftChat({
  agents,
  profiles,
  defaultAgentKey = null,
  workspaceId = null,
  onStarted,
  listToggle,
}: {
  agents: Agent[];
  profiles: LLMProfile[];
  defaultAgentKey?: string | null;
  workspaceId?: number | null;
  onStarted: (c: Conversation, pending?: { input?: string; attachments?: ChatAttachment[] }) => void;
  // Rendered at the top-left of the pane while the conversation list is
  // collapsed, so the list can be brought back from here.
  listToggle?: React.ReactNode;
}) {
  const [agentKey, setAgentKey] = React.useState(() => resolveDraftAgentKey("", agents, defaultAgentKey, true));
  const [llmProfileId, setLlmProfileId] = React.useState<number | null>(null);
  const [input, setInput] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const prevDefaultAgentKey = React.useRef<string | null>(defaultAgentKey);

  // Default to the active agent filter (falling back to Auto) on load and
  // whenever the sidebar agent filter changes.
  React.useEffect(() => {
    const filterChanged = prevDefaultAgentKey.current !== defaultAgentKey;
    prevDefaultAgentKey.current = defaultAgentKey;
    setAgentKey((current) => resolveDraftAgentKey(current, agents, defaultAgentKey, filterChanged));
  }, [agents, defaultAgentKey]);

  const agent = agents.find((a) => a.key === agentKey);

  async function send() {
    const msg = input.trim();
    if (!msg || !agentKey || sending) return;
    setSending(true);
    try {
      const c = await api.createConversation(agentKey, "", llmProfileId, workspaceId);
      await api.sendConversationMessage(c.id, msg);
      onStarted(c);
    } catch (e) {
      toast.error(t("Send failed: {error}", { error: (e as Error).message }));
      setSending(false);
    }
  }

  // Attachments need a conversation to own the uploads dir (sessions/conv-<id>/),
  // and a draft has none yet — so picking a file CREATES the conversation, uploads
  // into it, then hands off to ChatView carrying the typed text + attachments (the
  // user sends from there). Mirrors the task main-agent console's upload, adapted to
  // the ChatGPT-style lazy-create flow.
  async function pickFiles(files: File[]) {
    if (files.length === 0 || !agentKey || uploading || sending) return;
    setUploading(true);
    try {
      const c = await api.createConversation(agentKey, "", llmProfileId, workspaceId);
      const r = await api.chatUpload("session", `conv-${c.id}`, files);
      onStarted(c, { input, attachments: r.attachments });
    } catch (e) {
      toast.error(t("Upload failed: {error}", { error: (e as Error).message }));
      setUploading(false);
    }
  }

  const agentPicker = (
    <Select value={agentKey} onValueChange={setAgentKey}>
      <SelectTrigger className="h-8 w-36">
        <SelectValue placeholder={t("Select an agent…")} />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {agents.map((a) => (
            <SelectItem key={a.key} value={a.key}>
              <span className="flex items-center gap-2">
                <Bot className="size-3.5" />
                {a.name}
                {!a.builtin && (
                  <Badge variant="outline" className="px-1 py-0 text-[9px]">
                    {t("Custom")}
                  </Badge>
                )}
              </span>
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );

  return (
    <>
      {listToggle && <div className="flex shrink-0 items-center px-2 pt-2">{listToggle}</div>}
      {/* empty / landing state fills the panel */}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
        <div className="bg-primary/10 flex size-12 items-center justify-center rounded-full">
          <Bot className="text-primary size-6" />
        </div>
        <div className="text-sm font-medium">
          {t('Start a conversation with "{name}"', { name: agent?.name ?? t("Agent") })}
        </div>
        {agent?.description && <p className="text-muted-foreground max-w-md text-xs">{agent.description}</p>}
      </div>

      <Composer
        value={input}
        onChange={setInput}
        onSend={send}
        disabled={sending || uploading || !agentKey}
        placeholder={t("Type a message, @ to reference records, Enter to send")}
        leftSlot={
          <>
            <LLMProfileRow
              profiles={profiles}
              selected={llmProfileId}
              onChange={setLlmProfileId}
              disabled={sending || uploading}
            />
            {agentPicker}
          </>
        }
        onPickFiles={pickFiles}
        uploading={uploading}
      />
    </>
  );
}

function TurnRail({
  turns,
  activeSeq,
  onJump,
}: {
  turns: { seq: number; summary: string }[];
  activeSeq?: number;
  onJump: (seq: number) => void;
}) {
  if (turns.length < 2) return null;
  return (
    <nav
      aria-label={t("Jump to a message")}
      className="pointer-events-none absolute inset-y-0 left-0 z-10 flex w-8 items-center"
    >
      <div className="pointer-events-auto flex max-h-[70%] w-full flex-col items-start gap-1 overflow-y-auto py-1 pl-1.5 [scrollbar-width:none]">
        {turns.map((turn, index) => {
          const active = turn.seq === activeSeq;
          return (
            <button
              key={turn.seq}
              type="button"
              title={turn.summary}
              aria-current={active ? "location" : undefined}
              aria-label={t("Jump to message {n}", { n: index + 1 })}
              onClick={() => onJump(turn.seq)}
              className="flex h-2.5 w-6 shrink-0 items-center"
            >
              <span
                className={cn("block h-0.5 rounded-full", active ? "w-4 bg-foreground" : "w-2.5 bg-muted-foreground/45")}
              />
            </button>
          );
        })}
      </div>
    </nav>
  );
}

function BrowserDock({
  open,
  narrow,
  session,
  children,
}: {
  open: boolean;
  narrow: boolean;
  session: SharedBrowserSession;
  children: React.ReactNode;
}) {
  if (!open) return <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>;
  const view = <SharedBrowserView session={session} variant="dock" className="min-h-0 flex-1" />;
  if (narrow) {
    return (
      <ResizablePanelGroup orientation="vertical" className="min-h-0 min-w-0 flex-1">
        <ResizablePanel
          id="chat-reading-stack"
          defaultSize="58%"
          minSize="40%"
          className="flex min-h-0 min-w-0 flex-col"
        >
          {children}
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel
          id="chat-browser-stack"
          defaultSize="42%"
          minSize="28%"
          className="flex min-h-0 min-w-0 flex-col"
        >
          {view}
        </ResizablePanel>
      </ResizablePanelGroup>
    );
  }
  return (
    <ResizablePanelGroup orientation="horizontal" className="min-h-0 min-w-0 flex-1">
      <ResizablePanel id="chat-reading" defaultSize="55%" minSize="360px" className="flex min-h-0 min-w-0 flex-col">
        {children}
      </ResizablePanel>
      <ResizableHandle withHandle />
      <ResizablePanel id="chat-browser" defaultSize="45%" minSize="280px" className="flex min-h-0 min-w-0 flex-col">
        {view}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

// ChatView is the right pane for one conversation — mirrors the task detail's
// main-agent console: header with agent + live badge + token/duration meta, a
// scroll-stick transcript (chat mode), and the composer.
function ChatView({
  conv,
  agents,
  profiles,
  initial,
  onTitleMaybeChanged,
  onConvUpdated,
  listToggle,
}: {
  conv: Conversation;
  agents: Agent[];
  profiles: LLMProfile[];
  // pending text + already-uploaded attachments handed off from a draft that
  // created this conversation via the paperclip (consumed once, on mount).
  initial?: { input?: string; attachments?: ChatAttachment[] };
  onTitleMaybeChanged: () => void;
  onConvUpdated: () => void;
  // Rendered at the start of the header while the conversation list is collapsed.
  listToggle?: React.ReactNode;
}) {
  const approvalFocus = useApprovalFocus({ conversationId: conv.id });
  const [messages, setMessages] = React.useState<Activity[]>([]);
  const [running, setRunning] = React.useState(false);
  const [input, setInput] = React.useState(initial?.input ?? "");
  const [sending, setSending] = React.useState(false);
  const [stopping, setStopping] = React.useState(false);
  // Upload method 1: already-uploaded attachments (stored under sessions/conv-<id>/uploads/) are sent with the next message.
  const [attachments, setAttachments] = React.useState<ChatAttachment[]>(initial?.attachments ?? []);
  const [uploading, setUploading] = React.useState(false);
  const cursorRef = React.useRef(0); // newest loaded id — incremental-tail anchor
  const earliestRef = React.useRef(0); // earliest loaded id — reverse-pagination anchor
  const hasMoreRef = React.useRef(false); // older history remains above the loaded window
  const loadingMoreRef = React.useRef(false); // guard: one scroll-up load at a time
  const [historyLoaded, setHistoryLoaded] = React.useState(false);
  const [hasMore, setHasMore] = React.useState(false); // drives the "load earlier" hint
  const agent = agents.find((a) => a.key === conv.agent_key);
  const currentProfileId = conv.llm_profile_id ?? null;
  const side = useSideQuestions(`/api/conversations/${conv.id}`);

  async function changeProfile(id: number | null) {
    try {
      await api.updateConversationProfile(conv.id, id);
      onConvUpdated();
    } catch (e) {
      toast.error(t("Failed to switch LLM: {error}", { error: (e as Error).message }));
    }
  }

  // conversation-scoped detail fetcher for the reused Transcript renderer.
  const fetchDetail = React.useCallback((seq: number) => api.conversationMsgDetail(conv.id, seq), [conv.id]);

  // seq of the most-recent TodoWrite tool call (for the Todo popover); null if none.
  const latestTodoSeq = React.useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const a = messages[i];
      if (a.kind === "tool_use" && a.tool === "TodoWrite") return a.seq;
    }
    return null;
  }, [messages]);

  // reset + load whenever the selected conversation changes. Load only the LATEST
  // page on open — a long thread's final answer sits at the very end, so the newest
  // page shows it immediately (issue #3: opening/refresh used to load the oldest
  // page, so the completed result was missing until another message advanced the
  // cursor). Older history streams in on scroll-up (loadEarlier below).
  React.useEffect(() => {
    cursorRef.current = 0;
    earliestRef.current = 0;
    hasMoreRef.current = false;
    setHasMore(false);
    setMessages([]);
    setHistoryLoaded(false);
    setRunning(false);
    let live = true;
    api
      .conversationHistory(conv.id, 0, HISTORY_PAGE)
      .then((r) => {
        if (!live) return;
        setMessages((current) => mergeActivities(r.items, current));
        cursorRef.current = Math.max(cursorRef.current, r.cursor);
        earliestRef.current = r.items.length ? r.items[0].seq : 0;
        hasMoreRef.current = r.hasMore;
        setHasMore(r.hasMore);
        setRunning((current) => current || r.running);
        setHistoryLoaded(true);
      })
      .catch(() => {
        // A source link can retry history through its locator; ordinary chats
        // retain the existing usable empty state on a transient failure.
        if (live) setHistoryLoaded(true);
      });
    return () => {
      live = false;
    };
  }, [conv.id]);

  // A trigger or another tab may start a turn while this conversation is open.
  // A false list snapshot must not stop the tail before its final messages load.
  React.useEffect(() => {
    if (conv.running) setRunning(true);
  }, [conv.running]);

  // poll while a turn is running: pull new steps after the cursor.
  React.useEffect(() => {
    if (!running) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      let keepPolling = true;
      try {
        const r = await api.conversationMessages(conv.id, cursorRef.current);
        if (!live) return;
        if (r.items.length) {
          setMessages((prev) => mergeActivities(prev, r.items));
        }
        cursorRef.current = Math.max(cursorRef.current, r.cursor);
        keepPolling = r.running;
        setRunning(r.running);
        if (!r.running) onTitleMaybeChanged(); // first-turn auto-title landed
      } catch {
        /* transient — keep polling */
      } finally {
        // Slow responses must not overlap another poll with the same cursor.
        if (live && keepPolling) timer = setTimeout(() => void tick(), 1000);
      }
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [running, conv.id, onTitleMaybeChanged]);

  const loadFocusPage = React.useCallback(
    (before: number) => api.conversationHistory(conv.id, before, HISTORY_PAGE),
    [conv.id],
  );
  const mergeFocusPage = React.useCallback((page: { items: Activity[]; hasMore: boolean }) => {
    setMessages((prev) => mergeActivities(page.items, prev));
    earliestRef.current = page.items[0]?.seq ?? earliestRef.current;
    hasMoreRef.current = page.hasMore;
    setHasMore(page.hasMore);
  }, []);
  const focusHistory = useApprovalHistory(
    approvalFocus.state?.source,
    historyLoaded,
    messages,
    loadFocusPage,
    mergeFocusPage,
  );

  // ---- transcript auto-scroll (open → bottom; stick to bottom unless scrolled up) ----
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const atBottomRef = React.useRef(true);
  const viewport = React.useCallback(
    () => (contentRef.current?.closest('[data-slot="scroll-area-viewport"]') as HTMLElement | null) ?? null,
    [],
  );
  // Scroll-up loads one older page and prepends it, preserving the visual position
  // so the view doesn't jump (record height/offset before, restore the delta after).
  const loadEarlier = React.useCallback(async () => {
    if (loadingMoreRef.current || !hasMoreRef.current) return;
    const vp = viewport();
    if (!vp) return;
    loadingMoreRef.current = true;
    const prevH = vp.scrollHeight;
    const prevTop = vp.scrollTop;
    try {
      const r = await api.conversationHistory(conv.id, earliestRef.current, HISTORY_PAGE);
      if (r.items.length) {
        setMessages((prev) => mergeActivities(r.items, prev));
        earliestRef.current = r.items[0].seq;
      }
      hasMoreRef.current = r.hasMore;
      setHasMore(r.hasMore);
      requestAnimationFrame(() => {
        const v = viewport();
        if (v) v.scrollTop = prevTop + (v.scrollHeight - prevH);
      });
    } catch {
      /* transient — a later scroll retries */
    } finally {
      loadingMoreRef.current = false;
    }
  }, [conv.id, viewport]);
  React.useEffect(() => {
    const vp = viewport();
    if (!vp) return;
    const onScroll = () => {
      if (approvalFocus.state && !focusHistory.ready) return;
      atBottomRef.current = vp.scrollTop + vp.clientHeight >= vp.scrollHeight - 60;
      if (vp.scrollTop <= 80) void loadEarlier(); // near top → pull an older page
    };
    vp.addEventListener("scroll", onScroll, { passive: true });
    return () => vp.removeEventListener("scroll", onScroll);
  }, [viewport, loadEarlier, approvalFocus.state, focusHistory.ready]);
  // open/switch a conversation → jump to the latest (bottom)
  // biome-ignore lint/correctness/useExhaustiveDependencies: changing conversations intentionally retriggers the scroll reset.
  React.useLayoutEffect(() => {
    const vp = viewport();
    if (vp) {
      vp.scrollTop = vp.scrollHeight;
      atBottomRef.current = true;
    }
  }, [conv.id, viewport]);
  // new activity → stick to bottom only if the user is already pinned there
  // biome-ignore lint/correctness/useExhaustiveDependencies: message and running changes intentionally retrigger bottom anchoring.
  React.useLayoutEffect(() => {
    if (approvalFocus.state || !atBottomRef.current) return;
    const vp = viewport();
    if (vp) vp.scrollTop = vp.scrollHeight;
  }, [messages, running, viewport, approvalFocus.state]);

  // Per-conversation token total, live — same accounting as the main-agent
  // console: completed runs' `result` sum + the in-progress run's latest `usage`.
  const tokenTotal = React.useMemo(() => {
    let i = 0,
      o = 0,
      cr = 0;
    let li = 0,
      lo = 0,
      lcr = 0;
    let turns = 0; // agent loop turns = model call count (one kind='usage' entry each)
    for (const a of messages) {
      if (a.kind === "result") {
        i += a.input_tokens ?? 0;
        o += a.output_tokens ?? 0;
        cr += a.cache_read_tokens ?? 0;
        li = lo = lcr = 0;
      } else if (a.kind === "usage") {
        turns += 1;
        li = a.input_tokens ?? 0;
        lo = a.output_tokens ?? 0;
        lcr = a.cache_read_tokens ?? 0;
      }
    }
    const I = i + li,
      O = o + lo,
      CR = cr + lcr;
    return { i: I, o: O, cr: CR, turns, any: I + O + CR > 0 };
  }, [messages]);

  // pickFiles uploads into this conversation's session dir (sessions/conv-<id>/
  // uploads/) and queues the returned metadata to send with the next message.
  async function pickFiles(files: File[]) {
    if (files.length === 0) return;
    setUploading(true);
    try {
      const r = await api.chatUpload("session", `conv-${conv.id}`, files);
      setAttachments((prev) => [...prev, ...r.attachments]);
    } catch (e) {
      toast.error(t("Upload failed: {error}", { error: (e as Error).message }));
    } finally {
      setUploading(false);
    }
  }

  async function send() {
    const msg = input.trim();
    const atts = attachments;
    if (side.handleCommand(msg, () => setInput(""))) return;
    if ((!msg && atts.length === 0) || sending || running) return;
    setSending(true);
    setInput("");
    setAttachments([]);
    try {
      await api.sendConversationMessage(conv.id, msg, atts.length ? atts : undefined);
      // The live loop pulls the persisted human turn immediately. Sharing that
      // fetch avoids racing a separate post-send request against the poller.
      setRunning(true);
    } catch (e) {
      toast.error(t("Send failed: {error}", { error: (e as Error).message }));
      setInput(msg); // restore so the user doesn't lose their text
      setAttachments(atts); // and their attachments
    } finally {
      setSending(false);
    }
  }

  // stop aborts the in-flight run for this conversation. running flips to false on
  // the next 1s poll once the backend unwinds the agent; the trigger queue is not
  // affected — the agent's next queued fire still starts.
  async function stop() {
    if (stopping) return;
    setStopping(true);
    try {
      await api.stopConversation(conv.id);
    } catch (e) {
      toast.error(t("Stop failed: {error}", { error: (e as Error).message }));
    } finally {
      setStopping(false);
    }
  }

  const browser = useSharedBrowser();
  const dockRef = React.useRef<HTMLDivElement>(null);
  const [dockNarrow, setDockNarrow] = React.useState(false);
  const [openByConv, setOpenByConv] = React.useState<Record<number, boolean>>({});
  React.useEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    const apply = () => setDockNarrow(el.clientWidth < 680);
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const ours = browser.status.profile_scope === `session-conv-${conv.id}`;
  const captchaHere = Boolean(browser.status.captcha) && ours;
  const drivingHere = ours && !!browser.status.agent;
  const browserSessionHere = ours && running;
  const browserStart = browser.start;
  const browserKnown = browser.known;
  const browserEnabled = browser.status.enabled;
  const browserRunning = browser.status.running;
  const browserMock = browser.mock;
  const startedForRun = React.useRef<string | null>(null);
  const seenConv = React.useRef(conv.id);
  React.useEffect(() => {
    if (seenConv.current === conv.id) return;
    seenConv.current = conv.id;
    startedForRun.current = null;
    setOpenByConv((prev) => ({ ...prev, [conv.id]: false }));
  }, [conv.id]);
  React.useEffect(() => {
    if (!captchaHere && !drivingHere) return;
    setOpenByConv((prev) => (prev[conv.id] ? prev : { ...prev, [conv.id]: true }));
  }, [captchaHere, drivingHere, conv.id]);
  // ZCode-style handoff: once this conversation starts an agent run, start the
  // session-scoped visible browser before the first browser tool call. The
  // agent and operator therefore share the same profile/cookies from the start.
  React.useEffect(() => {
    if (!running) {
      startedForRun.current = null;
      return;
    }
    if (browserMock || !browserKnown || !browserEnabled || browserRunning) return;
    const key = `conv-${conv.id}`;
    if (startedForRun.current === key) return;
    startedForRun.current = key;
    void browserStart(key);
  }, [browserEnabled, browserKnown, browserMock, browserRunning, browserStart, conv.id, running]);
  React.useEffect(() => {
    if (!browserSessionHere) return;
    setOpenByConv((prev) => (prev[conv.id] ? prev : { ...prev, [conv.id]: true }));
  }, [browserSessionHere, conv.id]);
  const browserReady = browser.known && browser.status.enabled;
  const browserOpen = browserReady && !!openByConv[conv.id];
  const showBrowserPane = () => setOpenByConv((prev) => ({ ...prev, [conv.id]: true }));
  const messageScrollRef = React.useRef<HTMLDivElement>(null);
  const turns = React.useMemo(
    () => messages.filter((m) => m.kind === "user").map((m) => ({ seq: m.seq, summary: m.summary || "" })),
    [messages],
  );
  const [activeTurn, setActiveTurn] = React.useState<number | undefined>();
  React.useEffect(() => {
    const viewport = messageScrollRef.current?.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (!viewport) return;
    const update = () => {
      const top = viewport.getBoundingClientRect().top + 8;
      const nodes = viewport.querySelectorAll<HTMLElement>("[data-turn]");
      let current = nodes[0]?.dataset.turn;
      for (const node of nodes) {
        if (node.getBoundingClientRect().top <= top) current = node.dataset.turn;
      }
      if (current) setActiveTurn(Number(current));
    };
    update();
    viewport.addEventListener("scroll", update, { passive: true });
    return () => viewport.removeEventListener("scroll", update);
  }, [turns.length, conv.id]);
  const jumpToTurn = (seq: number) => {
    const viewport = messageScrollRef.current?.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]');
    const node = viewport?.querySelector<HTMLElement>(`[data-turn="${seq}"]`);
    if (!viewport || !node) return;
    const delta = node.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    viewport.scrollTo({ top: viewport.scrollTop + delta - 8, behavior: "smooth" });
    setActiveTurn(seq);
  };

  return (
    <SideQuestionWorkspace side={side} label={agent?.name ?? conv.agent_key} composerLayout="inline">
      <div ref={dockRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <BrowserDock open={browserOpen} narrow={dockNarrow} session={browser}>
          <div className="flex h-full min-h-0 min-w-0 flex-col">
            {/* header: which agent + live + token meta */}
            <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2.5">
              {listToggle}
              <Bot className="text-muted-foreground size-4 shrink-0" />
              <span className="min-w-0 max-w-48 truncate text-sm font-medium">{agent?.name ?? conv.agent_key}</span>
              <span className="text-muted-foreground hidden shrink-0 font-mono text-xs sm:inline">
                {conv.agent_key}
              </span>
              {agent && !agent.builtin && (
                <Badge variant="outline" className="shrink-0 px-1.5 py-0 text-[10px]">
                  {t("Custom")}
                </Badge>
              )}
              {agent?.description && (
                <span className="text-muted-foreground min-w-0 truncate text-xs">{agent.description}</span>
              )}
              {running && <LiveBadge />}
              <SideQuestionButton side={side} />
              {browser.known && browser.status.enabled && (
                <ChatBrowserBar
                  session={browser}
                  conversationId={conv.id}
                  paneOpen={browserOpen}
                  onOpenPane={showBrowserPane}
                  onTogglePane={() => setOpenByConv((prev) => ({ ...prev, [conv.id]: !prev[conv.id] }))}
                  sessionId={`conv-${conv.id}`}
                  compact
                />
              )}
              <div className="text-muted-foreground ml-auto flex min-w-0 max-w-full items-center justify-end gap-x-3 gap-y-1 text-xs max-sm:w-full max-sm:flex-wrap">
                {tokenTotal.turns > 0 && (
                  <span title={t("Agent loop turns (model calls)")} className="tabular-nums">
                    {t("{count} turns", { count: tokenTotal.turns })}
                  </span>
                )}
                {tokenTotal.any && (
                  <span title={t("input / cache(read) / output tokens")} className="min-w-0 truncate tabular-nums">
                    {t("input {input} · cache {cache} · output {output}", {
                      input: formatTokens(tokenTotal.i),
                      cache: formatTokens(tokenTotal.cr),
                      output: formatTokens(tokenTotal.o),
                    })}
                  </span>
                )}
              </div>
            </div>

            <ApprovalExecutionFocus focus={approvalFocus} history={focusHistory} />

            {/* messages */}
            <div ref={messageScrollRef} className="relative min-h-0 min-w-0 flex-1">
              <TurnRail turns={turns} activeSeq={activeTurn} onJump={jumpToTurn} />
              <ScrollArea type="auto" className="h-full min-h-0 min-w-0 [&_[data-slot=scroll-area-viewport]>div]:block!">
              <div className={cn("min-w-0 max-w-full py-3 pr-4", turns.length >= 2 ? "pl-8" : "px-4")} ref={contentRef}>
                {messages.length === 0 && !running ? (
                  <div className="text-muted-foreground py-10 text-center text-sm">
                    {t('Start a conversation with "{name}"', { name: agent?.name ?? conv.agent_key })}
                  </div>
                ) : (
                  <>
                    {hasMore && (
                      <div className="text-muted-foreground/70 pb-2 text-center text-[11px]">
                        {t("Scroll up to load earlier messages…")}
                      </div>
                    )}
                    <Transcript
                      activity={messages}
                      live={running}
                      chat
                      fetchDetail={fetchDetail}
                      focusedSeq={focusHistory.ready ? approvalFocus.state?.source?.seq : undefined}
                      onFocusBrowser={showBrowserPane}
                    />
                  </>
                )}
              </div>
              </ScrollArea>
            </div>

            <div className="shrink-0">
            <Composer
              value={input}
              onChange={setInput}
              onSend={send}
              disabled={running || sending}
              allowBtw
              placeholder={
                running
                  ? t("Agent is replying; type /btw to ask a side question…")
                  : t("Type a message, @ to reference records, Enter to send")
              }
              running={running}
              onStop={stop}
              stopDisabled={stopping}
              attachments={attachments}
              onPickFiles={pickFiles}
              onRemoveAttachment={(path) => setAttachments((p) => p.filter((x) => x.path !== path))}
              uploading={uploading}
              leftSlot={
                <LLMProfileRow
                  profiles={profiles}
                  selected={currentProfileId}
                  onChange={changeProfile}
                  disabled={running || sending}
                  rightSlot={<TodoPopover seq={latestTodoSeq} fetchDetail={fetchDetail} />}
                />
              }
            />
            {browser.known && !browser.status.enabled && (
              <p className="px-3 pb-2 text-xs text-muted-foreground">
                {t("The shared browser is off, so this chat uses a browser you cannot see.")}
              </p>
            )}
            </div>
          </div>
        </BrowserDock>
      </div>
    </SideQuestionWorkspace>
  );
}

// ConversationItem is one row in the left rail: title, agent subtitle, inline
// rename, pin marker, and a compact action menu. Rows nested under an agent
// group drop the agent subtitle (showAgent=false) — the header already says it.
const ConversationItem = React.memo(function ConversationItem({
  conv,
  agent,
  workspaces,
  showAgent = true,
  active,
  renaming,
  renameText,
  onSelect,
  onStartRename,
  onRenameText,
  onCommitRename,
  onCancelRename,
  onTogglePinned,
  onMoveToWorkspace,
  onDelete,
  selectionMode,
  selectedForDelete,
  onSelectedForDeleteChange,
}: {
  conv: Conversation;
  agent?: Agent;
  workspaces: Workspace[];
  showAgent?: boolean;
  active: boolean;
  renaming: boolean;
  renameText: string;
  onSelect: (id: number) => void;
  onStartRename: (conversation: Conversation) => void;
  onRenameText: (v: string) => void;
  onCommitRename: (id: number, title: string) => void;
  onCancelRename: () => void;
  onTogglePinned: (conversation: Conversation) => void;
  onMoveToWorkspace: (conversation: Conversation, workspaceID: number | null) => void;
  onDelete: (id: number) => void;
  selectionMode: boolean;
  selectedForDelete: boolean;
  onSelectedForDeleteChange: (id: number, checked: boolean) => void;
}) {
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const renameInputRef = React.useRef<HTMLInputElement>(null);
  const cancelRenameRef = React.useRef(false);
  const pinned = conversationIsPinned(conv);

  React.useEffect(() => {
    if (!renaming) return;
    cancelRenameRef.current = false;
    renameInputRef.current?.focus();
    renameInputRef.current?.select();
  }, [renaming]);

  return (
    <div
      className={cn(
        "group flex min-w-0 items-center gap-1 rounded-md pr-1 transition-colors",
        active ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
      )}
    >
      {selectionMode && (
        <Checkbox
          checked={selectedForDelete}
          onCheckedChange={(checked) => onSelectedForDeleteChange(conv.id, checked === true)}
          aria-label={t('Select conversation "{title}"', { title: conv.title || t("New conversation") })}
          className="ml-1 shrink-0"
        />
      )}
      {renaming ? (
        <input
          ref={renameInputRef}
          value={renameText}
          onChange={(e) => onRenameText(e.target.value)}
          onBlur={() => {
            if (!cancelRenameRef.current) onCommitRename(conv.id, renameText);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") onCommitRename(conv.id, renameText);
            if (e.key === "Escape") {
              e.preventDefault();
              cancelRenameRef.current = true;
              onCancelRename();
            }
          }}
          className="border-input bg-background min-w-0 flex-1 rounded-md border px-2 py-1 text-sm"
        />
      ) : (
        <button
          type="button"
          onClick={() => onSelect(conv.id)}
          onDoubleClick={() => onStartRename(conv)}
          title={t("Double-click to rename")}
          className="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {pinned && <PinIcon className="text-primary size-3 shrink-0" aria-label={t("Pinned")} />}
            <div className="truncate text-sm">{conv.title || t("New conversation")}</div>
            {conv.running ? (
              <Badge variant="secondary" className="shrink-0 gap-1" title={t("Agent is running")}>
                <Spinner className="size-3" aria-hidden="true" />
                {t("Running")}
              </Badge>
            ) : null}
          </div>
          <div className="text-muted-foreground flex min-w-0 items-center gap-1 text-[11px]">
            {showAgent && (
              <>
                <Bot className="size-3 shrink-0" />
                <span className="min-w-0 truncate">{agent?.name ?? conv.agent_key}</span>
                <span className="shrink-0">·</span>
              </>
            )}
            <span className="shrink-0">
              {new Date(conv.created_at).toLocaleDateString(intlLocale, {
                month: "numeric",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
            <span className="shrink-0 opacity-60">#{conv.id}</span>
          </div>
        </button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground shrink-0"
            aria-label={t('Manage conversation "{title}"', { title: conv.title || t("New conversation") })}
          >
            <MoreHorizontalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuGroup>
            <DropdownMenuItem onSelect={() => onStartRename(conv)}>
              <PencilIcon />
              {t("Rename")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onTogglePinned(conv)}>
              {pinned ? <PinOffIcon /> : <PinIcon />}
              {pinned ? t("Unpin") : t("Pin")}
            </DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <FolderInputIcon />
                {t("Move to workspace")}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuRadioGroup
                  value={conv.workspace_id ? String(conv.workspace_id) : "none"}
                  onValueChange={(value) => onMoveToWorkspace(conv, value === "none" ? null : Number(value))}
                >
                  <DropdownMenuRadioItem value="none">{t("Unfiled")}</DropdownMenuRadioItem>
                  {workspaces.map((workspace) => (
                    <DropdownMenuRadioItem key={workspace.id} value={String(workspace.id)}>
                      {workspace.name}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)}>
              <Trash2Icon />
              {t("Delete")}
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('Delete conversation "{title}"?', { title: conv.title || t("New conversation") })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t("This action cannot be undone.")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => onDelete(conv.id)}>{t("Delete")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
});

// WorkspaceGroupHeader is the sticky divider above one workspace's rows:
// collapse chevron, target name, the bound domain, row count, and (for a real
// workspace) a menu with rename/delete.
function WorkspaceGroupHeader({
  group,
  collapsed,
  hasActive,
  onToggle,
  onRename,
  onDelete,
}: {
  group: WorkspaceGroup;
  collapsed: boolean;
  hasActive: boolean;
  onToggle: (key: string) => void;
  onRename?: () => void;
  onDelete?: () => void;
}) {
  return (
    <div
      className={cn(
        "sticky top-0 z-10 flex min-w-0 items-center gap-1 rounded-md bg-card px-1.5 py-1 text-[11px] font-medium transition-colors",
        collapsed && hasActive ? "text-foreground" : "text-muted-foreground",
      )}
    >
      <button
        type="button"
        onClick={() => onToggle(group.key)}
        aria-expanded={!collapsed}
        title={collapsed ? t('Expand "{name}"', { name: group.name }) : t('Collapse "{name}"', { name: group.name })}
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left hover:text-foreground"
      >
        <ChevronRightIcon className={cn("size-3 shrink-0 transition-transform", !collapsed && "rotate-90")} />
        <Globe className="size-3 shrink-0" />
        <span className="min-w-0 shrink-0 truncate">{group.name}</span>
        {group.target && (
          <span className="text-muted-foreground/70 min-w-0 flex-1 truncate font-normal">· {group.target}</span>
        )}
        {!group.target && <span className="min-w-0 flex-1" />}
        {collapsed && hasActive && (
          <span
            className="size-1.5 shrink-0 rounded-full bg-primary"
            title={t("The current conversation is in this group")}
          />
        )}
        {group.runningCount > 0 && (
          <Spinner
            className="size-3 shrink-0"
            aria-label={t("{count} conversations running", { count: group.runningCount })}
          />
        )}
        <span className="shrink-0 tabular-nums opacity-60">{group.conversations.length}</span>
      </button>
      {(onRename ?? onDelete) && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground shrink-0"
              aria-label={t('Manage workspace "{name}"', { name: group.name })}
            >
              <MoreHorizontalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuGroup>
              {onRename && (
                <DropdownMenuItem onSelect={onRename}>
                  <PencilIcon />
                  {t("Rename")}
                </DropdownMenuItem>
              )}
              {onDelete && (
                <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                  <Trash2Icon />
                  {t("Delete")}
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

export default function ChatPage() {
  const [agents, setAgents] = React.useState<Agent[]>([]);
  const [profiles, setProfiles] = React.useState<LLMProfile[]>([]);
  const [convs, setConvs] = React.useState<Conversation[]>([]);
  const [workspaces, setWorkspaces] = React.useState<Workspace[]>([]);
  // Sidebar filter: null = every workspace, "none" = 未归类 only, "w:<id>" = one.
  const [workspaceID] = useQueryState("w", "");
  const workspaceFilter = /^\d+$/.test(workspaceID) || workspaceID === "none" ? workspaceID : null;
  const [creatingWorkspace, setCreatingWorkspace] = React.useState(false);
  // Recorder-only "Tool trigger · …" threads are hidden by default; this toggle
  // brings the collapsed Auto records bucket back when it is actually needed.
  const [showAutoRecords, setShowAutoRecords] = React.useState(false);
  const [conversationID] = useQueryState("c", "");
  const selectedId = /^[1-9]\d*$/.test(conversationID) ? Number(conversationID) : null;
  const setSelectedId = React.useCallback((next: React.SetStateAction<number | null>) => {
    const raw = new URLSearchParams(window.location.search).get("c");
    const current = raw && /^[1-9]\d*$/.test(raw) ? Number(raw) : null;
    const id = typeof next === "function" ? next(current) : next;
    if (id !== current) updateQuery({ c: id === null ? "" : String(id), approval: null });
  }, []);
  const [approvalID] = useQueryState("approval", "");
  const sourceRequested = Boolean(approvalID);
  const [convsLoaded, setConvsLoaded] = React.useState(false);
  const selectConversation = React.useCallback(
    (id: number | null) => {
      setSelectedId(id);
    },
    [setSelectedId],
  );

  const [renamingId, setRenamingId] = React.useState<number | null>(null);
  const [renameText, setRenameText] = React.useState("");
  const [selectedConversationIds, setSelectedConversationIds] = React.useState<Set<number>>(() => new Set());
  // selectionMode gates the multi-select UI: off by default (clean list, no
  // checkboxes); the header "Select" button turns it on, "Done" turns it off and
  // clears the selection.
  const [selectionMode, setSelectionMode] = React.useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = React.useState(false);
  const [bulkDeleting, setBulkDeleting] = React.useState(false);
  const [visibleConversationCount, setVisibleConversationCount] = React.useState(CONVERSATION_LIST_PAGE);
  // Collapsed agent groups. Hydrated from localStorage after mount (not a lazy
  // useState init) so the server and client render the same first pass.
  const [collapsedAgents, setCollapsedAgents] = React.useState<Set<string>>(() => new Set());
  // Conversation list column folded away (hydrated after mount, same reason).
  const [listCollapsed, setListCollapsed] = React.useState(false);
  // Pending text + uploaded attachments handed off from a draft that created a
  // conversation via the paperclip, keyed by the new conversation id (consumed once
  // by ChatView on mount; ids never repeat, so leftover entries are harmless).
  const [pendingByConv, setPendingByConv] = React.useState<
    Record<number, { input?: string; attachments?: ChatAttachment[] }>
  >({});

  const conversationListSeq = React.useRef(0);
  const reloadConvs = React.useCallback(async () => {
    const seq = ++conversationListSeq.current;
    try {
      const items = await api.conversations();
      if (seq === conversationListSeq.current) {
        setConvs(items);
        setConvsLoaded(true);
      }
    } catch {
      // Preserve the selected transcript and list on a transient poll failure.
    }
  }, []);
  const reloadWorkspaces = React.useCallback(async () => {
    try {
      setWorkspaces(await api.workspaces());
    } catch {
      /* The sidebar still renders the 未归类 bucket without the workspace list. */
    }
  }, []);
  React.useEffect(() => {
    void reloadWorkspaces();
  }, [reloadWorkspaces]);
  const openWorkspaceFolder = React.useCallback(async () => {
    if (creatingWorkspace) return;
    let dir = "";
    try {
      const picker = (window as Window & { artex?: { pickFolder?: () => Promise<string> } }).artex;
      dir = picker?.pickFolder
        ? await picker.pickFolder()
        : window.prompt(t("Folder path (for example C:\\work\\target)")) || "";
    } catch (e) {
      toast.error(t("Open folder failed: {error}", { error: (e as Error).message }));
      return;
    }
    dir = dir.trim();
    if (!dir) return;
    const normalized = dir.replace(/[\\/]+$/, "").toLowerCase();
    const existing = workspaces.find(
      (workspace) => workspace.root_path && workspace.root_path.replace(/[\\/]+$/, "").toLowerCase() === normalized,
    );
    if (existing) {
      updateQuery({ w: String(existing.id) });
      toast.success(t('Opened folder "{name}"', { name: existing.name }));
      return;
    }
    setCreatingWorkspace(true);
    try {
      const name =
        dir
          .split(/[\\/]+/)
          .filter(Boolean)
          .pop() || dir;
      const ws = await api.createWorkspace(name, "", "", dir);
      setWorkspaces((current) => [ws, ...current]);
      updateQuery({ w: String(ws.id) });
      toast.success(t('Opened folder "{name}"', { name: ws.name }));
    } catch (e) {
      toast.error(t("Open folder failed: {error}", { error: (e as Error).message }));
    } finally {
      setCreatingWorkspace(false);
    }
  }, [creatingWorkspace, workspaces]);

  // Workspace editing (rename / retarget) and deletion share the same dialog.
  const [editingWorkspace, setEditingWorkspace] = React.useState<Workspace | null>(null);
  const [editWorkspaceName, setEditWorkspaceName] = React.useState("");
  const [editWorkspaceTarget, setEditWorkspaceTarget] = React.useState("");
  const [savingWorkspace, setSavingWorkspace] = React.useState(false);
  const [deletingWorkspace, setDeletingWorkspace] = React.useState<Workspace | null>(null);
  const [deletingWorkspaceBusy, setDeletingWorkspaceBusy] = React.useState(false);

  const openWorkspaceEditor = React.useCallback((workspace: Workspace) => {
    setEditingWorkspace(workspace);
    setEditWorkspaceName(workspace.name);
    setEditWorkspaceTarget(workspace.target);
  }, []);

  const saveWorkspace = React.useCallback(async () => {
    if (!editingWorkspace || savingWorkspace) return;
    setSavingWorkspace(true);
    try {
      const updated = await api.updateWorkspace(editingWorkspace.id, {
        name: editWorkspaceName.trim(),
        target: editWorkspaceTarget.trim(),
      });
      setWorkspaces((current) => current.map((ws) => (ws.id === updated.id ? updated : ws)));
      setEditingWorkspace(null);
      toast.success(t("Workspace saved"));
    } catch (e) {
      toast.error(t("Save workspace failed: {error}", { error: (e as Error).message }));
    } finally {
      setSavingWorkspace(false);
    }
  }, [editingWorkspace, editWorkspaceName, editWorkspaceTarget, savingWorkspace]);

  const removeWorkspace = React.useCallback(async () => {
    if (!deletingWorkspace || deletingWorkspaceBusy) return;
    setDeletingWorkspaceBusy(true);
    try {
      await api.deleteWorkspace(deletingWorkspace.id);
      setWorkspaces((current) => current.filter((ws) => ws.id !== deletingWorkspace.id));
      if (workspaceFilter === String(deletingWorkspace.id)) updateQuery({ w: "", approval: null });
      setDeletingWorkspace(null);
      void reloadConvs();
      toast.success(t("Workspace deleted"));
    } catch (e) {
      toast.error(t("Delete workspace failed: {error}", { error: (e as Error).message }));
    } finally {
      setDeletingWorkspaceBusy(false);
    }
  }, [deletingWorkspace, deletingWorkspaceBusy, workspaceFilter, reloadConvs]);

  const moveConversation = React.useCallback(
    async (conversation: Conversation, workspaceID: number | null) => {
      try {
        await api.setConversationWorkspace(conversation.id, workspaceID);
        await reloadConvs();
        void reloadWorkspaces();
      } catch (e) {
        toast.error(t("Move conversation failed: {error}", { error: (e as Error).message }));
      }
    },
    [reloadConvs, reloadWorkspaces],
  );
  React.useEffect(() => {
    api
      .agents()
      .then(setAgents)
      .catch(() => {
        /* Agent metadata is optional for rendering an existing conversation. */
      });
    api
      .llmProfiles()
      .then(setProfiles)
      .catch(() => {
        /* The conversation remains usable without profile labels. */
      });
    const reloadProfiles = () => {
      api
        .llmProfiles()
        .then(setProfiles)
        .catch(() => {
          /* Keep the last list if the refresh fails. */
        });
    };
    window.addEventListener(LLM_PROFILES_CHANGED, reloadProfiles);
    return () => window.removeEventListener(LLM_PROFILES_CHANGED, reloadProfiles);
  }, []);

  // One list poll supplies runtime state for all sidebar rows, including the
  // unselected ones. Await completion so slow requests do not overlap.
  React.useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      await reloadConvs();
      if (!disposed) timer = setTimeout(() => void poll(), 2000);
    }
    void poll();
    return () => {
      disposed = true;
      conversationListSeq.current++;
      clearTimeout(timer);
    };
  }, [reloadConvs]);

  React.useEffect(() => {
    setSelectedConversationIds((current) => {
      if (current.size === 0) return current;
      const live = new Set(convs.map((conversation) => conversation.id));
      const next = new Set([...current].filter((id) => live.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [convs]);

  React.useEffect(() => {
    const raw = getLocalStorageValue(COLLAPSED_AGENTS_KEY);
    if (!raw) return;
    try {
      const keys = JSON.parse(raw);
      if (Array.isArray(keys))
        setCollapsedAgents(new Set(keys.filter((key): key is string => typeof key === "string")));
    } catch {
      // Corrupted entry → start with everything expanded.
    }
  }, []);

  const toggleGroupCollapsed = React.useCallback((key: string) => {
    setCollapsedAgents((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      setLocalStorageValue(COLLAPSED_AGENTS_KEY, JSON.stringify([...next]));
      return next;
    });
  }, []);

  React.useEffect(() => {
    if (getLocalStorageValue(CONVERSATION_LIST_COLLAPSED_KEY) === "1") setListCollapsed(true);
  }, []);

  const toggleConversationList = React.useCallback(() => {
    setListCollapsed((current) => {
      const next = !current;
      setLocalStorageValue(CONVERSATION_LIST_COLLAPSED_KEY, next ? "1" : "0");
      return next;
    });
  }, []);

  const listToggle = (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      className="text-muted-foreground shrink-0"
      onClick={toggleConversationList}
      title={listCollapsed ? t("Expand conversation list") : t("Collapse conversation list")}
      aria-label={listCollapsed ? t("Expand conversation list") : t("Collapse conversation list")}
      aria-expanded={!listCollapsed}
      aria-controls={CONVERSATION_LIST_ID}
    >
      {listCollapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
    </Button>
  );

  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has("c")) {
      const saved = getLocalStorageValue(LAST_CONVERSATION_KEY);
      updateQuery({ c: saved && /^[1-9]\d*$/.test(saved) ? saved : "" }, "replace");
    }
  }, []);
  React.useEffect(() => {
    if (selectedId !== null) setLocalStorageValue(LAST_CONVERSATION_KEY, String(selectedId));
    else removeLocalStorageValue(LAST_CONVERSATION_KEY);
  }, [selectedId]);

  const selected = React.useMemo(() => convs.find((c) => c.id === selectedId) ?? null, [convs, selectedId]);
  const agentByKey = React.useMemo(() => new Map(agents.map((agent) => [agent.key, agent])), [agents]);
  const workspaceByID = React.useMemo(
    () => new Map(workspaces.map((workspace) => [workspace.id, workspace])),
    [workspaces],
  );
  const filteredConversations = React.useMemo(
    () =>
      workspaceFilter === null
        ? convs
        : convs.filter(
            (conversation) =>
              (conversation.workspace_id ? String(conversation.workspace_id) : "none") === workspaceFilter,
          ),
    [convs, workspaceFilter],
  );
  const visibleConversations = React.useMemo(
    () => filteredConversations.slice(0, visibleConversationCount),
    [filteredConversations, visibleConversationCount],
  );
  // Pinned rows stay a flat block above the groups (server order = pinned_at DESC);
  // everything else is bucketed per workspace, most-recently-active first.
  const pinnedConversations = React.useMemo(
    () => visibleConversations.filter(conversationIsPinned),
    [visibleConversations],
  );
  // Report-writer "Tool trigger · …" threads are recorder output; they collapse
  // into one auto-records bucket instead of cluttering a workspace. Hidden by
  // default so the rail only shows conversations the user actually started.
  const triggeredConversations = React.useMemo(
    () => (showAutoRecords ? visibleConversations.filter(isTriggeredConversation) : []),
    [visibleConversations, showAutoRecords],
  );
  const listTotal = React.useMemo(
    () => convs.filter((c) => !isTriggeredConversation(c) || showAutoRecords).length,
    [convs, showAutoRecords],
  );
  const workspaceGroups = React.useMemo(
    () =>
      groupByWorkspace(
        visibleConversations.filter((c) => !conversationIsPinned(c) && !isTriggeredConversation(c)),
        workspaceByID,
      ),
    [visibleConversations, workspaceByID],
  );
  // conversation agents: custom agents + conversational built-ins (role=assistant,
  // e.g. Auto / penetration testing). The orchestration built-ins (goals/planner/mainagent/worker)
  // are task-specific and stay hidden from the chat page.
  const chatAgents = React.useMemo(() => agents.filter((a) => !a.builtin || a.role === "assistant"), [agents]);
  const conversationCountLabel =
    workspaceFilter === null
      ? t("{count} total", { count: listTotal })
      : `${filteredConversations.length} / ${convs.length}`;

  function changeWorkspaceFilter(key: string | null) {
    const next = key?.startsWith("w:") ? key.slice(2) : key;
    updateQuery({ w: next ?? "", approval: null });
    if (selectedId !== null) {
      const conversation = convs.find((c) => c.id === selectedId);
      if (conversation) {
        const keyOf = conversation.workspace_id ? String(conversation.workspace_id) : "none";
        if (next !== null && keyOf !== next) selectConversation(null);
      }
    }
    setVisibleConversationCount(CONVERSATION_LIST_PAGE);
    setSelectedConversationIds(new Set());
    setBulkDeleteOpen(false);
    setRenamingId(null);
  }

  const selectedConversationCount = selectedConversationIds.size;
  const allConversationsSelected =
    filteredConversations.length > 0 && selectedConversationCount === filteredConversations.length;
  const someConversationsSelected = selectedConversationCount > 0 && !allConversationsSelected;
  let conversationHeaderChecked: boolean | "indeterminate" = false;
  if (allConversationsSelected) conversationHeaderChecked = true;
  else if (someConversationsSelected) conversationHeaderChecked = "indeterminate";

  const toggleConversationSelected = React.useCallback((id: number, checked: boolean) => {
    setSelectedConversationIds((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  function toggleAllConversations(checked: boolean) {
    setSelectedConversationIds(
      checked ? new Set(filteredConversations.map((conversation) => conversation.id)) : new Set(),
    );
  }

  function exitSelectionMode() {
    setSelectionMode(false);
    setSelectedConversationIds(new Set());
  }

  const del = React.useCallback(
    async (id: number) => {
      try {
        await api.deleteConversation(id);
        setSelectedId((current) => (current === id ? null : current));
        setSelectedConversationIds((current) => {
          if (!current.has(id)) return current;
          const next = new Set(current);
          next.delete(id);
          return next;
        });
        void reloadConvs();
      } catch (e) {
        toast.error(t("Delete failed: {error}", { error: (e as Error).message }));
      }
    },
    [reloadConvs, setSelectedId],
  );

  async function deleteSelectedConversations() {
    const ids = [...selectedConversationIds];
    if (ids.length === 0 || bulkDeleting) return;
    setBulkDeleting(true);
    const deleted = new Set<number>();
    const failed: { id: number; error: string }[] = [];
    try {
      for (let offset = 0; offset < ids.length; offset += 100) {
        const result = await api.deleteConversations(ids.slice(offset, offset + 100));
        for (const item of result.items) {
          if (item.ok) deleted.add(item.id);
          else failed.push({ id: item.id, error: item.error ?? t("conversation not found") });
        }
      }
      if (deleted.has(selectedId ?? -1)) selectConversation(null);
      setSelectedConversationIds((current) => {
        const next = new Set(current);
        for (const id of deleted) next.delete(id);
        return next;
      });
      if (deleted.size > 0) toast.success(t("Deleted {count} conversations", { count: deleted.size }));
      if (failed.length > 0) {
        const details = failed
          .slice(0, 3)
          .map((item) => `#${item.id} (${item.error})`)
          .join("; ");
        toast.error(
          t("Failed to delete {count} conversations: {details}", {
            count: failed.length,
            details: failed.length > 3 ? t("{items} etc.", { items: details }) : details,
          }),
        );
      }
      setBulkDeleteOpen(false);
      // Fully successful → return to the clean list; keep selection mode on if
      // some failed so the user can retry the remaining ones.
      if (failed.length === 0) setSelectionMode(false);
      void reloadConvs();
    } catch (error) {
      toast.error(t("Bulk delete failed: {error}", { error: (error as Error).message }));
      void reloadConvs();
    } finally {
      setBulkDeleting(false);
    }
  }

  const togglePinned = React.useCallback(
    async (conversation: Conversation) => {
      const pinned = conversationIsPinned(conversation);
      try {
        await api.pinConversation(conversation.id, !pinned);
        void reloadConvs();
      } catch (e) {
        const error = (e as Error).message;
        toast.error(pinned ? t("Failed to unpin: {error}", { error }) : t("Failed to pin: {error}", { error }));
      }
    },
    [reloadConvs],
  );

  const startRename = React.useCallback((c: Conversation) => {
    setRenamingId(c.id);
    setRenameText(c.title || "");
  }, []);
  const commitRename = React.useCallback(
    async (id: number, value: string) => {
      const title = value.trim();
      setRenamingId(null);
      if (!title) return;
      try {
        await api.renameConversation(id, title);
        void reloadConvs();
      } catch (e) {
        toast.error(t("Rename failed: {error}", { error: (e as Error).message }));
      }
    },
    [reloadConvs],
  );
  const cancelRename = React.useCallback(() => setRenamingId(null), []);

  return (
    <div
      data-content-padding="false"
      className="flex h-[calc(100svh-3rem)] max-h-[calc(100svh-3rem)] min-h-0 min-w-0 flex-col overflow-hidden"
    >
      <div
        className={cn(
          "grid min-h-0 min-w-0 flex-1 grid-cols-1 md:grid-rows-[minmax(0,1fr)]",
          listCollapsed
            ? "grid-rows-[minmax(0,1fr)] md:grid-cols-[minmax(0,1fr)]"
            : "grid-rows-[minmax(10rem,15rem)_minmax(0,1fr)] md:grid-cols-[18rem_minmax(0,1fr)]",
        )}
      >
        {/* left: conversation list */}
        <div
          id={CONVERSATION_LIST_ID}
          className={cn(
            "bg-card min-h-0 min-w-0 flex-col overflow-hidden border-b md:border-r md:border-b-0",
            listCollapsed ? "hidden" : "flex",
          )}
        >
          <div className="flex shrink-0 flex-col gap-2 border-b p-2">
            <div className="flex items-center gap-1">
              <Button size="sm" className="min-w-0 flex-1" onClick={() => selectConversation(null)}>
                <PlusIcon /> {t("New conversation")}
              </Button>
              {!listCollapsed && listToggle}
            </div>
            <div className="flex items-center gap-1">
              <Select
                value={workspaceFilter === null ? "all" : workspaceFilter === "none" ? "none" : `w:${workspaceFilter}`}
                onValueChange={(value) => changeWorkspaceFilter(value === "all" ? null : value)}
                disabled={bulkDeleting}
              >
                <SelectTrigger size="sm" className="w-full min-w-0" aria-label={t("Filter conversations by workspace")}>
                  <Globe />
                  <SelectValue placeholder={t("All workspaces")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">{t("All workspaces")}</SelectItem>
                    {workspaces.map((workspace) => (
                      <SelectItem key={workspace.id} value={`w:${workspace.id}`}>
                        {workspace.name} ({workspace.conversation_count})
                      </SelectItem>
                    ))}
                    <SelectItem value="none">{t("Unfiled")}</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="shrink-0 px-2"
                onClick={() => void openWorkspaceFolder()}
                title={t("Open folder")}
                aria-label={t("Open folder")}
                disabled={creatingWorkspace}
              >
                {creatingWorkspace ? <Spinner /> : <FolderPlus />}
              </Button>
            </div>
            {convs.some(isTriggeredConversation) && (
              <div className="flex items-center gap-1 px-1">
                <span className="text-muted-foreground min-w-0 flex-1 text-[11px]">{t("Auto records")}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-1.5 text-muted-foreground"
                  onClick={() => setShowAutoRecords((value) => !value)}
                  title={showAutoRecords ? t("Hide auto records") : t("Show auto records")}
                  aria-label={showAutoRecords ? t("Hide auto records") : t("Show auto records")}
                >
                  {showAutoRecords ? <EyeOffIcon className="size-3.5" /> : <EyeIcon className="size-3.5" />}
                </Button>
              </div>
            )}
            {convs.length > 0 &&
              (selectionMode ? (
                <div className="flex items-center gap-2 px-1">
                  <Checkbox
                    checked={conversationHeaderChecked}
                    onCheckedChange={(checked) => toggleAllConversations(checked === true)}
                    aria-label={t("Select all conversations matching the current filter")}
                    disabled={filteredConversations.length === 0 || bulkDeleting}
                  />
                  <span className="text-muted-foreground min-w-0 flex-1 text-xs tabular-nums">
                    {selectedConversationCount > 0
                      ? t("{count} selected", { count: selectedConversationCount })
                      : conversationCountLabel}
                  </span>
                  {selectedConversationCount > 0 && (
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={bulkDeleting}
                      onClick={() => setBulkDeleteOpen(true)}
                    >
                      <Trash2Icon data-icon="inline-start" />
                      {t("Delete")}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={exitSelectionMode}>
                    {t("Done")}
                  </Button>
                </div>
              ) : (
                <div className="flex items-center gap-2 px-1">
                  <span className="text-muted-foreground min-w-0 flex-1 text-xs tabular-nums">
                    {conversationCountLabel}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-muted-foreground"
                    onClick={() => setSelectionMode(true)}
                    disabled={filteredConversations.length === 0}
                  >
                    <ListChecksIcon data-icon="inline-start" />
                    {t("Select")}
                  </Button>
                </div>
              ))}
          </div>
          <ScrollArea
            key={workspaceFilter ?? "all"}
            type="auto"
            className="min-h-0 min-w-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:block!"
          >
            <div className="flex min-w-0 flex-col gap-0.5 p-2">
              {filteredConversations.length === 0 && (
                <p className="text-muted-foreground px-2 py-6 text-center text-xs">
                  {workspaceFilter === null ? t("No conversations yet") : t("No conversations in this workspace")}
                </p>
              )}
              {pinnedConversations.map((c) => (
                <ConversationItem
                  key={c.id}
                  conv={c}
                  agent={agentByKey.get(c.agent_key)}
                  workspaces={workspaces}
                  active={selectedId === c.id}
                  renaming={renamingId === c.id}
                  renameText={renamingId === c.id ? renameText : ""}
                  onSelect={selectConversation}
                  onStartRename={startRename}
                  onRenameText={setRenameText}
                  onCommitRename={commitRename}
                  onCancelRename={cancelRename}
                  onTogglePinned={togglePinned}
                  onMoveToWorkspace={moveConversation}
                  onDelete={del}
                  selectionMode={selectionMode}
                  selectedForDelete={selectedConversationIds.has(c.id)}
                  onSelectedForDeleteChange={toggleConversationSelected}
                />
              ))}
              {workspaceGroups.map((group) => {
                const collapsed = collapsedAgents.has(group.key);
                const workspace = group.key.startsWith("w:")
                  ? workspaceByID.get(Number(group.key.slice(2)))
                  : undefined;
                return (
                  <React.Fragment key={group.key}>
                    <WorkspaceGroupHeader
                      group={group}
                      collapsed={collapsed}
                      hasActive={group.conversations.some((c) => c.id === selectedId)}
                      onToggle={toggleGroupCollapsed}
                      onRename={workspace ? () => openWorkspaceEditor(workspace) : undefined}
                      onDelete={workspace ? () => setDeletingWorkspace(workspace) : undefined}
                    />
                    {!collapsed &&
                      group.conversations.map((c) => (
                        <ConversationItem
                          key={c.id}
                          conv={c}
                          agent={agentByKey.get(c.agent_key)}
                          workspaces={workspaces}
                          showAgent={false}
                          active={selectedId === c.id}
                          renaming={renamingId === c.id}
                          renameText={renamingId === c.id ? renameText : ""}
                          onSelect={selectConversation}
                          onStartRename={startRename}
                          onRenameText={setRenameText}
                          onCommitRename={commitRename}
                          onCancelRename={cancelRename}
                          onTogglePinned={togglePinned}
                          onMoveToWorkspace={moveConversation}
                          onDelete={del}
                          selectionMode={selectionMode}
                          selectedForDelete={selectedConversationIds.has(c.id)}
                          onSelectedForDeleteChange={toggleConversationSelected}
                        />
                      ))}
                  </React.Fragment>
                );
              })}
              {triggeredConversations.length > 0 && (
                <React.Fragment>
                  <WorkspaceGroupHeader
                    group={{
                      key: "auto-records",
                      name: t("Auto records"),
                      target: "",
                      conversations: triggeredConversations,
                      runningCount: triggeredConversations.filter((c) => c.running).length,
                    }}
                    collapsed={!collapsedAgents.has("auto-records")}
                    hasActive={triggeredConversations.some((c) => c.id === selectedId)}
                    onToggle={toggleGroupCollapsed}
                  />
                  {collapsedAgents.has("auto-records") &&
                    triggeredConversations.map((c) => (
                      <ConversationItem
                        key={c.id}
                        conv={c}
                        agent={agentByKey.get(c.agent_key)}
                        workspaces={workspaces}
                        showAgent={false}
                        active={selectedId === c.id}
                        renaming={renamingId === c.id}
                        renameText={renamingId === c.id ? renameText : ""}
                        onSelect={selectConversation}
                        onStartRename={startRename}
                        onRenameText={setRenameText}
                        onCommitRename={commitRename}
                        onCancelRename={cancelRename}
                        onTogglePinned={togglePinned}
                        onMoveToWorkspace={moveConversation}
                        onDelete={del}
                        selectionMode={selectionMode}
                        selectedForDelete={selectedConversationIds.has(c.id)}
                        onSelectedForDeleteChange={toggleConversationSelected}
                      />
                    ))}
                </React.Fragment>
              )}
              {visibleConversationCount < filteredConversations.length && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="mt-1 w-full"
                  onClick={() => setVisibleConversationCount((count) => count + CONVERSATION_LIST_PAGE)}
                >
                  {t("Load more")}
                </Button>
              )}
            </div>
          </ScrollArea>
        </div>

        {/* right: chat view */}
        <div className="bg-card flex min-h-0 min-w-0 flex-col overflow-hidden">
          {selected ? (
            <ChatView
              key={selected.id}
              conv={selected}
              agents={agents}
              profiles={profiles}
              initial={pendingByConv[selected.id]}
              onTitleMaybeChanged={reloadConvs}
              onConvUpdated={reloadConvs}
              listToggle={listCollapsed ? listToggle : undefined}
            />
          ) : sourceRequested ? (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {listCollapsed && <div className="flex shrink-0 items-center px-2 pt-2">{listToggle}</div>}
              <div role="status" className="p-6 text-sm text-muted-foreground">
                {convsLoaded ? t("The conversation has been deleted") : t("Loading the conversation…")}
              </div>
            </div>
          ) : (
            <DraftChat
              agents={chatAgents}
              profiles={profiles}
              defaultAgentKey={null}
              workspaceId={workspaceFilter && workspaceFilter !== "none" ? Number(workspaceFilter) : null}
              listToggle={listCollapsed ? listToggle : undefined}
              onStarted={(c, pending) => {
                if (workspaceFilter !== null && (c.workspace_id ? String(c.workspace_id) : "none") !== workspaceFilter)
                  changeWorkspaceFilter(null);
                // Insert the new conversation immediately so `selected` resolves to
                // it on this render (switching to ChatView right away, before the
                // async reloadConvs lands); reloadConvs then reconciles titles etc.
                if (pending) setPendingByConv((p) => ({ ...p, [c.id]: pending }));
                setConvs((prev) => {
                  if (prev.some((item) => item.id === c.id)) return prev;
                  const firstUnpinned = prev.findIndex((item) => !conversationIsPinned(item));
                  const insertAt = firstUnpinned < 0 ? prev.length : firstUnpinned;
                  return [...prev.slice(0, insertAt), c, ...prev.slice(insertAt)];
                });
                setSelectedId(c.id);
                void reloadConvs();
                void reloadWorkspaces();
              }}
            />
          )}
        </div>
      </div>
      <AlertDialog open={bulkDeleteOpen} onOpenChange={setBulkDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("Delete {count} selected conversations?", { count: selectedConversationCount })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                "Conversation messages and execution records will be deleted with them. This action cannot be undone.",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bulkDeleting}>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={bulkDeleting || selectedConversationCount === 0}
              onClick={(event) => {
                event.preventDefault();
                void deleteSelectedConversations();
              }}
            >
              {bulkDeleting && <Loader2Icon data-icon="inline-start" className="animate-spin" />}
              {bulkDeleting ? t("Deleting") : t("Confirm delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog
        open={editingWorkspace !== null}
        onOpenChange={(open) => {
          if (!open) setEditingWorkspace(null);
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("Edit workspace")}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Input
              value={editWorkspaceName}
              onChange={(e) => setEditWorkspaceName(e.target.value)}
              placeholder={t("Workspace name")}
              aria-label={t("Workspace name")}
              autoFocus
            />
            <Input
              value={editWorkspaceTarget}
              onChange={(e) => setEditWorkspaceTarget(e.target.value)}
              placeholder={t("Target domain or IP (optional)")}
              aria-label={t("Target domain or IP")}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setEditingWorkspace(null)}>
              {t("Cancel")}
            </Button>
            <Button
              type="button"
              onClick={() => void saveWorkspace()}
              disabled={savingWorkspace || !editWorkspaceName.trim()}
            >
              {savingWorkspace && <Spinner />}
              {t("Save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={deletingWorkspace !== null}
        onOpenChange={(open) => {
          if (!open) setDeletingWorkspace(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('Delete workspace "{name}"?', { name: deletingWorkspace?.name ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("Its conversations and tasks are kept and fall back to Unfiled.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingWorkspaceBusy}>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deletingWorkspaceBusy}
              onClick={(event) => {
                event.preventDefault();
                void removeWorkspace();
              }}
            >
              {deletingWorkspaceBusy && <Spinner />}
              {t("Delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
