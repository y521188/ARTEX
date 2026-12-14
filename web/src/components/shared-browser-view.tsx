"use client";

import * as React from "react";

import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BotIcon,
  GlobeIcon,
  HandIcon,
  Loader2Icon,
  PlayIcon,
  PlusIcon,
  RotateCwIcon,
  ShieldAlertIcon,
  UndoIcon,
  XIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { t } from "@/i18n";
import { api, openSSE } from "@/lib/api";
import { MOCK } from "@/lib/mock/enabled";
import type { SharedBrowserAction, SharedBrowserInput, SharedBrowserStatus } from "@/lib/types";
import { cn } from "@/lib/utils";

const EMPTY: SharedBrowserStatus = {
  enabled: true,
  running: false,
  tabs: [],
  viewed: "",
  operator: false,
  agent: "",
  width: 1280,
  height: 800,
};

const BUTTONS: Record<number, "left" | "middle" | "right"> = { 0: "left", 1: "middle", 2: "right" };

function withTabs(
  status: Omit<SharedBrowserStatus, "tabs"> & { tabs?: SharedBrowserStatus["tabs"] },
): SharedBrowserStatus {
  return { ...status, tabs: status.tabs ?? [] };
}

function modifiers(e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): number {
  return (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
}

function keyText(key: string): string | undefined {
  if (key.length === 1) return key;
  if (key === "Enter") return "\r";
  return undefined;
}

function tabLabel(tab: { title: string; url: string }): string {
  const title = tab.title.trim();
  if (title) return title.length > 60 ? `${title.slice(0, 60)}…` : title;
  return tab.url || t("New tab");
}

export type BrowserRelation = "mock" | "off" | "stopped" | "idle" | "mine" | "operator" | "other";

// browserRelation says who holds the one shared browser relative to this conversation.
// Chat sessions use profile scope session-conv-<id> (server/sharedbrowser_guard.go).
export function browserRelation(status: SharedBrowserStatus, conversationId: number, mock: boolean): BrowserRelation {
  if (mock) return "mock";
  if (!status.enabled) return "off";
  if (!status.running) return "stopped";
  if (status.operator) return "operator";
  if (!status.agent) return "idle";
  if (status.profile_scope === `session-conv-${conversationId}`) return "mine";
  return "other";
}

export function useSharedBrowser() {
  const [status, setStatus] = React.useState<SharedBrowserStatus>(EMPTY);
  const [frame, setFrame] = React.useState("");
  const [connected, setConnected] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [known, setKnown] = React.useState(MOCK);

  React.useEffect(() => {
    if (MOCK) return;
    let es: ReturnType<typeof openSSE> | null = null;
    let closed = false;
    const open = () => {
      es = openSSE("/api/browser/stream");
      es.onopen = () => setConnected(true);
      es.onerror = () => setConnected(false);
      es.onmessage = (e) => {
        try {
          const ev = JSON.parse(e.data) as
            | { type: "status"; status: SharedBrowserStatus }
            | { type: "frame"; data: string };
          if (ev.type === "status") {
            const next = withTabs(ev.status);
            setStatus(next);
            if (!next.running) setFrame("");
          } else if (ev.type === "frame") setFrame(ev.data);
        } catch {
          /* ignore a malformed event */
        }
      };
    };
    api
      .browserStatus()
      .then((s) => {
        if (closed) return;
        const next = withTabs(s);
        setStatus(next);
        setKnown(true);
        if (next.enabled) open();
      })
      .catch((e: unknown) => {
        setKnown(true);
        setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      closed = true;
      es?.close();
    };
  }, []);

  const run = React.useCallback(async (fn: () => Promise<SharedBrowserStatus | undefined>) => {
    setBusy(true);
    setError("");
    try {
      const s = await fn();
      if (s) {
        const next = withTabs(s);
        setStatus(next);
        if (!next.running) setFrame("");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const control = React.useCallback(
    (action: SharedBrowserAction, target?: string) => run(() => api.browserControl(action, target)),
    [run],
  );
  const start = React.useCallback((sessionId?: string) => run(() => api.browserStart(sessionId)), [run]);

  const queue = React.useRef<SharedBrowserInput[]>([]);
  const flushTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = React.useCallback(() => {
    flushTimer.current = null;
    const events = queue.current;
    queue.current = [];
    if (!events.length) return;
    api.browserInput(events).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  const send = React.useCallback(
    (ev: SharedBrowserInput) => {
      queue.current.push(ev);
      if (!flushTimer.current) flushTimer.current = setTimeout(flush, 30);
    },
    [flush],
  );

  return { status, frame, connected, busy, error, known, control, start, send, mock: MOCK };
}

export type SharedBrowserSession = ReturnType<typeof useSharedBrowser>;

export function ChatBrowserBar({
  session,
  conversationId,
  onOpenPane,
  paneOpen,
  onTogglePane,
  compact,
  sessionId,
}: {
  session: SharedBrowserSession;
  conversationId: number;
  onOpenPane?: () => void;
  paneOpen?: boolean;
  onTogglePane?: () => void;
  compact?: boolean;
  sessionId?: string;
}) {
  const relation = browserRelation(session.status, conversationId, session.mock);
  const ours = session.status.profile_scope === `session-conv-${conversationId}`;
  let text = "";
  if (relation === "mock") text = t("The live browser view needs the ARTEX backend.");
  else if (relation === "off") text = t("The shared browser is off, so this chat uses a browser you cannot see.");
  else if (relation === "stopped") text = t("The browser is not started");
  else if (relation === "idle") text = t("The browser is idle");
  else if (relation === "mine") text = t("This conversation is driving the browser");
  else if (relation === "operator")
    text =
      ours || !session.status.agent
        ? t("You are controlling the browser")
        : t("You are controlling the browser used by {agent}", { agent: session.status.agent });
  else text = t("The browser is in use by {agent}", { agent: session.status.agent });

  const open = () => onOpenPane?.();

  const buttonClass = compact ? "h-7 px-2 text-xs" : "h-8";
  return (
    <div className={cn("flex flex-wrap items-center", compact ? "gap-1" : "gap-2 px-3 pb-2")}>
      {!compact && <p className="min-w-0 flex-1 text-xs text-muted-foreground">{text}</p>}
      {onTogglePane && relation !== "off" && (
        <Button variant="outline" size="sm" className={buttonClass} onClick={onTogglePane}>
          {paneOpen ? t("Hide the browser") : t("Show the browser")}
        </Button>
      )}
      {relation === "stopped" && (
        <Button
          size="sm"
          className={buttonClass}
          disabled={session.busy}
          onClick={() => {
            open();
            void session.start(sessionId);
          }}
        >
          {session.busy ? <Loader2Icon className="size-3.5 animate-spin" /> : <PlayIcon className="size-3.5" />}
          {t("Start browser")}
        </Button>
      )}
      {(relation === "mine" || relation === "other" || relation === "idle") && (
        <Button
          size="sm"
          className={buttonClass}
          disabled={session.busy}
          onClick={() => {
            open();
            void session.control("take");
          }}
        >
          <HandIcon className="size-3.5" />
          {t("Take over")}
        </Button>
      )}
      {relation === "operator" && (
        <Button size="sm" className={buttonClass} disabled={session.busy} onClick={() => void session.control("release")}>
          <UndoIcon className="size-3.5" />
          {t("Hand back")}
        </Button>
      )}
    </div>
  );
}

export function SharedBrowserView({
  session,
  variant,
  className,
}: {
  session: SharedBrowserSession;
  variant: "page" | "dock";
  className?: string;
}) {
  const { status, frame, connected, busy, error, control, start, send } = session;
  const [address, setAddress] = React.useState("");
  const [editingAddress, setEditingAddress] = React.useState(false);
  const viewRef = React.useRef<HTMLDivElement>(null);
  const imgRef = React.useRef<HTMLImageElement>(null);
  const pressed = React.useRef(false);
  const lastMove = React.useRef(0);
  const operatorRef = React.useRef(false);
  operatorRef.current = status.operator;

  const viewedTab = status.tabs.find((tab) => tab.id === status.viewed);
  // In the chat dock, an agent that is driving keeps the address bar read-only.
  // Clicks are ignored too, so the picture cannot steal control. Take over first.
  const lockNav = variant === "dock" && !!status.agent && !status.operator;

  React.useEffect(() => {
    if (!editingAddress) setAddress(viewedTab?.url ?? "");
  }, [viewedTab?.url, editingAddress]);

  const point = (e: { clientX: number; clientY: number }) => {
    const r = imgRef.current?.getBoundingClientRect();
    if (!r || r.width === 0 || r.height === 0) return { x: 0, y: 0 };
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };

  const onMouseDown = (e: React.MouseEvent) => {
    if (lockNav) return;
    e.preventDefault();
    viewRef.current?.focus();
    pressed.current = true;
    send({
      kind: "mouse",
      type: "mousePressed",
      ...point(e),
      button: BUTTONS[e.button] ?? "left",
      clickCount: e.detail || 1,
      modifiers: modifiers(e),
    });
  };
  const onMouseUp = (e: React.MouseEvent) => {
    if (lockNav) return;
    e.preventDefault();
    pressed.current = false;
    send({
      kind: "mouse",
      type: "mouseReleased",
      ...point(e),
      button: BUTTONS[e.button] ?? "left",
      clickCount: e.detail || 1,
      modifiers: modifiers(e),
    });
  };
  const onMouseMove = (e: React.MouseEvent) => {
    if (lockNav) return;
    if (!operatorRef.current && !pressed.current) return;
    const now = performance.now();
    if (now - lastMove.current < 40 && !pressed.current) return;
    lastMove.current = now;
    send({
      kind: "mouse",
      type: "mouseMoved",
      ...point(e),
      button: pressed.current ? "left" : "none",
      modifiers: modifiers(e),
    });
  };
  const onWheel = (e: React.WheelEvent) => {
    if (lockNav) return;
    send({ kind: "wheel", ...point(e), deltaX: e.deltaX, deltaY: e.deltaY, modifiers: modifiers(e) });
  };
  const onKey = (type: "keyDown" | "keyUp") => (e: React.KeyboardEvent) => {
    if (lockNav) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === "v" || e.key === "c")) return;
    e.preventDefault();
    send({
      kind: "key",
      type,
      key: e.key,
      code: e.code,
      keyCode: e.keyCode,
      modifiers: modifiers(e),
      text: keyText(e.key),
    });
  };
  const onPaste = (e: React.ClipboardEvent) => {
    if (lockNav) return;
    const text = e.clipboardData.getData("text");
    if (text) {
      e.preventDefault();
      send({ kind: "text", text });
    }
  };

  const submitAddress = (e: React.FormEvent) => {
    e.preventDefault();
    setEditingAddress(false);
    if (address.trim()) void control("goto", address.trim());
  };

  let holder: "operator" | "agent" | "idle" = "idle";
  if (status.operator) holder = "operator";
  else if (status.agent) holder = "agent";

  let placeholder: React.ReactNode;
  if (session.mock) {
    placeholder = <span>{t("The live browser view needs the ARTEX backend.")}</span>;
  } else if (status.running) {
    placeholder = <span>{t("Waiting for the first frame…")}</span>;
  } else if (variant === "dock") {
    placeholder = <span>{t("The browser is not started")}</span>;
  } else {
    placeholder = (
      <>
        <span>
          {t(
            "The shared browser starts when an agent first uses a browser tool. Start it now to sign in to the target before a task runs.",
          )}
        </span>
        {status.error && <span className="text-red-600 dark:text-red-400">{status.error}</span>}
        <Button size="sm" disabled={busy} onClick={() => void start()}>
          {busy ? <Loader2Icon className="size-3.5 animate-spin" /> : <PlayIcon className="size-3.5" />}
          {t("Start browser")}
        </Button>
      </>
    );
  }

  const showToolbar = variant === "page";
  const navDisabled = busy || !status.running || lockNav;

  return (
    <div className={cn("flex min-h-0 flex-col", variant === "page" ? "gap-3" : "gap-0", className)}>
      {variant === "page" && (
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">{t("Shared browser")}</h1>
            <p className="text-muted-foreground text-sm">
              {t(
                "The browser your agents drive. Take over to solve a CAPTCHA, enter a code or sign in, then hand it back; the agent continues in the same tab.",
              )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {holder === "operator" && (
              <Badge className="gap-1 bg-amber-500/15 text-amber-700 dark:text-amber-300">
                <HandIcon className="size-3" />
                {t("You have control")}
              </Badge>
            )}
            {holder === "agent" && (
              <Badge variant="secondary" className="gap-1">
                <BotIcon className="size-3" />
                {t("Agent driving: {agent}", { agent: status.agent })}
              </Badge>
            )}
            {holder === "idle" && status.running && <Badge variant="outline">{t("Idle")}</Badge>}
            {status.running && !connected && <Badge variant="outline">{t("Reconnecting…")}</Badge>}
          </div>
        </div>
      )}

      {!status.enabled && variant === "page" && (
        <div className="rounded-lg border p-4 text-sm text-muted-foreground">
          {t(
            "The shared browser is turned off on this server (-shared-browser=false). Each agent run uses a private headless browser instead.",
          )}
        </div>
      )}

      {status.enabled && status.captcha && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
          <ShieldAlertIcon className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>
            {t("Human check on this page: {kind}. The agent's page actions wait until you deal with it.", {
              kind: status.captcha.kind,
            })}
          </span>
          {variant === "page" && !status.operator && (
            <Button size="sm" className="ml-auto h-7" disabled={busy} onClick={() => void control("take")}>
              <HandIcon className="size-3.5" />
              {t("Take over")}
            </Button>
          )}
        </div>
      )}

      {variant === "dock" && status.enabled && (
        <div className="shrink-0 border-b bg-background">
          <div className="flex items-center gap-1 px-2 py-1.5">
            <div className="flex h-7 min-w-0 max-w-56 items-center gap-1.5 rounded-md bg-muted px-2 text-xs">
              <GlobeIcon className="size-3.5 shrink-0" />
              <span className="truncate">{viewedTab ? tabLabel(viewedTab) : t("Browser")}</span>
            </div>
            <Button
              size="icon"
              variant="ghost"
              className="size-7"
              title={t("New tab")}
              disabled={navDisabled}
              onClick={() => void control("new_tab", "")}
            >
              <PlusIcon className="size-3.5" />
            </Button>
            <div className="ml-auto flex items-center">
              <Button
                size="icon"
                variant="ghost"
                className="size-7"
                title={t("Reload")}
                disabled={busy || !status.running}
                onClick={() => void control("reload")}
              >
                <RotateCwIcon className="size-3.5" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="size-7"
                title={t("Close tab")}
                disabled={navDisabled || !status.viewed}
                onClick={() => void control("close_tab")}
              >
                <XIcon className="size-3.5" />
              </Button>
            </div>
          </div>
          <div className="flex items-center gap-0.5 px-2 pb-1.5">
            <Button
              size="icon"
              variant="ghost"
              className="size-7"
              title={t("Back")}
              disabled={navDisabled}
              onClick={() => void control("back")}
            >
              <ArrowLeftIcon className="size-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="size-7"
              title={t("Forward")}
              disabled={navDisabled}
              onClick={() => void control("forward")}
            >
              <ArrowRightIcon className="size-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="size-7"
              title={t("Reload")}
              disabled={busy || !status.running}
              onClick={() => void control("reload")}
            >
              <RotateCwIcon className="size-3.5" />
            </Button>
            {lockNav ? (
              <div className="flex h-7 min-w-0 flex-1 items-center truncate rounded-md bg-muted px-2 font-mono text-xs">
                {address || t("Search or enter a URL")}
              </div>
            ) : (
              <form className="min-w-0 flex-1" onSubmit={submitAddress}>
                <Input
                  className="h-7 border-0 bg-muted font-mono text-xs shadow-none"
                  value={address}
                  placeholder={t("Search or enter a URL")}
                  disabled={!status.running}
                  onFocus={() => setEditingAddress(true)}
                  onBlur={() => setEditingAddress(false)}
                  onChange={(e) => setAddress(e.target.value)}
                />
              </form>
            )}
            {status.tabs.length > 1 && (
              <Select value={status.viewed} onValueChange={(v) => v && void control("select_tab", v)}>
                <SelectTrigger className="h-7 w-28 text-xs">
                  <SelectValue placeholder={t("Tab")} />
                </SelectTrigger>
                <SelectContent>
                  {status.tabs.map((tab) => (
                    <SelectItem key={tab.id} value={tab.id} className="text-xs">
                      {tabLabel(tab)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        </div>
      )}

      {variant === "page" && status.enabled && status.running && (
        <div className="flex flex-wrap items-center gap-2">
          {showToolbar && (
            <>
              <Button
                size="icon"
                variant="outline"
                className="size-8"
                title={t("Back")}
                disabled={busy}
                onClick={() => void control("back")}
              >
                <ArrowLeftIcon className="size-4" />
              </Button>
              <Button
                size="icon"
                variant="outline"
                className="size-8"
                title={t("Forward")}
                disabled={busy}
                onClick={() => void control("forward")}
              >
                <ArrowRightIcon className="size-4" />
              </Button>
              <Button
                size="icon"
                variant="outline"
                className="size-8"
                title={t("Reload")}
                disabled={busy}
                onClick={() => void control("reload")}
              >
                <RotateCwIcon className="size-4" />
              </Button>
            </>
          )}
          {lockNav ? (
            <div className="bg-muted/40 flex h-8 min-w-0 flex-1 items-center truncate rounded-md border px-2 font-mono text-xs">
              {address || t("Address")}
            </div>
          ) : (
            <form className="min-w-40 flex-1" onSubmit={submitAddress}>
              <Input
                className="h-8 font-mono text-xs"
                value={address}
                placeholder={t("Address")}
                onFocus={() => setEditingAddress(true)}
                onBlur={() => setEditingAddress(false)}
                onChange={(e) => setAddress(e.target.value)}
              />
            </form>
          )}
          {showToolbar && status.tabs.length > 0 && (
            <Select value={status.viewed} onValueChange={(v) => v && void control("select_tab", v)}>
              <SelectTrigger className="h-8 w-40 text-xs">
                <SelectValue placeholder={t("Tab")} />
              </SelectTrigger>
              <SelectContent>
                {status.tabs.map((tab) => (
                  <SelectItem key={tab.id} value={tab.id} className="text-xs">
                    {tabLabel(tab)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {showToolbar && (
            <>
              <Button
                size="icon"
                variant="outline"
                className="size-8"
                title={t("New tab")}
                disabled={busy}
                onClick={() => void control("new_tab", "")}
              >
                <PlusIcon className="size-4" />
              </Button>
              <Button
                size="icon"
                variant="outline"
                className="size-8"
                title={t("Close tab")}
                disabled={busy || !status.viewed}
                onClick={() => void control("close_tab")}
              >
                <XIcon className="size-4" />
              </Button>
            </>
          )}
          {variant === "page" &&
            (status.operator ? (
              <Button size="sm" className="h-8" disabled={busy} onClick={() => void control("release")}>
                <UndoIcon className="size-3.5" />
                {t("Hand back")}
              </Button>
            ) : (
              <Button size="sm" variant="outline" className="h-8" disabled={busy} onClick={() => void control("take")}>
                <HandIcon className="size-3.5" />
                {t("Take over")}
              </Button>
            ))}
        </div>
      )}

      {error && <div className="text-sm text-red-600 dark:text-red-400">{error}</div>}

      {status.enabled && (
        <div
          ref={viewRef}
          tabIndex={lockNav ? -1 : 0}
          role="application"
          aria-label={t("Shared browser view")}
          className={cn(
            "relative min-h-0 flex-1 overflow-auto border bg-muted/30 outline-none",
            variant === "page" && "rounded-lg",
            status.operator ? "ring-2 ring-amber-500/70" : "focus:ring-2 focus:ring-ring",
          )}
          onKeyDown={onKey("keyDown")}
          onKeyUp={onKey("keyUp")}
          onPaste={onPaste}
          onContextMenu={(e) => e.preventDefault()}
        >
          {status.running && frame ? (
            // biome-ignore lint/performance/noImgElement: a live JPEG stream, not a static asset.
            <img
              ref={imgRef}
              alt={t("Live view of the shared browser")}
              src={`data:image/jpeg;base64,${frame}`}
              draggable={false}
              className={cn("block h-auto w-full select-none", lockNav && "pointer-events-none")}
              style={{ aspectRatio: `${status.width} / ${status.height}` }}
              onMouseDown={onMouseDown}
              onMouseUp={onMouseUp}
              onMouseMove={onMouseMove}
              onWheel={onWheel}
            />
          ) : (
            <div
              className={cn(
                "flex w-full flex-col items-center justify-center gap-3 p-8 text-center text-sm text-muted-foreground",
                variant === "dock" && "min-h-0 flex-1",
              )}
              style={variant === "dock" ? undefined : { aspectRatio: `${status.width} / ${status.height}` }}
            >
              <GlobeIcon className="size-10 opacity-40" />
              {placeholder}
            </div>
          )}
        </div>
      )}

      {variant === "page" && status.enabled && status.running && (
        <p className="text-muted-foreground text-xs">
          {status.operator
            ? t("Click and type in the view. Agent browser tools are paused until you press Hand back.")
            : t("Clicking or typing in the view takes control from the agent.")}
        </p>
      )}
      {variant === "dock" && lockNav && (
        <p className="text-muted-foreground text-xs">
          {t("The address stays visible while the agent is driving. Take over to change it.")}
        </p>
      )}
    </div>
  );
}
