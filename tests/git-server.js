// A Git server on this computer, for tests: `git http-backend` behind a login.
import { spawn } from "node:child_process";
import http from "node:http";

/**
 * Serves the repositories in `root`. `allow({ user, secret, url })` says whether a
 * request may go ahead; `onRequest(request)` sees each. `protocol: false` is a
 * server from before version 2 of the protocol. Resolves to `{ host, close }`.
 */
export async function serveGit(root, { allow = () => true, onRequest, protocol = true } = {}) {
  const server = http.createServer((request, response) => {
    onRequest?.(request);
    const [user, secret] = Buffer.from(request.headers.authorization?.split(" ")[1] ?? "", "base64")
      .toString()
      .split(":");
    const url = new URL(request.url, "http://x");
    const verdict = allow({ user, secret, url, request });
    if (verdict !== true) {
      const {
        status,
        headers = {},
        body = "",
      } = verdict || {
        status: 401,
        headers: { "www-authenticate": 'Basic realm="x"' },
      };
      request.resume();
      response.writeHead(status, headers).end(body);
      return;
    }
    const cgi = spawn("git", ["http-backend"], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        ...(protocol && { GIT_PROTOCOL: request.headers["git-protocol"] ?? "" }),
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: request.method,
        CONTENT_TYPE: request.headers["content-type"] ?? "",
        HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
        REMOTE_USER: user,
      },
    });
    cgi.stdin.on("error", () => {});
    request.pipe(cgi.stdin);
    const out = [];
    cgi.stdout.on("data", (chunk) => out.push(chunk));
    cgi.on("close", () => {
      const all = Buffer.concat(out);
      const split = all.indexOf("\r\n\r\n");
      const headers = all.subarray(0, split).toString().split("\r\n");
      for (const line of headers) {
        const [name, value] = line.split(/: (.*)/);
        if (name.toLowerCase() === "status") response.statusCode = parseInt(value, 10);
        else response.setHeader(name, value);
      }
      response.end(all.subarray(split + 4));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    host: `127.0.0.1:${server.address().port}`,
    close: () => (server.closeAllConnections(), server.close()),
  };
}
