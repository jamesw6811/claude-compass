// What the local servers have in common.
import type { IncomingMessage, Server } from "node:http";

/** Asked for by this computer's own name. Another site that points its name here is turned away by this. */
export const isLocal = (host = "") => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);

/** Resolves to the port once it listens (0 picks a free one), and fails if it can't. */
export async function listen(server: Server, port: number, host = "127.0.0.1") {
  await new Promise<void>((ok, bad) => {
    server.once("error", bad);
    server.listen(port, host, ok);
  });
  return (server.address() as { port: number }).port;
}

/** What was sent, or undefined if it's longer than `most` bytes. */
export async function bodyOf(req: IncomingMessage, most: number): Promise<Buffer<ArrayBuffer> | undefined> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    parts.push(c as Buffer);
    if ((size += (c as Buffer).length) > most) return undefined;
  }
  return Buffer.concat(parts);
}
