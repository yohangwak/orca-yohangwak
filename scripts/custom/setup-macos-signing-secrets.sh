#!/usr/bin/env bash
set -euo pipefail

# Export the local Apple code-signing identity from login.keychain-db into an
# ephemeral PKCS#12 file, verify it, and upload it to GitHub Actions secrets
# for yohangwak/orca-yohangwak so CI releases match local Mac-Home signatures.
# Never prints the export password or private key material.

REPO="${ORCA_CUSTOM_REPO:-yohangwak/orca-yohangwak}"
KEYCHAIN="${HOME}/Library/Keychains/login.keychain-db"

IDENTITY="${ORCA_CUSTOM_SIGN_IDENTITY:-}"
if [[ -z "$IDENTITY" ]]; then
  IDENTITY="$(security find-identity -v -p codesigning "$KEYCHAIN" 2>/dev/null \
    | awk -F'"' '/Developer ID Application:/ {print $2; exit}')"
fi
if [[ -z "$IDENTITY" ]]; then
  IDENTITY="$(security find-identity -v -p codesigning "$KEYCHAIN" 2>/dev/null \
    | awk -F'"' '/Apple Development:/ {print $2; exit}')"
fi
if [[ -z "$IDENTITY" ]]; then
  echo "ERROR: No valid Developer ID Application or Apple Development identity found in ${KEYCHAIN}." >&2
  exit 1
fi

echo "==> Found signing identity: ${IDENTITY}"
security find-certificate -c "$IDENTITY" -p "$KEYCHAIN" | openssl x509 -noout -subject -dates

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/orca-cert-export.XXXXXX")"
chmod 700 "$TMP_DIR"
P12_FILE="${TMP_DIR}/signing.p12"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

P12_PW="$(openssl rand -hex 24)"
export P12_PW

echo "==> Exporting PKCS#12 from ${KEYCHAIN} (macOS Keychain approval prompt may appear)..."
security export -k "$KEYCHAIN" -t identities -f pkcs12 -P "$P12_PW" -o "$P12_FILE"

if [[ ! -s "$P12_FILE" ]]; then
  echo "ERROR: Exported PKCS#12 file is empty." >&2
  exit 1
fi

echo "==> Verifying exported PKCS#12 bundle..."
CERT_SUBJECTS="$(openssl pkcs12 -in "$P12_FILE" -passin env:P12_PW -nokeys -clcerts 2>/dev/null \
  | grep -E 'subject=|friendlyName:' || true)"
if [[ "$CERT_SUBJECTS" != *"$IDENTITY"* ]]; then
  # OpenSSL 3 fallback for legacy PKCS#12 encryption emitted by macOS security export.
  CERT_SUBJECTS="$(openssl pkcs12 -legacy -in "$P12_FILE" -passin env:P12_PW -nokeys -clcerts 2>/dev/null \
    | grep -E 'subject=|friendlyName:' || true)"
fi
if [[ "$CERT_SUBJECTS" != *"$IDENTITY"* ]]; then
  echo "ERROR: Expected identity '${IDENTITY}' not found in exported PKCS#12." >&2
  exit 1
fi

echo "==> Uploading MACOS_CERT_P12_BASE64 and MACOS_CERT_PASSWORD to ${REPO}..."
base64 < "$P12_FILE" | tr -d '\n' | gh secret set MACOS_CERT_P12_BASE64 -R "$REPO"
printf '%s' "$P12_PW" | gh secret set MACOS_CERT_PASSWORD -R "$REPO"

echo "==> Verifying secrets registered on ${REPO}:"
gh secret list -R "$REPO"
echo "DONE: GitHub Actions custom-release.yml will now sign macOS builds with '${IDENTITY}'."
