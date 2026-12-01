import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// Import boundaries from docs/PROJECT_FOLDER_STRUCTURE.md section 4.
const ADMIN_CLIENT = {
  group: ["@/lib/supabase/admin", "**/lib/supabase/admin"],
  message:
    "The admin (secret key) client may only be imported from lib/**, app/api/** and features/**/worker.ts.",
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      "react/no-danger": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/ban-ts-comment": [
        "error",
        { "ts-ignore": true, "ts-expect-error": "allow-with-description" },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "MemberExpression[object.name='process'][property.name='env']",
          message: "Read environment variables only through config/env.ts or config/env.client.ts.",
        },
      ],
    },
  },
  {
    // The only places allowed to read process.env directly.
    files: [
      "config/env.ts",
      "config/env.client.ts",
      "next.config.ts",
      "playwright.config.ts",
      "vitest.config.mts",
      "instrumentation.ts",
      "tests/**",
      "**/*.test.ts",
      "**/*.test.tsx",
    ],
    rules: { "no-restricted-syntax": "off" },
  },
  {
    // Everything outside the allowed folders: no admin client.
    files: ["app/**", "components/**", "features/**", "hooks/**", "config/**"],
    ignores: ["app/api/**", "features/**/worker.ts", "**/*.test.ts", "**/*.test.tsx"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [ADMIN_CLIENT] }],
    },
  },
  {
    // lib/ never imports from features/, components/ or app/.
    files: ["lib/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/features/*", "@/components/*", "@/app/*"],
              message: "lib/ must not import from features/, components/ or app/.",
            },
          ],
        },
      ],
    },
  },
  {
    // components/ never imports from features/ or lib/supabase.
    files: ["components/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            ADMIN_CLIENT,
            {
              group: ["@/features/*", "@/lib/supabase/*", "@/app/*"],
              message: "components/ must not import from features/, lib/supabase or app/.",
            },
          ],
        },
      ],
    },
  },
  {
    // A feature reaches another feature only through queries.ts, types.ts or components/.
    files: ["features/**"],
    ignores: ["features/**/worker.ts", "**/*.test.ts", "**/*.test.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            ADMIN_CLIENT,
            {
              group: [
                "@/features/*/actions",
                "@/features/*/worker",
                "@/features/*/schemas",
                "@/features/*/hooks/*",
                "@/app/*",
              ],
              message:
                "Import another feature only through its queries.ts, types.ts or components/. Use a relative import inside the same feature.",
            },
          ],
        },
      ],
    },
  },
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    ".claude/**",
    "supabase/**",
    "playwright-report/**",
    "test-results/**",
    "types/database.types.ts",
  ]),
]);

export default eslintConfig;
