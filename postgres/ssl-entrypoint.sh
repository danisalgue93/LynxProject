#!/bin/sh
# Starts PostgreSQL with TLS on (LYNX-013).
# On first start it creates a self-signed certificate for the internal Docker
# network: traffic is encrypted, and clients (sslmode=require) do not check the
# CA. For a stricter setup, mount your own server.crt / server.key in $CERTS.
set -eu

CERTS=/var/lib/postgresql/certs

if [ ! -s "$CERTS/server.crt" ] || [ ! -s "$CERTS/server.key" ]; then
  mkdir -p "$CERTS"
  openssl req -new -x509 -days 3650 -nodes -subj "/CN=postgres-internal" \
    -keyout "$CERTS/server.key" -out "$CERTS/server.crt" 2>/dev/null
fi

# PostgreSQL refuses a key it does not own or that others can read.
chown -R postgres:postgres "$CERTS"
chmod 600 "$CERTS/server.key"

# The settings go on the command line: the old setup appended them to
# /var/lib/postgresql/postgresql.conf, a file PostgreSQL never reads (its
# config lives in the data folder).
exec docker-entrypoint.sh "$@" \
  -c ssl=on \
  -c ssl_cert_file="$CERTS/server.crt" \
  -c ssl_key_file="$CERTS/server.key"
