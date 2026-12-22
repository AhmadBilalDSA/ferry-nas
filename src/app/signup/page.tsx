"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AuthShell } from "@/components/AuthShell";

export default function Signup() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [invite, setInvite] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, invite }),
      });
      if (res.ok) {
        router.replace("/");
        router.refresh();
      } else {
        const d = await res.json().catch(() => ({}));
        setError(d.error ?? "sign up failed");
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell subtitle="Create your account.">
      <form onSubmit={submit} className="space-y-3">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink2">Username</span>
          <input className="field" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" placeholder="3–32 characters" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink2">Password</span>
          <input className="field" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" placeholder="at least 6 characters" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink2">Team invite code</span>
          <input className="field" type="password" value={invite} onChange={(e) => setInvite(e.target.value)} placeholder="from your admin" />
        </label>

        {error && <div className="rounded-lg bg-danger/12 px-3 py-2 text-sm text-danger">{error}</div>}

        <button type="submit" disabled={busy || !username || !password || !invite} className="btn btn-primary w-full">
          {busy ? "Creating…" : "Create account"}
        </button>
      </form>
      <p className="mt-4 text-center text-sm text-ink3">
        Already have an account?{" "}
        <Link href="/login" className="text-accent hover:underline">
          Sign in
        </Link>
      </p>
    </AuthShell>
  );
}
