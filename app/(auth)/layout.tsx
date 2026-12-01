import Link from "next/link";

import { siteConfig } from "@/config/site";
import { routes } from "@/lib/constants/routes";

export default function AuthLayout({ children }: LayoutProps<"/">) {
  return (
    <main
      id="main-content"
      className="flex flex-1 flex-col items-center justify-center px-4 py-12 sm:px-6"
    >
      <div className="flex w-full max-w-sm flex-col gap-6">
        <Link
          href={routes.home()}
          className="self-center rounded-control px-1 text-lg font-semibold tracking-tight text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {siteConfig.name}
        </Link>
        <div>{children}</div>
      </div>
    </main>
  );
}
