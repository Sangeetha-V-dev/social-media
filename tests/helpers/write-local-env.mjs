// `npm run env:local` — writes .env.development.local from the running local Supabase stack.
import { writeLocalEnvFile } from "./local-supabase-env.mjs";

const { file, count } = writeLocalEnvFile();
console.log(`Wrote ${file} with ${count} values (not printed).`);
