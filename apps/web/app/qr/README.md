# QR encoder (local, third-party)

The `QRCode/` directory is a verbatim copy of the QR encoder shipped in
`node_modules/qrcode-terminal/vendor/QRCode/`:

- Upstream project: https://github.com/gtanner/qrcode-terminal
- Encoder author: **Kazuhiko Arase** — http://www.d-project.com/
- License: **MIT** (per-file header in each source file):
  http://www.opensource.org/licenses/mit-license.php

The original MIT header is preserved in every copied file. The files are
unchanged except for one added file-level `/* eslint-disable */` line, needed
because the repo's flat ESLint config does not grant CommonJS globals to files
under `app/`. The word "QR Code" is a registered trademark of DENSO WAVE
INCORPORATED.

## Why this is vendored here

TOTP enrolment needs a QR code for the `otpauth://` provisioning URI. That URI
contains the account's one-time secret, so it must never be handed to a remote
QR-image service. `QrSvg.tsx` calls this encoder locally in the browser and
draws the resulting module matrix as an inline `<svg>`; no network request and
no new npm dependency is involved.

The encoder files are plain CommonJS JavaScript. They are imported by
`QrSvg.tsx` and bundled into the client; they contain no DOM or Node-specific
calls. Do not edit them — if the encoder must change, copy a fresh version from
the upstream vendor directory and keep the attribution header intact.
