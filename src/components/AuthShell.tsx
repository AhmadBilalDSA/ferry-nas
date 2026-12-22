export function AuthShell({ subtitle, children }: { subtitle: string; children: React.ReactNode }) {
  return (
    <main className="flex min-h-full flex-1 items-center justify-center px-6 py-12">
      <div className="card w-full max-w-sm p-8">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-edge bg-panel2">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" className="text-accent">
              <path
                d="M3 15h18M6 15l-1.5 3.5A1 1 0 0 0 5.4 20h13.2a1 1 0 0 0 .9-1.5L18 15M12 4v7M12 4 9 7M12 4l3 3"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-ink">Ferry</h1>
            <p className="text-sm text-ink2">{subtitle}</p>
          </div>
        </div>
        {children}
      </div>
    </main>
  );
}
