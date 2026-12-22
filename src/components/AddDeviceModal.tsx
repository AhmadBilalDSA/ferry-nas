"use client";

import { useState } from "react";

export function AddDeviceModal({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const [form, setForm] = useState({
    name: "",
    host: "",
    share: "",
    basePath: "",
    reserveGiB: "100",
    username: "",
    password: "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/devices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, reserveGiB: Number(form.reserveGiB) || 0 }),
      });
      const d = await res.json();
      if (!d.ok) setError(d.error ?? "failed to add device");
      else {
        onAdded();
        onClose();
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={submit}
        className="card w-full max-w-md p-6"
      >
        <h2 className="text-lg font-semibold text-ink">Add a device</h2>
        <p className="mt-1 text-sm text-ink2">An SMB share on your network to copy files onto.</p>

        <div className="mt-5 space-y-3">
          <Field label="Display name" placeholder="e.g. Studio NAS" value={form.name} onChange={set("name")} />
          <div className="grid grid-cols-2 gap-3">
            <Field label="Host / IP" placeholder="192.168.1.20" value={form.host} onChange={set("host")} />
            <Field label="Share" placeholder="Storage" value={form.share} onChange={set("share")} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Sub-folder (optional)" placeholder="RealEstate-2026" value={form.basePath} onChange={set("basePath")} />
            <Field label="Keep free (GiB)" type="number" value={form.reserveGiB} onChange={set("reserveGiB")} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="SMB username" placeholder="user" value={form.username} onChange={set("username")} autoComplete="off" />
            <Field label="SMB password" type="password" value={form.password} onChange={set("password")} autoComplete="new-password" />
          </div>
        </div>

        {error && <div className="mt-4 rounded-lg bg-danger/12 px-3 py-2 text-sm text-danger">{error}</div>}

        <div className="mt-6 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn btn-ghost">
            Cancel
          </button>
          <button type="submit" disabled={busy} className="btn btn-primary">
            {busy ? "Testing…" : "Test & add"}
          </button>
        </div>
      </form>
    </div>
  );
}

function Field({
  label,
  ...props
}: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-ink2">{label}</span>
      <input className="field" {...props} />
    </label>
  );
}
