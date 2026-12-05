"use client";

import { useState } from "react";
import { Button, Field, Input, MessageBar, MessageBarBody, Spinner, makeStyles, tokens } from "@fluentui/react-components";

const useStyles = makeStyles({
  page: {
    minHeight: "100dvh",
    display: "grid",
    placeItems: "center",
    padding: tokens.spacingHorizontalL,
    backgroundColor: tokens.colorNeutralBackground2,
  },
  card: {
    width: "min(360px, 100%)",
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalL,
    padding: "32px 28px",
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
  },
  brand: { display: "flex", alignItems: "center", gap: "10px", fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold },
  mark: { width: "28px", height: "28px" },
  note: { margin: 0, color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase300 },
});

export function LoginForm() {
  const s = useStyles();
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
    <main className={s.page}>
      <form className={s.card} onSubmit={submit}>
        <div className={s.brand}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/mark.svg" alt="" className={s.mark} />
          Redstone
        </div>
        <p className={s.note}>Sign in to chat with the models on this PC.</p>
        {error && (
          <MessageBar intent="error">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        )}
        <Field label="Username" required>
          <Input value={username} onChange={(_, d) => setUsername(d.value)} autoComplete="username" autoFocus />
        </Field>
        <Field label="Password" required>
          <Input type="password" value={password} onChange={(_, d) => setPassword(d.value)} autoComplete="current-password" />
        </Field>
        <Button appearance="primary" type="submit" disabled={busy} icon={busy ? <Spinner size="tiny" /> : undefined}>
          Sign in
        </Button>
      </form>
    </main>
  );
}
