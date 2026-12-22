// Lets `node --test` load the app's TypeScript as it is: resolves "@/..." and
// drops the "server-only" marker. Needs Node 22.18 or newer.
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

const src = pathToFileURL(join(import.meta.dirname, "..", "src") + "/").href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "server-only") return { url: "data:text/javascript,", shortCircuit: true };
    if (spec.startsWith("@/")) return next(`${src}${spec.slice(2)}.ts`, ctx);
    return next(spec, ctx);
  },
});
