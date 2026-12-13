"use client";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";

import { ClipboardCheck, CornerDownLeft, FileText, FolderOpen, Globe, ListChecks, PanelRight, X } from "lucide-react";
import { createPortal } from "react-dom";

import { EncyclopediaInbox } from "@/components/encyclopedia-inbox";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { locale } from "@/i18n";

const l = (cn: string, en: string) => (locale === "zh-CN" ? cn : en);
const labels = [
  l("对话", "Chat"),
  l("联网", "Research"),
  l("文档", "Document"),
  l("文件", "Files"),
  l("计划", "Plan"),
  l("审核", "Review"),
];
const icons = [PanelRight, Globe, FileText, FolderOpen, ListChecks, ClipboardCheck];
const heading = l("工作面板", "Workspace");
const Desk = createContext<{
  mode: number;
  select: (i: number) => void;
  host: HTMLDivElement | null;
  compact: boolean;
} | null>(null);
const sizeKey = "artex:desk:width";
export function ChatDesk({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [mode, select] = useState(0);
  const [compact, setCompact] = useState(true);
  const [width, setWidth] = useState(45);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setCompact(el.clientWidth < 720));
    observer.observe(el);
    try {
      const saved = Number(localStorage.getItem(sizeKey));
      if (saved >= 20 && saved <= 80) setWidth(saved);
    } catch {
      setWidth(45);
    }
    return () => observer.disconnect();
  }, []);
  const split = mode > 0 && !compact;
  return (
    <Desk.Provider value={{ mode, select, host, compact }}>
      <div ref={root} className="flex min-h-0 min-w-0 overflow-hidden rounded-lg border bg-card">
        <ResizablePanelGroup
          orientation="horizontal"
          onLayoutChanged={(layout) => {
            const next = layout.desk;
            if (!next || next === 100) return;
            setWidth(next);
            try {
              localStorage.setItem(sizeKey, String(next));
            } catch {
              /* Keep the in-memory width when storage is disabled. */
            }
          }}
        >
          <ResizablePanel id="reading" minSize={split ? "360px" : "0%"} className="flex min-h-0 min-w-0 flex-col">
            {children}
          </ResizablePanel>
          {split && <ResizableHandle withHandle />}
          {split && (
            <ResizablePanel id="desk" defaultSize={`${width}%`} minSize="340px">
              <div ref={setHost} className="h-full overflow-auto" />
            </ResizablePanel>
          )}
        </ResizablePanelGroup>
        <Dialog
          open={compact && mode > 0}
          onOpenChange={(open) => {
            if (!open) select(0);
          }}
        >
          <DialogContent className="grid-cols-[minmax(0,1fr)]">
            <DialogTitle>{heading}</DialogTitle>
            <div ref={setHost} />
          </DialogContent>
        </Dialog>
      </div>
    </Desk.Provider>
  );
}

