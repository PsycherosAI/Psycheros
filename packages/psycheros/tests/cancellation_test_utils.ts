export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => resolve = done);
  return { promise, resolve };
}

export async function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("cancellation stalled")),
          1000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function withEndpoint(
  handler: (request: Request) => Response | Promise<Response>,
  run: () => Promise<void>,
  onResponse?: () => void,
) {
  const originalFetch = globalThis.fetch;
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen() {} },
    handler,
  );
  // Only redirect fixed provider URLs; request I/O and cancellation remain real.
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const response = await originalFetch(
      `http://127.0.0.1:${server.addr.port}/speech${url.search}`,
      init,
    );
    onResponse?.();
    return response;
  };
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
    await server.shutdown();
  }
}
