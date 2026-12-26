import { useAppStore } from "../../store/appStore";
import { hasUsableModelNotice } from "../../lib/utils";
import { Icon } from "../../components/Icon";
import type { Bot, MessageQuote } from "../../types";

export function ComposerNotice({ bot }: { bot: Bot | null }) {
  const setPanel = useAppStore((s) => s.setPanel);
  if (!bot || !hasUsableModelNotice(bot)) return null;
  return (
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
  );
}

export function ComposerQuote({
  bot,
  quote,
}: {
  bot: Bot | null;
  quote: MessageQuote | undefined;
}) {
  const setBotQuote = useAppStore((s) => s.setBotQuote);
  if (!bot || !quote) return null;
  return (
    <div className="composerQuote">
      <div className="quote">
        <div className="quoteHead">
          <span className="quoteWho">
            {quote.role === "user" ? "你" : "Bot"}
          </span>
          <button
            type="button"
            className="ib quoteClose"
            title="取消引用"
            onClick={() => setBotQuote(bot.id, null)}
          >
            <Icon name="x" />
          </button>
        </div>
        {quote.text && <span className="quoteText">{quote.text}</span>}
        {quote.attachments?.map((att, index) => (
          <span className="quoteFile" key={index}>
            <Icon name={att.kind === "dir" ? "folder" : "file-text"} />
            <span className="quoteFileName">{att.name}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

export function ComposerToolbar({
  canSend,
  uploading,
  onAttach,
  onSend,
}: {
  canSend: boolean;
  uploading: boolean;
  onAttach: () => void;
  onSend: (trusted: boolean) => void | Promise<void>;
}) {
  return (
    <div className="composerTools">
      <button
        className="ib"
        title="添加附件"
        disabled={uploading}
        onClick={onAttach}
      >
        <Icon name="plus" />
      </button>
      <span className="composerHint">
        {uploading ? "正在发送附件" : "Enter 发送 · Shift + Enter 换行"}
      </span>
      <span className="grow" />
      <button
        className="ib"
        id="send"
        title="发送"
        disabled={!canSend}
        onClick={(e) => void onSend(e.nativeEvent.isTrusted)}
      >
        <Icon name="arrow-up" />
      </button>
    </div>
  );
}
