### Windows

- 下载 `Sbot-Setup-<版本>.exe` 运行安装；安装包未做代码签名，首次运行如出现 SmartScreen 提示，选择「更多信息 → 仍要运行」。
- 支持应用内自动更新（空闲时自动安装更新 / 本机会话输入 `/update-restart`）。

### macOS（未签名版本，首发）

- 下载 `Sbot-<版本>-arm64.dmg`（Apple 芯片）或 `Sbot-<版本>-x64.dmg`（Intel），打开后把 Sbot 拖进「应用程序」。
- 本版本未做 Apple 开发者签名与公证，首次打开会被 Gatekeeper 拦截，属预期行为：
  1. macOS 15 及以上：先双击一次（提示无法验证开发者），再到「系统设置 → 隐私与安全性」，在底部点击「仍要打开」并确认；
  2. macOS 13/14：在「应用程序」里右键 Sbot → 选择「打开」；
  3. 如仍提示已损坏或无法验证，在终端执行 `xattr -dr com.apple.quarantine /Applications/Sbot.app` 后重试。
- macOS 首发版不支持应用内自动更新，请到本 Release 页面手动下载新版本安装包覆盖安装；`Sbot-<版本>-<架构>.zip` 为免挂载包，内容与 dmg 相同。

### Linux（AppImage / deb / rpm）

- AppImage（免安装）：`chmod +x Sbot-<版本>-x86_64.AppImage && ./Sbot-<版本>-x86_64.AppImage`；若提示缺少 FUSE，安装 `libfuse2` 或改用 `./Sbot-<版本>-x86_64.AppImage --appimage-extract-and-run`。
- deb（Debian / Ubuntu）：`sudo apt install ./Sbot-<版本>-amd64.deb`（或 `sudo dpkg -i` 后 `sudo apt -f install`）。
- rpm（Fedora / openSUSE 等）：`sudo dnf install ./Sbot-<版本>-x86_64.rpm`（或 `sudo zypper install`）。
- arm64 包请按上述命令替换为对应架构文件名。
- Linux 首发版不支持应用内自动更新，请到本 Release 页面手动下载新版本安装包；包未做 GPG 签名，包管理器提示未签名时按提示确认即可。
- 数据目录：Windows `%APPDATA%\Sbot\sbot-data`，macOS `~/Library/Application Support/Sbot/sbot-data`，Linux `~/.config/Sbot/sbot-data`；卸载不会自动删除该目录。
- 同一系统上 AppImage 与 deb/rpm 共用同一数据目录与单实例锁，不能同时运行两个版本。
