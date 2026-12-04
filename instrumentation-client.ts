// Runs in the browser before the app becomes interactive.
import { z } from "zod";

// The Content-Security-Policy forbids eval. Zod normally probes for it with a
// `new Function` inside try/catch; the browser reports that as a policy violation
// even though it is caught. `jitless` skips the probe (validation works the same,
// without the generated fast path).
z.config({ jitless: true });
