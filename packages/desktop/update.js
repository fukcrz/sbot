// 更新页版式：状态由宿主通过 window.updateView(...) 驱动；预览时用 URL 参数 ?state=&progress=&version=&theme=
const root = document.querySelector(".update");
const el = (selector) => root.querySelector(selector);

window.updateView = ({ state = "downloading", progress = 0, version = "" } = {}) => {
  root.dataset.state = state;
  const fill = el(".fill");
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
});
