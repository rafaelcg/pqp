/** A stand-in for Clerk: one signing key, its JWKS, and a profile for anybody. */
import { createHmac, createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const KID = "ins_contract";
const pair = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const ours = pair();
const theirs = pair();

export async function startClerk() {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://clerk").pathname;
    res.setHeader("Content-Type", "application/json");
    if (req.headers.authorization !== `Bearer ${CLERK_SECRET}`) {
      res.statusCode = 401;
      res.end(JSON.stringify({ errors: [{ code: "clerk_key_invalid", message: "bad key" }] }));
    } else if (path === "/v1/jwks") {
      const jwk = ours.publicKey.export({ format: "jwk" });
      res.end(JSON.stringify({ keys: [{ ...jwk, kid: KID, alg: "RS256", use: "sig" }] }));
    } else if (path.startsWith("/v1/users/")) {
      const id = decodeURIComponent(path.slice("/v1/users/".length));
      res.end(
        JSON.stringify({
          object: "user",
          id,
          first_name: "Conta",
          last_name: id.slice(-6),
          email_addresses: [],
          phone_numbers: [],
          web3_wallets: [],
          external_accounts: [],
          public_metadata: {},
          private_metadata: {},
          unsafe_metadata: {},
        }),
      );
    } else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => server.close(),
  };
}

export const CLERK_SECRET = "sk_test_contract_harness";

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** A session token as Clerk mints it, with anything about it changed. */
export function mint(
  claims: Record<string, unknown>,
  options: { header?: Record<string, unknown>; key?: "ours" | "theirs" | "hmac" } = {},
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT", kid: KID, ...options.header };
  const payload = { iss: "https://clerk.contract", iat: now, nbf: now - 10, exp: now + 60, ...claims };
  const signed = `${b64(header)}.${b64(payload)}`;
  if (options.key === "hmac") {
    // The classic confusion: the public key used as an HMAC secret.
    const secret = ours.publicKey.export({ type: "spki", format: "pem" });
    return `${signed}.${createHmac("sha256", secret).update(signed).digest("base64url")}`;
  }
  const key: KeyObject = (options.key === "theirs" ? theirs : ours).privateKey;
  const digest = String(header.alg).replace(/^RS/, "RSA-SHA");
  const known = ["RSA-SHA256", "RSA-SHA384", "RSA-SHA512"].includes(digest);
  return `${signed}.${createSign(known ? digest : "RSA-SHA256").update(signed).sign(key, "base64url")}`;
}
