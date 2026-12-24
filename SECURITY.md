# Security Policy

Parkio runs at <https://app.parkio.dev>. This policy explains how to report security
issues and what is supported.

## Supported Versions

| Version | Supported |
|---------|-----------|
| What runs at <https://app.parkio.dev>, and the branch `api` | Yes |
| `v1.0.0-rc1` of July 2026 and older | No |

What ran in production, and since when: [docs/releases](https://github.com/ADBERILGEN35/parkio/blob/api/docs/releases/README.md).

## Reporting a Vulnerability

**Do not** open public GitHub issues for security vulnerabilities.

Report it on GitHub under **Security** → **Report a vulnerability**
([direct link](https://github.com/ADBERILGEN35/parkio/security/advisories/new)). Only
the maintainer sees such a report.

Include:

- A clear description of the issue and potential impact.
- Steps to reproduce, including proof of concept when safe to share privately.
- Affected component: gateway, auth, service, web, mobile, Docker, CI, or docs.
- Whether the issue affects local development, production, or both.
- Any logs, screenshots, or traces with secrets and personal data redacted.

The maintainer aims to acknowledge security reports within 5 business days.
Remediation timelines depend on severity, exploitability, and whether
production is affected. Parkio does not currently operate a paid bug bounty.

## Security Architecture Summary

Parkio uses defense in depth across the application and operator surface:

- **Edge:** Spring Cloud Gateway, RS256 JWT validation, JWKS, route rules,
  rate limiting, CORS allow-list, and internal gateway secret.
- **Auth:** Opaque refresh tokens hashed at rest, rotation, family revocation,
  and session epoch invalidation.
- **Services:** Defense-in-depth authorization checks inside controllers and
  application services.
- **Media:** Uploads go through the gateway as multipart requests; ClamAV scanning, file type/size limits, and
  signed access URLs.
- **Frontend:** HttpOnly refresh cookies for web, SecureStore for mobile,
  security headers, and no access tokens in localStorage.
- **Supply chain:** gitleaks, Trivy, CycloneDX SBOMs, Dependabot, and CI gates.

Useful references:

- [Security Guidelines](https://github.com/ADBERILGEN35/parkio/blob/api/docs/ai-context/07-security-guidelines.md)
- [Security Boundaries](https://github.com/ADBERILGEN35/parkio/blob/api/docs/operations/security-boundaries.md)
- [Supply Chain Security](https://github.com/ADBERILGEN35/parkio/blob/api/docs/operations/supply-chain-security.md)

## Secret Handling

- Never commit real secrets, tokens, private keys, production env files, or raw
  user data.
- `scripts/preflight-hosted-beta.sh` blocks known placeholder values in hosted
  beta env files.
- Fixture files under `scripts/preflight-fixtures/` use fabricated values only.
- JWT keys, gateway secrets, database passwords, Redis credentials, and object
  storage credentials must be unique per environment and rotated when exposed.

## Out of Scope for This Policy

Use normal issues or support channels for:

- Documentation typos.
- Feature requests.
- Local setup help without a security impact.
- Reports that require access to systems not operated by the maintainer.
