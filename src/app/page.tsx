import showcasesConfig from "../../showcases.json";

interface ShowcaseEntry {
  slug: string;
  title: string;
  description: string;
  repo: string;
  ref: string;
  mount: string;
  demoMount?: string;
}

const showcases: ShowcaseEntry[] = showcasesConfig.showcases;

function ensureTrailingSlash(path: string): string {
  return path.endsWith("/") ? path : `${path}/`;
}

export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-between px-6 py-16">
      <div className="space-y-12">
        <header className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <h1 className="text-2xl font-semibold tracking-tight">noblephox</h1>
            <a
              href="https://github.com/noblephox"
              className="text-sm text-[var(--fg-muted)] transition-colors hover:text-[var(--fg)]"
              rel="noreferrer"
              target="_blank"
            >
              GitHub ↗
            </a>
          </div>
          <p className="text-sm leading-relaxed text-[var(--fg-muted)]">
            Tools, UI kits, and live project showcases.
          </p>
        </header>

        <section className="space-y-4">
          <h2 className="text-xs font-medium uppercase tracking-wider text-[var(--fg-muted)]">
            Showcases
          </h2>
          <div className="grid gap-3">
            {showcases.map((item) => (
              <article
                key={item.slug}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 transition-colors hover:bg-[var(--surface-hover)]"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-base font-medium">{item.title}</h3>
                  <a
                    href={`https://github.com/${item.repo}`}
                    className="font-mono text-xs text-[var(--fg-muted)] transition-colors hover:text-[var(--fg)]"
                    rel="noreferrer"
                    target="_blank"
                  >
                    {item.repo}
                  </a>
                </div>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--fg-muted)]">
                  {item.description}
                </p>
                <div className="mt-4 flex flex-wrap items-center gap-4 text-sm font-medium">
                  <a
                    href={ensureTrailingSlash(item.mount)}
                    className="text-[var(--accent)] hover:underline"
                  >
                    Docs →
                  </a>
                  {item.demoMount ? (
                    <a
                      href={ensureTrailingSlash(item.demoMount)}
                      className="text-[var(--accent)] hover:underline"
                    >
                      Interactive Demo →
                    </a>
                  ) : null}
                </div>
              </article>
            ))}
          </div>
        </section>
      </div>

      <footer className="pt-12 text-xs text-[var(--fg-muted)]">
        noblephox.github.io
      </footer>
    </main>
  );
}
