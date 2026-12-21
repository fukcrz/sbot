// 更新页状态由宿主通过 IPC 驱动；预览时用 URL 参数 ?state=&progress=&version=&notes=&theme=
const root = document.querySelector(".update");
const el = (selector) => root.querySelector(selector);
let currentState = "downloading";

window.updateView = ({ state = "downloading", progress = 0, version = "", notes = "" } = {}) => {
  currentState = state;
  root.dataset.state = state;
  const fill = el(".fill");
  el(".notes").textContent = typeof notes === "string" ? notes : "";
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
}
