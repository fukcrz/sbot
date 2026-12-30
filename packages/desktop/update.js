// 更新页状态由宿主通过 IPC 驱动；预览时用 URL 参数 ?state=&progress=&version=&notes=&theme=
const root = document.querySelector(".update");
const el = (selector) => root.querySelector(selector);
let currentState = "downloading";

// 更新说明来自 GitHub Release body（electron-updater 的 releaseNotes 是 HTML，数组时为多段拼接）。
// 用 DOMParser 解析成惰性文档（不执行脚本、不加载资源），再按白名单重建节点：
// 只保留排版标签，script/style/iframe 等整段丢弃；属性只重建 a[href]，且仅接受 http(s)。
const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "ul",
  "ol",
  "li",
  "strong",
  "em",
  "b",
  "i",
  "del",
  "code",
  "pre",
  "a",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "hr",
]);
const DROPPED_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "svg",
  "math",
  "template",
  "noscript",
  "link",
  "meta",
  "base",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "img",
  "video",
  "audio",
  "source",
  "canvas",
]);

const safeHref = (raw) => {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : "";
};

function appendSanitized(source, parent) {
  for (const node of source.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.appendChild(document.createTextNode(node.nodeValue ?? ""));
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const tag = node.tagName.toLowerCase();
    if (DROPPED_TAGS.has(tag)) continue;
    if (!ALLOWED_TAGS.has(tag)) {
      // 未知标签（如 div/span）拆掉外壳，保留其中的文本与白名单子节点
      appendSanitized(node, parent);
      continue;
    }
    const clean = document.createElement(tag);
    if (tag === "a") {
      const href = safeHref(node.getAttribute("href"));
      if (href) {
        clean.setAttribute("href", href);
        clean.setAttribute("target", "_blank");
        clean.setAttribute("rel", "noreferrer noopener");
      }
    }
    appendSanitized(node, clean);
    parent.appendChild(clean);
  }
}

function renderNotes(raw) {
  const container = el(".notes");
  container.replaceChildren();
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return;

  const doc = new DOMParser().parseFromString(text, "text/html");
  const fragment = document.createDocumentFragment();
  appendSanitized(doc.body, fragment);

  let hasElement = false;
  for (const node of fragment.childNodes) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      hasElement = true;
      break;
    }
  }
  // 纯文本（没有标签的说明）：保留换行为 <br>，避免空白折叠丢行
  if (!hasElement) {
    const plain = fragment.textContent ?? "";
    container.replaceChildren();
    plain.split(/\r?\n/).forEach((line, index) => {
      if (index > 0) container.appendChild(document.createElement("br"));
      if (line) container.appendChild(document.createTextNode(line));
    });
    return;
  }
  container.appendChild(fragment);
}

window.updateView = ({ state = "downloading", progress = 0, version = "", notes = "" } = {}) => {
  currentState = state;
  root.dataset.state = state;
  const fill = el(".fill");
  renderNotes(notes);
  root.dataset.notes = el(".notes").textContent.trim() ? "true" : "false";
  if (state === "downloading") {
    el(".title").textContent = "正在更新 Sbot";
    fill.style.width = `${progress}%`;
    el(".pct").textContent = `${Math.round(progress)}%`;
  } else if (state === "ready") {
    el(".title").textContent = "更新已就绪";
    fill.style.width = "100%";
    el(".version").textContent = version ? `Sbot ${version}` : "";
    el(".action").textContent = "更新并重启";
  } else if (state === "manual") {
    el(".title").textContent = "请手动下载更新";
    fill.style.width = "0%";
    el(".pct").textContent = "";
    el(".version").textContent = "";
  } else {
    el(".title").textContent = "更新失败";
    el(".action").textContent = "重试下载";
  }
};

const params = new URLSearchParams(location.search);
const theme = params.get("theme");
if (theme === "light" || (theme !== "dark" && matchMedia("(prefers-color-scheme: light)").matches)) {
  document.documentElement.classList.add("light");
}
window.updateView({
  state: params.get("state") || "downloading",
  progress: Number(params.get("progress") || 0),
  version: params.get("version") || "",
  notes: params.get("notes") || "",
});

const desktopUpdate = window.sbotUpdate;
if (desktopUpdate) {
  desktopUpdate.onStatus((state) => window.updateView(state));
  void desktopUpdate.getState().then((state) => {
    if (state && state.state && state.state !== "idle") window.updateView(state);
  });
  el(".action").addEventListener("click", () => {
    if (currentState === "ready" || currentState === "error") void desktopUpdate.action();
  });
  el(".link").addEventListener("click", (event) => {
    event.preventDefault();
    void desktopUpdate.openLatest();
  });
  document.querySelector(".close").addEventListener("click", () => desktopUpdate.close());
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") desktopUpdate.close();
  });
  // 说明里的链接交给系统浏览器打开（主进程 setWindowOpenHandler / will-navigate 也会兜底）
  el(".notes").addEventListener("click", (event) => {
    const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!anchor) return;
    event.preventDefault();
    const href = anchor.getAttribute("href") || "";
    if (/^https?:\/\//i.test(href)) void desktopUpdate.openExternal(href);
  });
} else {
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") window.close();
  });
}
