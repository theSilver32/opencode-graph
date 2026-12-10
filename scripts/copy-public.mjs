// Copy the static UI into dist/web/public (after tsc).
import { chmod, cp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
await rm(path.join(root, "dist", "web", "public"), { recursive: true, force: true });
await cp(path.join(root, "src", "web", "public"), path.join(root, "dist", "web", "public"), { recursive: true });

// Make the MCP server bin executable (tsc keeps the shebang). No-op where chmod does not exist.
try {
  await chmod(path.join(root, "dist", "server", "mcp.js"), 0o755);
} catch {
  // platform without POSIX permissions
}
