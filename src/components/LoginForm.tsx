"use client";

import { useState } from "react";
import { Button, Field, Input, MessageBar, MessageBarBody, Spinner } from "@fluentui/react-components";

export function LoginForm() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username || !password) {
      setError("Enter your username and password.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      if (!res.ok) {
        setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Sign-in failed.");
        return;
      }
      const from = new URLSearchParams(location.search).get("from");
      location.href = from?.startsWith("/") && !from.startsWith("//") ? from : "/";
    } catch {
      setError("Couldn't reach the server.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="signin">
      <div className="home-glow" aria-hidden />
      <form className="signin-card" onSubmit={submit}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/mark.svg" alt="" className="signin-mark" />
        <h1 className="signin-title">
          <span className="home-hi">Redstone</span>
        </h1>
        <p className="signin-note">Sign in to chat with the models on this PC.</p>
        {error && (
          <MessageBar intent="error">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        )}
        <Field label="Username" required>
          <Input size="large" value={username} onChange={(_, d) => setUsername(d.value)} autoComplete="username" autoFocus />
        </Field>
        <Field label="Password" required>
          <Input size="large" type="password" value={password} onChange={(_, d) => setPassword(d.value)} autoComplete="current-password" />
        </Field>
        <Button appearance="primary" className="signin-go" type="submit" disabled={busy} icon={busy ? <Spinner size="tiny" /> : undefined}>
          Sign in
        </Button>
      </form>
    </main>
  );
}
