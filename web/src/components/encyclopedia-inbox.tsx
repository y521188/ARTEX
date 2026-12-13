"use client";

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import { Bell, CheckCheck, ExternalLink, RefreshCw, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { locale } from "@/i18n";
import { http } from "@/lib/api";
import { auth } from "@/lib/auth";

type Language = "zh" | "en";
type Page = {
  lang: Language;
  pageid: number;
  lastrevid: number;
  title: string;
  extract: string;
  revisions?: { timestamp: string }[] | null;
};
type Notice = Page & { read: boolean };
type Library = { following: Page[]; notices: Notice[]; checked?: number };
const empty: Library = { following: [], notices: [] };
const key = (p: Page) => `${p.lang}:${p.pageid}`;
const version = (p: Page) => `${key(p)}:${p.lastrevid}`;
const label = (zh: string, en: string) => (locale === "zh-CN" ? zh : en);
const title = label("百科与消息", "Wikipedia inbox");
const tabs = [label("搜索", "Search"), label("订阅", "Following"), label("消息", "Inbox")];

async function lookup(lang: Language, params: Record<string, string>) {
  const rows = await http<Page[]>(`/encyclopedia?${new URLSearchParams({ lang, ...params })}`);
  return rows.map((row) => ({ ...row, lang }));
}

function load(id: string): Library {
  const raw = localStorage.getItem(id);
  if (!raw) return empty;
  const data: Library = JSON.parse(raw);
  if (
    ![data.following, data.notices].every(
      (list) =>
        Array.isArray(list) &&
        list.every(
          (p) =>
            p &&
            (p.lang === "zh" || p.lang === "en") &&
            Number.isSafeInteger(p.pageid) &&
            Number.isSafeInteger(p.lastrevid) &&
            typeof p.title === "string",
        ),
    )
  )
    throw Error();
  return data;
}

function LibraryFrame({
  inline,
  unread,
  showUnread,
  children,
}: {
  inline: boolean;
  unread: number;
  showUnread: () => void;
  children: ReactNode;
}) {
  if (inline) return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 text-sm">{children}</div>;
  return (
    <Dialog
      onOpenChange={(open) => {
        if (open && unread) showUnread();
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative shrink-0"
          title={title}
          aria-label={`${title} (${unread})`}
        >
          <Bell />
          {unread > 0 && (
            <span className="absolute -top-1 -right-1 rounded-full bg-primary px-1 text-[10px] text-primary-foreground">
              {unread}
            </span>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent className="grid-cols-[minmax(0,1fr)] sm:max-w-xl">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          {label(
            "维基百科 · 本机保存 · 控制台打开时每 15 分钟检查更新",
            "Wikipedia · Saved locally · Checks every 15 min while the console is open",
          )}
        </DialogDescription>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function EncyclopediaInbox({ cite }: { cite?: (text: string) => void } = {}) {
  const inline = !!cite;
  const id = `artex:wiki:v1:${auth.getCurrentUser()?.username ?? "local"}`;
  const [library, setLibrary] = useState(empty);
  const [storageError, setStorageError] = useState(false);
  const [tab, setTab] = useState(0);
  const [lang, setLang] = useState<Language>(locale === "zh-CN" ? "zh" : "en");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Page[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const [checking, setChecking] = useState(false);
  const pending = useRef(false);
  const update = useCallback(
    (change?: (current: Library) => Library) => {
      try {
        const current = load(id);
        const next = change ? change(current) : current;
        if (change) {
          localStorage.setItem(id, JSON.stringify(next));
          window.dispatchEvent(new Event("wiki-library-change"));
        }
        setLibrary(next);
        setStorageError(false);
      } catch {
        setStorageError(true);
      }
    },
    [id],
  );
  const check = useCallback(async () => {
    if (pending.current) return;
    pending.current = true;
    setChecking(true);
    try {
      const { following } = load(id);
      if (!following.length) return;
      const latest = new Map<string, Page>();
      for (const language of ["zh", "en"] as const) {
        const ids = following.filter((p) => p.lang === language).map((p) => p.pageid);
        if (!ids.length) continue;
        for (const p of await lookup(language, { ids: ids.join(",") })) latest.set(key(p), p);
      }
      const complete = following.every((p) => latest.has(key(p)));
      setCheckFailed(!complete);
      update((current) => {
        const notices = [...current.notices];
        const following = current.following.map((p) => {
          const next = latest.get(key(p));
          if (!next || next.lastrevid <= p.lastrevid) return p;
          if (!notices.some((n) => version(n) === version(next))) notices.unshift({ ...next, read: false });
          return next;
        });
        return { following, notices: notices.slice(0, 100), checked: complete ? Date.now() : current.checked };
      });
    } catch {
      setCheckFailed(true);
    } finally {
      pending.current = false;
      setChecking(false);
    }
  }, [id, update]);
  useEffect(() => {
    update();
    const syncLocal = () => update();
    window.addEventListener("wiki-library-change", syncLocal);
    if (!inline) void check();
    const timer = inline ? undefined : setInterval(() => void check(), 15 * 60 * 1000);
    const sync = (e: StorageEvent) => {
      if (e.key === id || !e.key) update();
    };
    window.addEventListener("storage", sync);
    return () => {
      clearInterval(timer);
      window.removeEventListener("wiki-library-change", syncLocal);
      window.removeEventListener("storage", sync);
    };
  }, [id, check, update, inline]);
  const unread = library.notices.filter((n) => !n.read).length;
  const mark = (page?: Page) =>
    update((current) => ({
      ...current,
      notices: current.notices.map((n) => (!page || version(page) === version(n) ? { ...n, read: true } : n)),
    }));
  const pages = [results, library.following, library.notices][tab];
  return (
    <LibraryFrame inline={!!cite} unread={unread} showUnread={() => setTab(2)}>
      <div className="flex flex-wrap gap-1 border-b pb-2">
        {tabs.map((name, i) => (
          <Button
            key={name}
            aria-pressed={i === tab}
            variant={i === tab ? "secondary" : "ghost"}
            onClick={() => setTab(i)}
          >
            {name}
            {i === 1 && ` (${library.following.length})`}
            {i === 2 && unread > 0 && ` (${unread})`}
          </Button>
        ))}
      </div>
      {storageError && <p role="alert">{label("无法读写本机记录", "Local storage unavailable")}</p>}
      {tab === 0 && (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!query.trim() || searching) return;
            setSearching(true);
            setFailed(false);
            setResults(null);
            try {
              setResults(await lookup(lang, { q: query.trim() }));
            } catch {
              setFailed(true);
            } finally {
              setSearching(false);
            }
          }}
        >
          <select
            className="rounded-md border bg-background px-1"
            disabled={searching}
            aria-label={label("语言", "Language")}
            value={lang}
            onChange={(e) => {
              setLang(e.target.value as Language);
              setResults(null);
              setFailed(false);
            }}
          >
            <option value="zh">中文</option>
            <option value="en">English</option>
          </select>
          <Input
            className="min-w-20 flex-1"
            maxLength={120}
            placeholder={label("搜索百科条目", "Search Wikipedia")}
            aria-label={tabs[0]}
            value={query}
            disabled={searching}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Button disabled={searching || !query.trim()} type="submit">
            <Search />
            {searching ? "…" : tabs[0]}
          </Button>
        </form>
      )}
      {tab === 0 && failed && (
        <p role="alert">{label("百科暂不可用，请重试", "Wikipedia unavailable. Retry later.")}</p>
      )}
      {tab === 1 && library.following.length > 0 && (
        <div className="flex items-center justify-between gap-2 text-muted-foreground text-xs">
          <span>{library.checked && new Date(library.checked).toLocaleString()}</span>
          <Button variant="outline" disabled={checking} onClick={() => void check()}>
            <RefreshCw className={checking ? "animate-spin" : ""} />
            {label("检查更新", "Check now")}
          </Button>
        </div>
      )}
      {tab !== 0 && checkFailed && library.following.length > 0 && (
        <p role="alert">
          {label("部分条目未能核实，已保留上次记录。", "Some entries could not be checked. Previous records kept.")}
        </p>
      )}
      {tab === 2 && (
        <Button className="justify-self-end" disabled={!unread} variant="outline" onClick={() => mark()}>
          <CheckCheck />
          {label("全部已读", "Mark all read")}
        </Button>
      )}
      {pages?.length === 0 && (
        <p className="py-6 text-center text-muted-foreground">
          {
            [
              label("没有匹配条目", "No results"),
              label("暂无订阅", "No subscriptions"),
              label("暂无更新", "No updates"),
            ][tab]
          }
        </p>
      )}
      <ul className="max-h-[48dvh] divide-y overflow-y-auto" aria-live="polite">
        {pages?.map((p) => {
          const subscribed = library.following.some((item) => key(item) === key(p));
          const date = p.revisions?.[0]?.timestamp;
          return (
            <li key={version(p)} className="flex items-start justify-between gap-3 py-3">
              <div className="min-w-0 break-words">
                <a
                  className="font-medium hover:underline"
                  target="_blank"
                  rel="noreferrer"
                  href={`https://${p.lang}.wikipedia.org/w/index.php?oldid=${p.lastrevid}`}
                  onClick={() => {
                    if (tab === 2) mark(p);
                  }}
                >
                  {p.title} <ExternalLink className="inline size-3" />
                </a>
                <p className="my-1 text-muted-foreground text-xs">
                  {p.lang.toUpperCase()} · {date ? new Date(date).toLocaleString() : `#${p.lastrevid}`}
                </p>
                {tab === 0 && <p className="leading-6">{p.extract}</p>}
                {cite && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      cite(
                        `${p.title} · Wikipedia\n${p.extract || ""}\nhttps://${p.lang}.wikipedia.org/w/index.php?oldid=${p.lastrevid}`,
                      )
                    }
                  >
                    {label("引用到草稿", "Cite in draft")}
                  </Button>
                )}
              </div>
              {tab === 2 ? (
                !(p as Notice).read && (
                  <Button size="sm" variant="outline" onClick={() => mark(p)}>
                    {label("标为已读", "Mark read")}
                  </Button>
                )
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!subscribed && library.following.length >= 20}
                  onClick={() =>
                    update((current) => {
                      if (
                        !subscribed &&
                        (current.following.length >= 20 || current.following.some((item) => key(item) === key(p)))
                      )
                        return current;
                      const following = subscribed
                        ? current.following.filter((item) => key(item) !== key(p))
                        : [p, ...current.following];
                      return { ...current, following };
                    })
                  }
                >
                  {subscribed ? label("取消订阅", "Unfollow") : label("订阅", "Follow")}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {library.following.length >= 20 && tab !== 2 && (
        <p>{label("已达到 20 条订阅上限", "Subscription limit reached (20)")}</p>
      )}
    </LibraryFrame>
  );
}
