// Loaded with `node --import` ahead of the API, for the contract harness only.
// `@clerk/backend` takes `globalThis.fetch` when it is imported and has no
// setting for the host this server would pass through, so its one host is
// pointed at the harness here. Everything else about the library is untouched.
const target = process.env.CONTRACT_CLERK_URL;
if (!target) throw new Error("CONTRACT_CLERK_URL is required");
const real = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = typeof input === "string" || input instanceof URL ? String(input) : input.url;
  const { origin, pathname, search } = new URL(url);
  if (origin !== "https://api.clerk.com") {
    return Promise.reject(new Error(`the contract harness does not talk to ${origin}`));
  }
  return real(`${target}${pathname}${search}`, init);
};
