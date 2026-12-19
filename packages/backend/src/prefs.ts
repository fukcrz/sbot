import type { ClientPrefs } from "@sbot/protocol";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

/**
 * 客户端偏好（主题、字号、附件复制开关等）存在直连后端，换浏览器/设备打开同一后端得到同一套偏好。
 * 纯瞬时 UI 状态（展开的分组、当前面板）仍然留在浏览器内存。
 */
export class PrefsStore {
  private readonly file: string;
  private current: ClientPrefs | null = null;

  constructor(dataDir: string) {
    this.file = join(resolve(dataDir), "client-prefs.json");
  }

  async start(): Promise<void> {
    try {
      const raw = await readFile(this.file, "utf8");
      const parsed = JSON.parse(raw) as Partial<ClientPrefs>;
      if (parsed && typeof parsed === "object") {
        this.current = {
          theme: typeof parsed.theme === "string" ? parsed.theme : "dark",
          settings: (parsed.settings && typeof parsed.settings === "object" ? parsed.settings : {}) as Record<string, unknown>,
        };
      }
    } catch {
      this.current = null;
    }
  }

  get(): ClientPrefs | null {
    return this.current ? { theme: this.current.theme, settings: { ...this.current.settings } } : null;
  }

  async save(input: ClientPrefs): Promise<void> {
    const next: ClientPrefs = {
      theme: typeof input?.theme === "string" && input.theme ? input.theme : "dark",
      settings: input?.settings && typeof input.settings === "object" ? input.settings : {},
    };
    this.current = next;
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    await rename(tmp, this.file);
  }
}
