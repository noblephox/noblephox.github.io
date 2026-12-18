import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "404 · noblephox",
  description: "The requested page could not be found.",
};

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center px-6 py-16">
      <div className="space-y-4">
        <p className="font-mono text-xs text-[var(--fg-muted)]">404</p>
        <h1 className="text-2xl font-semibold tracking-tight">
          Page not found
        </h1>
        <p className="text-sm leading-relaxed text-[var(--fg-muted)]">
          There is nothing at this address. It may have moved or been removed.
        </p>
        <div className="pt-2">
          <Link
            href="/"
            className="text-sm font-medium text-[var(--accent)] hover:underline"
          >
            Back to noblephox →
          </Link>
        </div>
      </div>
    </main>
  );
}
