//! TLS to Postgres: `server/src/lib/db-tls.ts`, which says why there are two
//! kinds. `tools/rust-contract/tls.mts` checks that both files behave alike.

use std::error::Error;
use std::io;
use std::sync::Arc;

use rustls::client::WantsClientCert;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, ConfigBuilder, RootCertStore, WantsVerifier};
use tokio_postgres_rustls::MakeRustlsConnect;

/// Signed by this authority and carrying the host name we dialled, or nothing.
///
/// A text that is no certificate gives an empty store, which trusts nobody: the
/// connection is refused, and [`refusal`] says so, rather than the boot failing
/// here in a loop.
pub fn checked(ca: &str) -> Result<MakeRustlsConnect, String> {
    let mut roots = RootCertStore::empty();
    roots.add_parsable_certificates(CertificateDer::pem_slice_iter(ca.as_bytes()).flatten());
    Ok(connector(
        builder(provider())?.with_root_certificates(roots),
    ))
}

/// Encrypted, not authenticated.
pub fn unchecked() -> Result<MakeRustlsConnect, String> {
    let provider = provider();
    let believer = Arc::new(AcceptAnyCertificate(provider.clone()));
    Ok(connector(
        builder(provider)?
            .dangerous()
            .with_custom_certificate_verifier(believer),
    ))
}

/// What was wrong with the certificate, if that is why a connection failed.
pub fn refusal(error: &tokio_postgres::Error) -> Option<String> {
    let mut cause: Option<&(dyn Error + 'static)> = Some(error);
    while let Some(error) = cause {
        let tls = error
            .downcast_ref::<io::Error>()
            .and_then(io::Error::get_ref)
            .and_then(|inner| inner.downcast_ref::<rustls::Error>());
        if let Some(tls) = tls {
            return matches!(tls, rustls::Error::InvalidCertificate(_)).then(|| tls.to_string());
        }
        // The driver's words for a server that has TLS switched off.
        if error.to_string() == "server does not support TLS" {
            return Some(error.to_string());
        }
        cause = error.source();
    }
    None
}

fn provider() -> Arc<CryptoProvider> {
    // Deprecated for having no post-quantum key exchange. The alternative is a
    // C and assembly build of AWS-LC; `ring` is what the HTTP client and the
    // token check already link, and this link never leaves the provider's
    // network.
    #[allow(deprecated)]
    Arc::new(rustls::crypto::ring::default_provider())
}

fn builder(
    provider: Arc<CryptoProvider>,
) -> Result<ConfigBuilder<ClientConfig, WantsVerifier>, String> {
    ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|error| format!("TLS: {error}"))
}

fn connector(config: ConfigBuilder<ClientConfig, WantsClientCert>) -> MakeRustlsConnect {
    MakeRustlsConnect::new(config.with_no_client_auth())
}

#[derive(Debug)]
struct AcceptAnyCertificate(Arc<rustls::crypto::CryptoProvider>);

impl ServerCertVerifier for AcceptAnyCertificate {
    fn verify_server_cert(
        &self,
        _: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        signature: &rustls::DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        let algorithms = &self.0.signature_verification_algorithms;
        rustls::crypto::verify_tls12_signature(message, cert, signature, algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        signature: &rustls::DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        let algorithms = &self.0.signature_verification_algorithms;
        rustls::crypto::verify_tls13_signature(message, cert, signature, algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}
