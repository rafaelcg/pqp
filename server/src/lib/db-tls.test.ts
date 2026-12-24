import { afterEach, describe, expect, it, vi } from "vitest";
import { databaseCertificateProblem, pgSslConfig } from "./db-tls.js";

// The behaviour against a real server with TLS, on both backends, is
// tools/rust-contract/tls.mts.
describe("database TLS", () => {
  afterEach(() => vi.unstubAllEnvs());

  function env(values: Record<string, string>) {
    for (const name of ["DATABASE_SSL", "PGSSLMODE", "DATABASE_CA_CERT"]) {
      vi.stubEnv(name, values[name] ?? "");
    }
  }

  it("is what it always was while no authority is set", async () => {
    env({});
    expect(pgSslConfig()).toEqual({});
    env({ DATABASE_SSL: "true" });
    expect(pgSslConfig()).toEqual({ ssl: { rejectUnauthorized: false } });
    expect(await databaseCertificateProblem("postgres://nobody@127.0.0.1:1/x")).toBeNull();
  });

  it("checks as soon as there is one, from PEM or from base64", () => {
    const ca = "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----";
    for (const value of [ca, Buffer.from(ca).toString("base64")]) {
      env({ DATABASE_CA_CERT: value });
      expect(pgSslConfig()).toEqual({ ssl: { rejectUnauthorized: true, ca } });
    }
  });

  it("refuses an authority it cannot read, without dialling", async () => {
    env({ DATABASE_CA_CERT: "oops" });
    expect(await databaseCertificateProblem("postgres://nobody@127.0.0.1:1/x")).toMatch(
      /not a certificate/,
    );
  });
});
