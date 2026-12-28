import { rootCertificates } from "node:tls";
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

  it("refuses a URL that would switch the check off, however it is written", async () => {
    env({ DATABASE_CA_CERT: rootCertificates[0]! });
    for (const query of ["sslmode=disable", "a=b&ssl=0", "%73slmode=disable", "sslcert=/x"]) {
      expect(await databaseCertificateProblem(`postgres://u:p@127.0.0.1:1/db?${query}`)).toMatch(
        /ssl parameters/,
      );
    }
    // Nobody listens there, which is not the certificate's fault.
    expect(await databaseCertificateProblem("postgres://u:p@127.0.0.1:1/db?a=sslmode")).toBeNull();
  });
});
