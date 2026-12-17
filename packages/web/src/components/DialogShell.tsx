import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Icon } from "./Icon";
import { useAppStore } from "../store/appStore";

interface Props {
  title: string;
  children: ReactNode;
  onSave?: () => boolean | void | Promise<boolean | void>;
  saveLabel?: string;
  destructive?: boolean;
  footer?: ReactNode;
  hideFooter?: boolean;
  bodyId?: string;
}

export function DialogShell({
  title,
  children,
  onSave,
  saveLabel = "保存",
  destructive = false,
  footer,
  hideFooter = false,
  bodyId,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);

  const close = () => {
    const dialog = dialogRef.current;
    if (dialog?.open) dialog.close();
    else useAppStore.getState().closeModal();
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!onSave || busy) return;
    setBusy(true);
    try {
      const result = await onSave();
      if (result !== false) close();
    } catch {
      // 动作内部已提示错误，保持弹窗打开
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      id="dialog"
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClose={() => {
        useAppStore.getState().closeModal();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) close();
      }}
    >
      <form id="form" onSubmit={submit}>
        <header>
          <strong className="grow" id="modalTitle">
            {title}
          </strong>
          <button
            className="ib"
            type="button"
            title="关闭"
            onClick={close}
          >
            <Icon name="x" />
          </button>
        </header>
        <div id="modalBody" className={bodyId}>
          {children}
        </div>
        {!hideFooter && (
          <footer id="modalFooter">
            {footer ?? (
              <>
                <button className="secondary" type="button" onClick={close}>
                  取消
                </button>
                {onSave && (
                  <button
                    type="submit"
                    className={`primary${destructive ? " destructive" : ""}`}
                    disabled={busy}
                  >
                    {saveLabel}
                  </button>
                )}
              </>
            )}
          </footer>
        )}
      </form>
    </dialog>
  );
}