export function DeskTools({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
}) {
  const desk = useContext(Desk);
  const [doc, setDoc] = useState("");
  const [plan, setPlan] = useState("");
  const [file, setFile] = useState("");
  const [error, setError] = useState(false);
  const fileSeq = useRef(0);
  if (!desk) return null;
  const { mode, select, host, compact } = desk;
  const insert = (text: string) => {
    if (disabled || !text.trim()) return;
    onChange([value, text].filter(Boolean).join("\n\n"));
    if (compact) select(0);
  };
  const text = ["", "", doc, file, plan][mode] || "";
  const checks = [...new Set(value.match(/TODO|FIXME|\[待补充\]|待确认/gi) ?? [])];
  return (
    <>
      <div className="flex flex-wrap items-center gap-1">
        <select
          aria-label={l("工作模式", "Mode")}
          value={mode}
          className="h-8 rounded-md border bg-background px-2 text-sm"
          onChange={(e) => select(Number(e.target.value))}
        >
          {labels.map((name, i) => (
            <option key={name} value={i}>
              {name}
            </option>
          ))}
        </select>
        <Button
          type="button"
          variant={mode === 1 ? "secondary" : "ghost"}
          aria-pressed={mode === 1}
          onClick={() => select(mode === 1 ? 0 : 1)}
        >
          <Globe />
          {labels[1]}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="ml-auto"
          size="icon"
          title={heading}
          aria-label={heading}
          aria-expanded={mode > 0}
          onClick={() => select(mode ? 0 : 2)}
        >
          <PanelRight />
        </Button>
      </div>
      {host &&
        mode > 0 &&
        createPortal(
          <div className="flex min-w-0 flex-col gap-3 p-2 text-sm">
            <div className="flex flex-wrap items-center gap-1 border-b pb-2">
              {icons.map(
                (Icon, i) =>
                  i > 0 && (
                    <Button
                      key={labels[i]}
                      size="icon"
                      variant={mode === i ? "secondary" : "ghost"}
                      title={labels[i]}
                      aria-label={labels[i]}
                      aria-pressed={mode === i}
                      onClick={() => select(i)}
                    >
                      <Icon />
                    </Button>
                  ),
              )}
              {!compact && (
                <Button
                  size="icon"
                  variant="ghost"
                  className="ml-auto"
                  aria-label={l("关闭面板", "Close panel")}
                  title={l("关闭面板", "Close panel")}
                  onClick={() => select(0)}
                >
                  <X />
                </Button>
              )}
            </div>
            <h2 className="font-semibold">{mode === 1 ? l("维基百科", "Wikipedia") : labels[mode]}</h2>
            <div hidden={mode !== 1}>
              <EncyclopediaInbox cite={insert} />
            </div>
            {mode === 2 && (
              <textarea
                className="min-h-52 rounded-md border p-2"
                aria-label={labels[2]}
                placeholder={l("Markdown 草稿", "Markdown draft")}
                value={doc}
                onChange={(e) => setDoc(e.target.value)}
              />
            )}
            {mode === 3 && (
              <>
                <input
                  className="w-full"
                  type="file"
                  accept=".txt,.md,.csv,.json"
                  aria-label={labels[3]}
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    const n = ++fileSeq.current;
                    setError(false);
                    setFile("");
                    if (!f) return;
                    try {
                      if (f.size > 65536 || !/\.(txt|md|csv|json)$/i.test(f.name)) throw Error();
                      const data = await f.text();
                      if (n === fileSeq.current) setFile(data);
                    } catch {
                      if (n === fileSeq.current) setError(true);
                    }
                  }}
                />
                {error && <p role="alert">{l("请选择 64 KB 以内的文本文件", "Choose a text file up to 64 KB")}</p>}
                <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all">{file}</pre>
              </>
            )}
            {mode === 4 && (
              <>
                <textarea
                  className="min-h-28 rounded-md border p-2"
                  aria-label={labels[4]}
                  placeholder={l("每行一项", "One item per line")}
                  value={plan}
                  onChange={(e) => setPlan(e.target.value)}
                />
                {plan.split("\n").map(
                  (line, i) =>
                    line.trim() && (
                      <label key={`${i}-${line}`} className="flex items-start gap-2 break-all">
                        <input
                          type="checkbox"
                          checked={line.startsWith("[x] ")}
                          onChange={() =>
                            setPlan(
                              plan
                                .split("\n")
                                .map((s, j) => (j !== i ? s : s.startsWith("[x] ") ? s.slice(4) : `[x] ${s}`))
                                .join("\n"),
                            )
                          }
                        />
                        {line.replace(/^\[x\] /, "")}
                      </label>
                    ),
                )}
              </>
            )}
            {mode === 5 && (
              <>
                <p>
                  {l("当前草稿字数", "Draft characters")}: {Array.from(value).length}
                </p>
                <p>
                  {l("未完成标记", "Unresolved markers")}: {checks.join(", ") || "0"}
                </p>
                <p>
                  {l("链接数", "Links")}: {value.match(/https?:\/\/\S+/g)?.length ?? 0}
                </p>
                <pre className="whitespace-pre-wrap break-all">{value}</pre>
              </>
            )}
            {mode >= 2 && mode <= 4 && (
              <Button disabled={disabled || !text.trim()} onClick={() => insert(text)}>
                <CornerDownLeft />
                {l("插入草稿", "Insert into draft")}
              </Button>
            )}
          </div>,
          host,
        )}
    </>
  );
}
