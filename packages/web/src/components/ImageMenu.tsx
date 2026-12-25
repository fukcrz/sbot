import { Icon } from "./Icon";
import { ActionMenu, type MenuAnchor } from "./ActionMenu";
import { useAppStore } from "../store/appStore";
import {
  copyImage,
  copyImageUrl,
  openImageInNewTab,
  saveImage,
} from "../lib/imageActions";
import type { ImageTarget } from "../types";
import { TodoMenuItems } from "../features/todos/TodoMenuItems";
import { sourceFromPreview } from "../features/todos/todos";

/**
 * 图片菜单项：聊天图片（右键/长按）与查看器共用一份。
 * 异步操作先收起菜单，失败时用 toast 提示。
 */
export function ImageMenuItems({
  image,
  onDone,
}: {
  image: ImageTarget;
  onDone: () => void;
}) {
  const showToast = useAppStore((s) => s.showToast);
  const todoSource = sourceFromPreview(image.source);
  const run = (action: () => Promise<unknown> | void, fail: string) => {
    onDone();
    void Promise.resolve()
      .then(action)
      .catch(() => showToast(fail));
  };
  return (
    <>
      <button
        type="button"
        onClick={() =>
          run(async () => {
            await copyImage(image);
            showToast("已复制图片");
          }, "复制失败，可另存为图片")
        }
      >
        <Icon name="copy" />
        <span>复制图片</span>
      </button>
      <button
        type="button"
        onClick={() => run(() => saveImage(image), "保存失败")}
      >
        <Icon name="download" />
        <span>保存图片</span>
      </button>
      <button
        type="button"
        onClick={() => {
          onDone();
          try {
            openImageInNewTab(image.url);
          } catch {
            showToast("打开失败");
          }
        }}
      >
        <Icon name="external-link" />
        <span>在新标签页打开</span>
      </button>
      <button
        type="button"
        onClick={() =>
          run(async () => {
            if (!(await copyImageUrl(image.url))) throw new Error("copy failed");
            showToast("已复制图片地址");
          }, "复制失败")
        }
      >
        <Icon name="link" />
        <span>复制图片地址</span>
      </button>
      <TodoMenuItems source={todoSource} onDone={onDone} />
    </>
  );
}

/** 顶层图片菜单（查看器使用；聊天图片复用 MessageMenu 外壳） */
export function ImageMenu({
  anchor,
  image,
  onClose,
}: {
  anchor: MenuAnchor;
  image: ImageTarget;
  onClose: () => void;
}) {
  return (
    <ActionMenu
      anchor={anchor}
      label="图片操作"
      className="msgMenu"
      onClose={onClose}
    >
      <ImageMenuItems image={image} onDone={onClose} />
    </ActionMenu>
  );
}
