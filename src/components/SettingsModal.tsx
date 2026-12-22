"use client";

import { useEffect, useState } from "react";

export function SettingsModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [engineHost, setEngineHost] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/settings")
      .then((r) => r.json())
      .then((d) => {
        if (d.ok) setEngineHost(d.settings.engineHost);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ engineHost }),
      });
      const d = await res.json();
      if (!d.ok) setError(d.error ?? "failed to save");
      else {
        setOk(`Connected — ${d.remotes?.length ?? 0} remotes found. Saved.`);
        onSaved();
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
        <h2 className="text-lg font-semibold text-ink">Settings</h2>
        <p className="mt-1 text-sm text-ink2">Where Ferry finds the transfer engine.</p>

        <label className="mt-5 block">
          <span className="mb-1 block text-xs font-medium text-ink2">Engine host</span>
          <input
            className="field font-mono"
            value={engineHost}
            onChange={(e) => setEngineHost(e.target.value)}
            placeholder="admin@192.168.1.10"
            disabled={!loaded}
            spellCheck={false}
          />
        </label>
        <p className="mt-2 text-xs text-ink3">
          The machine running rclone. Its IP can change when it reboots — if transfers start failing with a
          connection timeout, put the new address here.
        </p>

        {error && <div className="mt-4 rounded-lg bg-danger/12 px-3 py-2 text-sm text-danger">{error}</div>}
        {ok && <div className="mt-4 rounded-lg bg-success/12 px-3 py-2 text-sm text-success">{ok}</div>}

        <div className="mt-6 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn btn-ghost">
            Close
          </button>
          <button type="submit" disabled={busy || !loaded} className="btn btn-primary">
            {busy ? "Testing…" : "Test & save"}
          </button>
        </div>
      </form>
    </div>
  );
}
