/**
 * Same-origin proxy to the Express API. The browser only ever talks to this Next.js server,
 * so the session cookie is first-party and there's no CORS surface. Bodies are streamed in
 * both directions, which keeps uploads out of memory here and lets chat answers stream (SSE).
 */
const BACKEND_URL = process.env.BACKEND_URL ?? "http://localhost:4000";

const HOP_BY_HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "host", "content-length"]);

async function proxy(request: Request, ctx: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const { path } = await ctx.params;
  const url = new URL(request.url);
  const target = `${BACKEND_URL}/api/${path.map(encodeURIComponent).join("/")}${url.search}`;

  const headers = new Headers();
  request.headers.forEach((value, key) => {
    if (!HOP_BY_HOP.has(key.toLowerCase())) headers.set(key, value);
  });

  const hasBody = !["GET", "HEAD"].includes(request.method);
  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      body: hasBody ? request.body : undefined,
      redirect: "manual",
      signal: request.signal,
      // Required by Node's fetch when streaming a request body.
      ...(hasBody ? { duplex: "half" } : {}),
    } as RequestInit);
  } catch {
    return Response.json({ error: "The server is unavailable. Please try again shortly." }, { status: 502 });
  }

  const resHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    const k = key.toLowerCase();
    if (!HOP_BY_HOP.has(k) && k !== "content-encoding" && k !== "set-cookie") resHeaders.append(key, value);
  });
  // Set-Cookie must be copied one by one; Headers.forEach would join several into one value.
  for (const c of upstream.headers.getSetCookie()) resHeaders.append("set-cookie", c);
  return new Response(upstream.body, { status: upstream.status, headers: resHeaders });
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE };
