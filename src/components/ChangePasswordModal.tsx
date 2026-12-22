"use client";

import { useState } from "react";

export function ChangePasswordModal({ username, onClose }: { username: string | null; onClose: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const mismatch = confirm.length > 0 && next !== confirm;
  const canSubmit = !busy && !done && current.length > 0 && next.length >= 6 && next === confirm;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.ok) setError(d.error ?? "could not change password");
      else {
        setDone(true);
        setCurrent("");
        setNext("");
        setConfirm("");
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <form onClick={(e) => e.stopPropagation()} onSubmit={submit} className="card w-full max-w-md p-6">
        <h2 className="text-lg font-semibold text-ink">Change password</h2>
        <p className="mt-1 text-sm text-ink2">{username ? `Signed in as ${username}.` : "Update your sign-in password."}</p>

        {/* Hidden username field so password managers file the new password under the right login. */}
        {username && <input type="text" name="username" value={username} autoComplete="username" readOnly hidden />}

        <label className="mt-5 block">
          <span className="mb-1 block text-xs font-medium text-ink2">Current password</span>
          <input
            className="field"
            type="password"
            autoFocus
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            autoComplete="current-password"
            disabled={done}
          />
        </label>
        <label className="mt-3 block">
          <span className="mb-1 block text-xs font-medium text-ink2">New password</span>
          <input
            className="field"
            type="password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            autoComplete="new-password"
            disabled={done}
          />
        </label>
        <label className="mt-3 block">
          <span className="mb-1 block text-xs font-medium text-ink2">Confirm new password</span>
          <input
            className="field"
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="new-password"
            disabled={done}
          />
        </label>
        <p className="mt-2 text-xs text-ink3">
          {mismatch ? "Passwords don't match." : "At least 6 characters. Other devices stay signed in until their session expires."}
        </p>

        {error && <div className="mt-4 rounded-lg bg-danger/12 px-3 py-2 text-sm text-danger">{error}</div>}
        {done && <div className="mt-4 rounded-lg bg-success/12 px-3 py-2 text-sm text-success">Password changed.</div>}

        <div className="mt-6 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn btn-ghost">
            {done ? "Done" : "Cancel"}
          </button>
          {!done && (
            <button type="submit" disabled={!canSubmit} className="btn btn-primary">
              {busy ? "Saving…" : "Change password"}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
