import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import { useAppStore, currentBot } from "../../store/appStore";
import { fileKind, fileURL, usableModels } from "../../lib/utils";
import { Avatar } from "../../components/Avatar";
import { Icon, type IconName } from "../../components/Icon";
import { Markdown } from "./Markdown";
import type { Message, PreviewItem } from "../../types";

function MessageTools({ onCopy }: { onCopy: () => void }) {
  return (
    <div className="tools">
      <button className="ib" title="复制" onClick={onCopy}>
        <Icon name="copy" />
      </button>
    </div>
  );
}

export function ChatView() {
  const bot = useAppStore(currentBot);
  const servers = useAppStore((s) => s.servers);
  const panelPath = useAppStore((s) => s.panelPath);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const openPanel = useAppStore((s) => s.openPanel);
  const setPanel = useAppStore((s) => s.setPanel);
  const closePanel = useAppStore((s) => s.closePanel);
  const openModal = useAppStore((s) => s.openModal);
  const openViewer = useAppStore((s) => s.openViewer);
  const showToast = useAppStore((s) => s.showToast);
  const setBotDraft = useAppStore((s) => s.setBotDraft);
  const addBotFiles = useAppStore((s) => s.addBotFiles);
  const removeBotFile = useAppStore((s) => s.removeBotFile);
  const sendMessage = useAppStore((s) => s.sendMessage);
  const sendWithFiles = useAppStore((s) => s.sendWithFiles);
  const chooseAnswer = useAppStore((s) => s.chooseAnswer);

  const logRef = useRef<HTMLDivElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const nearBottom = useRef(true);
  const dragDepth = useRef(0);
  const [dragActive, setDragActive] = useState(false);

  const draft = bot?.draft || "";
  const draftFiles = bot?.draftFiles || [];

  useEffect(() => {
    nearBottom.current = true;
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [bot?.id]);

  useEffect(() => {
    const log = logRef.current;
    if (log && nearBottom.current) log.scrollTop = log.scrollHeight;
  }, [bot?.messages]);

  useEffect(() => {
    const box = promptRef.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = box.scrollHeight + "px";
  }, [draft, bot?.id]);

  useEffect(() => {
    const composer = document.getElementById("composer");
    if (!composer) return;
    const sync = () => {
      document.documentElement.style.setProperty(
        "--composerSpace",
        composer.offsetHeight + "px",
      );
      const log = logRef.current;
      if (log && nearBottom.current) log.scrollTop = log.scrollHeight;
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(composer);
    return () => observer.disconnect();
  }, [bot?.id]);

  useEffect(() => {
    const hasFiles = (e: DragEvent) =>
      [...(e.dataTransfer?.types || [])].includes("Files");
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current++;
      setDragActive(true);
    };
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      const out =
        e.clientX <= 0 ||
        e.clientY <= 0 ||
        e.clientX >= innerWidth ||
        e.clientY >= innerHeight;
      dragDepth.current = out ? 0 : Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDragActive(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDragActive(false);
      const state = useAppStore.getState();
      const target = currentBot(state);
      if (target && e.dataTransfer?.files.length)
        state.addBotFiles(target.id, [...e.dataTransfer.files]);
    };
    document.addEventListener("dragenter", onEnter);
    document.addEventListener("dragover", onOver);
    document.addEventListener("dragleave", onLeave);
    document.addEventListener("drop", onDrop);
    return () => {
      document.removeEventListener("dragenter", onEnter);
      document.removeEventListener("dragover", onOver);
      document.removeEventListener("dragleave", onLeave);
      document.removeEventListener("drop", onDrop);
    };
  }, []);

  const copyMessage = async (message: Message) => {
    const text = message.text || "";
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else throw new Error("no clipboard");
      showToast("已复制");
    } catch {
      const ta = Object.assign(document.createElement("textarea"), {
        value: text,
      });
      ta.style.cssText = "position:fixed;opacity:0";
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      showToast(ok ? "已复制" : "复制失败，请手动选择文字");
    }
  };

  const handleSend = () => {
    if (!bot) return;
    if (!draftFiles.length && !draft.trim()) return;
    if (!usableModels(bot).length) {
      setPanel("models");
      return;
    }
    nearBottom.current = true;
    if (draftFiles.length) sendWithFiles();
    else sendMessage();
  };

  const onPromptKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const sendMode = useAppStore.getState().settings.send;
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.nativeEvent.isComposing &&
      (sendMode !== "ctrl" || e.ctrlKey || e.metaKey)
    ) {
      e.preventDefault();
      handleSend();
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...(e.clipboardData.files || [])];
    if (files.length && bot) {
      e.preventDefault();
      addBotFiles(bot.id, files);
    }
  };

  const previewableFiles = draftFiles
    .map((file, index) => ({ file, index, kind: fileKind(file) }))
    .filter((item) => item.kind);

  const openAttachment = (index: number) => {
    const file = draftFiles[index];
    if (!file) return;
    const items: PreviewItem[] = previewableFiles.map(({ file: f, kind }) => ({
      url: fileURL(f),
      kind: kind!,
      name: f.name,
    }));
    const position = previewableFiles.findIndex((item) => item.index === index);
    openViewer(items, Math.max(0, position));
  };

  return (
    <main>
      <header>
        <button
          className="ib"
          id="menu"
          title="打开导航"
          onClick={toggleSidebar}
        >
          <Icon name="panel-left" />
        </button>
        {bot && (
          <button
            id="who"
            onClick={() => (panelPath[0] === "home" ? closePanel() : openPanel("home"))}
          >
            <Avatar bot={bot} status={bot.status} />
            <span className="cut">{bot.name}</span>
          </button>
        )}
        <span className="grow" />
        <button
          className="ib chatOnly"
          title="搜索对话"
          onClick={() => bot && openModal({ kind: "search-chat" })}
        >
          <Icon name="search" />
        </button>
        <button
          className="ib chatOnly"
          title="Bot 资料"
          onClick={() =>
            panelPath[0] === "home" ? closePanel() : openPanel("home")
          }
        >
          <Icon name="panel-right" />
        </button>
      </header>
      <div
        id="log"
        ref={logRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          nearBottom.current =
            el.scrollHeight - el.clientHeight - el.scrollTop < 60;
        }}
      >
        <div id="messages">
          {!bot ? (
            <div className="empty stack">
              <span>还没有 Bot</span>
              <div>
                <button
                  className="primary"
                  onClick={() =>
                    openModal({
                      kind: "new-bot",
                      targetId: servers[0]?.id || "",
                      mode: "blank",
                      sourceId: "",
                    })
                  }
                >
                  <Icon name="plus" />
                  新建 Bot
                </button>
              </div>
            </div>
          ) : bot.messages.length ? (
            <>
              <div className="stamp">
                {bot.messages[0].time.includes(":") ? "今天 " : ""}
                {bot.messages[0].time}
              </div>
              {bot.messages.map((m, i) => {
                const tools = <MessageTools onCopy={() => copyMessage(m)} />;
                return (
                  <article
                    key={i}
                    data-index={i}
                    className={m.out ? "out" : ""}
                    title={m.time}
                  >
                    {m.wake && <div className="wake">{m.wake}</div>}
                    {m.text && (
                      <div className="bubbleRow">
                        <div className="bubble">
                          {m.out ? m.text : <Markdown text={m.text} />}
                        </div>
                        {tools}
                      </div>
                    )}
                    {m.images && (
                      <div className="gallery">
                        {m.images.map((url, j) => (
                          <button
                            key={j}
                            onClick={() =>
                              openViewer(
                                m.images!.map((u) => ({ url: u, kind: "image" })),
                                j,
                              )
                            }
                          >
                            <img src={url} alt={`图片 ${j + 1}`} />
                          </button>
                        ))}
                      </div>
                    )}
                    {(m.files || []).map((f, j) =>
                      f.kind === "video" ? (
                        <video
                          key={j}
                          className="msgMedia"
                          controls
                          playsInline
                          src={f.url}
                        />
                      ) : f.kind === "audio" ? (
                        <audio key={j} className="msgMedia" controls src={f.url} />
                      ) : f.kind === "pdf" ? (
                        <button
                          key={j}
                          className="row file"
                          onClick={() =>
                            openViewer(
                              [{ url: f.url, kind: "pdf", name: f.name }],
                              0,
                            )
                          }
                        >
                          <Icon name="file-text" />
                          <span className="grow">{f.name}</span>
                          <Icon name="eye" />
                        </button>
                      ) : (
                        <a
                          key={j}
                          className="row file"
                          href={f.url}
                          download={f.name}
                        >
                          <Icon name="file-text" />
                          <span className="grow">{f.name}</span>
                          <Icon name="download" />
                        </a>
                      ),
                    )}
                    {m.question && (
                      <div className="question">
                        {m.question}
                        {!m.answered && (
                          <div className="line wrap">
                            {(m.choices || []).map((c) => (
                              <button
                                key={c}
                                className="secondary choice"
                                onClick={() => chooseAnswer(bot.id, i, c)}
                              >
                                {c}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </>
          ) : (
            <div className="empty">还没有消息，发条消息吧</div>
          )}
        </div>
      </div>
      <div id="dropOverlay" hidden={!dragActive}>
        <Icon name="upload" />
        <span>松开添加</span>
      </div>
      <div id="composer" className="chatOnly">
        {bot && !usableModels(bot).length && (
          <button
            type="button"
            className="composerNotice"
            onClick={() => setPanel("models")}
          >
            <Icon name="cpu" />
            <span className="grow">未配置可用模型，无法回复</span>
            <span>去配置</span>
            <Icon name="chevron-right" />
          </button>
        )}
        <div id="attachmentTray" hidden={!draftFiles.length}>
          {bot &&
            draftFiles.map((f, i) => {
              const kind = fileKind(f);
              const iconName: IconName | null =
                kind === "audio"
                  ? "music"
                  : kind === "pdf"
                    ? "file-text"
                    : kind
                      ? null
                      : "file";
              const thumb =
                kind === "image" ? (
                  <span className="attachmentThumb">
                    <img src={fileURL(f)} alt="" />
                  </span>
                ) : kind === "video" ? (
                  <span className="attachmentThumb">
                    <video src={fileURL(f) + "#t=0.1"} muted playsInline preload="metadata" />
                    <Icon name="play" />
                  </span>
                ) : iconName ? (
                  <Icon name={iconName} />
                ) : null;
              const body = (
                <>
                  {thumb}
                  <span>{f.name}</span>
                </>
              );
              return (
                <span className="attachmentChip" key={i}>
                  {kind ? (
                    <button
                      type="button"
                      className="attachmentOpen"
                      title={f.name}
                      onClick={() => openAttachment(i)}
                    >
                      {body}
                    </button>
                  ) : (
                    <span className="attachmentOpen" title={f.name}>
                      {body}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => removeBotFile(bot.id, i)}
                  >
                    <Icon name="x" />
                  </button>
                </span>
              );
            })}
        </div>
        <textarea
          rows={1}
          id="prompt"
          aria-label="消息"
          ref={promptRef}
          placeholder={bot ? `给 ${bot.name} 发消息` : ""}
          value={draft}
          onChange={(e) => bot && setBotDraft(bot.id, e.target.value)}
          onKeyDown={onPromptKeyDown}
          onPaste={onPaste}
        />
        <div className="composerTools">
          <button
            className="ib"
            title="添加附件"
            onClick={() => {
              const input = fileInputRef.current;
              if (!input) return;
              input.accept = "";
              input.value = "";
              input.click();
            }}
          >
            <Icon name="plus" />
          </button>
          <span className="composerHint">Enter 发送 · Shift + Enter 换行</span>
          <span className="grow" />
          <button
            className="ib"
            id="send"
            title="发送"
            disabled={!draft.trim() && !draftFiles.length}
            onClick={handleSend}
          >
            <Icon name="arrow-up" />
          </button>
        </div>
      </div>
      <input
        hidden
        type="file"
        id="attachments"
        multiple
        ref={fileInputRef}
        onChange={(e) => {
          if (bot && e.target.files?.length)
            addBotFiles(bot.id, [...e.target.files]);
        }}
      />
    </main>
  );
}
