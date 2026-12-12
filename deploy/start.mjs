// Starts the API and the web server in one container (see the root Dockerfile).
// The API listens only on localhost; the web server is the public entry point on $PORT and
// proxies /api/* to it. If either process exits, the container exits so the host restarts it.
import { spawn } from "node:child_process";

const publicPort = process.env.PORT ?? "10000";
const apiPort = process.env.API_PORT ?? "4000";

// Keep the two Node heaps inside a 512 MB free instance (the ONNX model lives outside the JS heap).
const heap = (mb) => `--max-old-space-size=${mb}`;

const children = [
  spawn("node", [heap(256), "dist/index.js"], {
    cwd: "/app/api",
    stdio: "inherit",
    env: { ...process.env, PORT: apiPort, HOST: "127.0.0.1" },
  }),
  spawn("node", [heap(128), "server.js"], {
    cwd: "/app/web",
    stdio: "inherit",
    env: { ...process.env, PORT: publicPort, HOSTNAME: "0.0.0.0", BACKEND_URL: `http://127.0.0.1:${apiPort}` },
  }),
];

let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const c of children) c.kill("SIGTERM");
  setTimeout(() => process.exit(code), 5000).unref();
}
for (const c of children) c.on("exit", (code) => stop(code ?? 1));
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => stop(0));
