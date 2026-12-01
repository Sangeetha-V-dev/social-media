import Link from "next/link";

export default function NotFound() {
  return (
    <main id="main-content" className="flex flex-1 items-center justify-center px-4 py-24">
      <div className="max-w-sm text-center">
        <p className="font-mono text-xs text-muted">404</p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">Page not found</h1>
        <p className="mt-2 text-sm text-muted">
          The page does not exist, or you do not have access to it.
        </p>
        <Link
          href="/"
          className="mt-6 inline-flex h-9 items-center rounded-control bg-primary px-3 text-sm font-medium text-primary-fg hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          Go to the home page
        </Link>
      </div>
    </main>
  );
}
