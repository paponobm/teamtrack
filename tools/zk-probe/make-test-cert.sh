#!/usr/bin/env bash
# Creates a temporary self-signed certificate for the local TLS test. Usage: make-test-cert.sh [PC_IP]
# Files go to certs/ (git-ignored). For the office LAN test only — never use them on a server.
set -euo pipefail
ip="${1:-192.168.0.191}"
dir="$(cd "$(dirname "$0")" && pwd)/certs"
umask 077
mkdir -p "$dir"
openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 14 \
  -keyout "$dir/test-key.pem" -out "$dir/test-cert.pem" \
  -subj "/CN=$ip/O=zk-probe LOCAL TEST ONLY" \
  -addext "subjectAltName=IP:$ip" \
  -addext "keyUsage=digitalSignature,keyEncipherment" \
  -addext "extendedKeyUsage=serverAuth" 2>/dev/null
openssl x509 -in "$dir/test-cert.pem" -noout -subject -dates -ext subjectAltName
