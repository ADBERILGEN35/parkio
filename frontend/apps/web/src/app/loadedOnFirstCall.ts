type AnyMethod = (...args: never[]) => Promise<unknown>;

/**
 * `Listed` when it is a list written out (a tuple, `as const`) that names every method of `Client`;
 * otherwise a type that says what is wrong, so that the compiler refuses the list. A list typed as
 * a plain array could leave methods out unnoticed.
 */
export type EveryMethod<Client, Listed extends readonly (keyof Client)[]> = number extends Listed['length']
  ? { readonly notWrittenOut: 'list the methods as a tuple, with as const' }
  : Exclude<keyof Client, Listed[number]> extends never
    ? Listed
    : { readonly unlisted: Exclude<keyof Client, Listed[number]> };

/**
 * A client whose code loads on the first call of any of its methods (WX-28). It has the methods
 * that `methods` lists, every one of the client's; each waits for the load and then calls the
 * client's own method. The load runs once; calls made while it runs share it. A load that fails
 * rejects the calls waiting for it, and the next call runs it again: that helps after a failed
 * request, not when the file is gone after a release, which only a reload of the page brings back
 * (sdk.ts offers it). Every method of such a client must answer with a promise.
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
