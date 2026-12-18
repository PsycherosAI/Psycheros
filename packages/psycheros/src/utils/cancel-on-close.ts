/** I abort before a generator queues closure behind an outstanding read. */
export function cancelOnClose<T, R, N>(
  stream: AsyncGenerator<T, R, N>,
  controller: AbortController,
): AsyncGenerator<T, R, N> {
  const close = stream.return.bind(stream);
  const fail = stream.throw.bind(stream);
  stream.return = (value) => {
    controller.abort();
    return close(value);
  };
  stream.throw = (error) => {
    controller.abort(error);
    return fail(error);
  };
  return stream;
}
