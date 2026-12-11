type AnyMethod = (...args: never[]) => Promise<unknown>;

/**
 * `Listed` when it names every method of `Client`; otherwise a type that names the methods it
 * misses, so that the compiler refuses the list and says which ones.
 */
export type EveryMethod<Client, Listed extends readonly (keyof Client)[]> =
  Exclude<keyof Client, Listed[number]> extends never
    ? Listed
    : { readonly unlisted: Exclude<keyof Client, Listed[number]> };

/**
 * A client whose code loads on the first call of any of its methods (WX-28). It has the methods
 * that `methods` lists, every one of the client's; each waits for the load and then calls the
 * client's own method. The load runs once; calls made while it runs share it. A load that fails (a
 * file gone after a release, no network) rejects the calls waiting for it and is tried again on
 * the next call. Every method of such a client must answer with a promise.
 */
export function loadedOnFirstCall<
  Client extends { readonly [Name in keyof Client]: AnyMethod },
  const Listed extends readonly (keyof Client & string)[],
>(load: () => Promise<Client>, methods: Listed & EveryMethod<Client, Listed>): Client {
  let loading: Promise<Client> | undefined;
  const loaded = () =>
    (loading ??= load().catch((error: unknown) => {
      loading = undefined;
      throw error;
    }));
  const forward =
    (method: keyof Client & string) =>
    (...args: unknown[]) =>
      loaded().then((client) => Reflect.apply(client[method], client, args) as Promise<unknown>);
  const forwarded = Object.fromEntries(
    (methods as readonly (keyof Client & string)[]).map((method) => [method, forward(method)]),
  );
  // The listed methods are every method of Client (EveryMethod), each answering with a promise.
  return Object.freeze(forwarded) as unknown as Client;
}
