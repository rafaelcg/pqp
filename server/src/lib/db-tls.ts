import { X509Certificate } from "node:crypto";
import pg from "pg";
import { logEvent } from "./log.js";

/**
 * TLS TO POSTGRES. `rust/crates/pqp-platform/src/db_tls.rs` is the same file in
 * Rust; the two must agree, and `tools/rust-contract/tls.mts` checks that they
 * do against a real server.
 *
 * `DATABASE_SSL=true` encrypts and believes any certificate, which is what lets
 * it work with a managed host's private authority and no configuration.
 * `DATABASE_CA_CERT` adds the missing half: with the provider's authority in
 * it, the server's certificate has to be signed by that authority and carry the
 * host name in `DATABASE_URL`. Emptying it is the way back. Runbook:
 * `docs/deploy-vultr.md`, "Checking the database's certificate".
 */

export interface PgSslConfig {
  ssl?: { rejectUnauthorized: false } | { rejectUnauthorized: true; ca: string };
}

/**
 * The authority as PEM. The variable holds the PEM itself or that PEM in
 * base64, which is one line and so survives an env file.
 */
function databaseCa(): string | null {
  const raw = process.env.DATABASE_CA_CERT?.trim();
  if (!raw) {
    return null;
  }
  return raw.includes("-----BEGIN") ? raw : Buffer.from(raw, "base64").toString("utf8");
}

/**
 * Shared, because connections are opened in several places outside the pool
 * (the bus, the breaker's probe, the pollers), and one that disagreed about TLS
 * would simply fail to connect on every managed host.
 */
export function pgSslConfig(): PgSslConfig {
  const ca = databaseCa();
  if (ca) {
    return { ssl: { rejectUnauthorized: true, ca } };
  }
  const useSsl =
    process.env.DATABASE_SSL === "true" || process.env.PGSSLMODE === "require";
  return useSsl ? { ssl: { rejectUnauthorized: false } } : {};
}

/** `SELF_SIGNED_CERT_IN_CHAIN`, `ERR_TLS_CERT_ALTNAME_INVALID` and the rest. */
const CERTIFICATE_CODE = /CERT|SIGNATURE|ISSUER|HOSTNAME|INVALID_CA|PURPOSE|CHAIN/;
const CHECK_TIMEOUT_MS = 5_000;
const RETRY_MS = 30_000;

/** Read the way pg reads it, where `%73slmode` is `sslmode` too. */
function hasSslParameter(connectionString: string): boolean {
  const query = connectionString.slice(connectionString.indexOf("?") + 1);
  return [...new URLSearchParams(query).keys()].some((key) => key.startsWith("ssl"));
}

/**
 * Why this process must not talk to the database, or null.
 *
 * Only the certificate is judged. A database that is down or refuses the
 * password is somebody else's error to report, and returns null here.
 */
export async function databaseCertificateProblem(
  connectionString = process.env.DATABASE_URL,
): Promise<string | null> {
  const ca = databaseCa();
  if (!ca || !connectionString) {
    return null;
  }
  try {
    new X509Certificate(ca);
  } catch {
    return "DATABASE_CA_CERT is not a certificate (PEM, or PEM in base64)";
  }
  // pg lets the URL win over the options, so either of these would switch the
  // check off again without a word.
  if (hasSslParameter(connectionString)) {
    return "DATABASE_URL carries ssl parameters, which override DATABASE_CA_CERT; remove them";
  }
  const client = new pg.Client({
    connectionString,
    ...pgSslConfig(),
    connectionTimeoutMillis: CHECK_TIMEOUT_MS,
  });
  client.on("error", () => {});
  try {
    await client.connect();
    return null;
  } catch (error) {
    const { code, message } = error as Error & { code?: string };
    const refused =
      CERTIFICATE_CODE.test(code ?? "") ||
      message === "The server does not support SSL connections";
    return refused ? `${message}${code ? ` (${code})` : ""}` : null;
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Holds the boot while the database's certificate is not acceptable.
 *
 * Exiting would have Docker restart the process every few seconds, and the
 * reason would scroll past in a loop. Waiting instead keeps one process, not
 * listening and so never healthy: a rolling deploy stops at this replica with
 * the other one still serving, and the log says the same clear line every half
 * minute. It starts by itself if the certificate becomes acceptable.
 */
export async function waitForTrustedDatabase(): Promise<void> {
  for (;;) {
    const problem = await databaseCertificateProblem();
    if (!problem) {
      return;
    }
    logEvent("db.certificate.refused", { problem });
    console.error(
      "[db] NOT STARTING: the database's certificate is not acceptable: " +
        `${problem}. Fix DATABASE_CA_CERT, or empty it to go back to an ` +
        "unchecked connection, and recreate this container.",
    );
    await new Promise((done) => setTimeout(done, RETRY_MS));
  }
}
