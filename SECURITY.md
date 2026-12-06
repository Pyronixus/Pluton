# Security Policy

## Reporting a vulnerability

Please do not open a public issue for a suspected security vulnerability. If GitHub private
vulnerability reporting is enabled for the repository, use that channel. Otherwise contact the
repository maintainer privately; do not include sensitive details in a public issue.

Include:
- affected component and version;
- reproducible steps;
- impact and affected configuration;
- any relevant logs or proof of concept.

Do not include real credentials or private note content in a report.

## Supported configuration

Once releases are published, security fixes are prioritized for the latest supported release. Node.js
22.12 or newer is the current supported runtime. Until
then, report issues against the exact repository revision or package version in use. Keep Node.js,
the container image, and Pluton dependencies updated.

## Deployment guidance

- Use a password of at least 8 characters and keep `PLUTON_PASSWORD` out of source control.
- Keep `.env`, `data/`, `settings.json`, API-key secrets, setup tokens, and backup exports private.
- Put TLS and a reverse proxy in front of public deployments.
- Set `ALLOWED_ROOTS` when the vault picker is exposed.
- Back up the vault and `/data` volume separately.
- Remote AI providers receive only the limited excerpts and fields needed for an explicitly enabled feature; user consent is required for non-loopback URLs.
- Browser IndexedDB content and downloaded backups are not encrypted by Pluton. Protect devices and backup storage accordingly.

## Dependency audit status

The production dependency audit currently reports **0 vulnerabilities**.

The complete development dependency audit reports 4 moderate advisories in the PWA build
dependency chain:

- `glob` <=14.0.5: cancellation/ignore-pattern traversal behavior.
- `minimatch` 7.0.0–11.0.7: glob matching may produce excessive work or bypass escape rules.
- `vite-plugin-pwa` >=1.2.0 and `workbox-build` >=7.4.0 report as affected because they depend on
  the vulnerable glob/minimatch versions.

These advisories are build-tool chain findings. They affect generated PWA assets and npm build
processing, not a runtime API endpoint or authentication code in the server. They do not receive
the same severity/priority as the previously removed production vulnerabilities.

The proposed fix for these four findings is `vite-plugin-pwa@1.1.0`. Its peer range stops at Vite 7,
while the project uses Vite 8.4.1; npm therefore refuses to install it without an unsafe peer
override. Applying that downgrade would cross major Vite/PWA APIs and has not been done.

Temporary overrides for `glob` and `minimatch` were also tested and rejected because they invalidate
the versions and ranges declared by Workbox, creating an inconsistent lockfile. Remediation should
wait for a compatible `vite-plugin-pwa`/`workbox-build` release or be handled as a separate Vite/PWA
migration with build and PWA smoke tests.

This is the current factually verified state; it is not a claim that no future vulnerability exists.

The maintainers will confirm receipt, assess severity, and coordinate a fix and disclosure timeline.
