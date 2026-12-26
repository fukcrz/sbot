import { useState, type FormEvent } from "react";
import { Icon } from "../../components/Icon";
import { useAuthGate, loginWithPassword, refreshAuthGate } from "./gateState";

function HttpsGuide() {
  const address = `https://${window.location.host}/`;
  return (
    <main className="authGate">
      <section className="authCard">
        <div className="authMark"><Icon name="lock" /></div>
        <h1>需要 HTTPS</h1>
        <p>当前连接未加密，请改用 HTTPS 地址打开。</p>
        <code className="authHttps">{address}</code>
      </section>
    </main>
  );
}

function LoginPanel() {
  const gate = useAuthGate();
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (gate.kind !== "login") return null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!password) {
      setError("请输入访问密码");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await loginWithPassword(password, remember);
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败，请重试");
      setBusy(false);
    }
  };

  return (
    <main className="authGate">
      <form className="authCard" onSubmit={submit}>
        <div className="authMark"><Icon name="lock" /></div>
        <h1>Sbot</h1>
        <label className="authField">
          <span>访问密码</span>
          <input
            type="password"
            name="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={busy}
          />
        </label>
        <label className="authRemember">
          <input
            type="checkbox"
            name="remember"
            checked={remember}
            onChange={(event) => setRemember(event.target.checked)}
            disabled={busy}
          />
          <span>在此设备保持登录 30 天</span>
        </label>
        {error ? <p className="authError" role="alert">{error}</p> : null}
        <button className="primary authSubmit" type="submit" disabled={busy}>
          {busy ? "登录中…" : "登录"}
        </button>
      </form>
    </main>
  );
}

export function AuthGate() {
  const gate = useAuthGate();
  if (gate.kind === "checking") {
    return <main className="authGate"><div className="authPending">正在连接…</div></main>;
  }
  if (gate.kind === "https") return <HttpsGuide />;
  if (gate.kind === "locked") {
    return (
      <main className="authGate">
        <section className="authCard">
          <div className="authMark"><Icon name="lock" /></div>
          <h1>访问密码配置损坏</h1>
          <p>请在 Sbot 桌面端重置访问密码。</p>
        </section>
      </main>
    );
  }
  if (gate.kind === "error") {
    return (
      <main className="authGate">
        <section className="authCard">
          <div className="authMark"><Icon name="lock" /></div>
          <p>{gate.message}</p>
          <button className="primary authSubmit" type="button" onClick={() => void refreshAuthGate()}>
            重试
          </button>
        </section>
      </main>
    );
  }
  if (gate.kind === "login") return <LoginPanel />;
  return null;
}
