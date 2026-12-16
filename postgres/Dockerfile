# PostgreSQL for docker-compose, with TLS on the internal Docker network
# (the backend connects with sslmode=require). LYNX-013: the stock alpine image
# has no `openssl`, so the certificate could never be created and the old inline
# command crash-looped before PostgreSQL started.
FROM postgres:16-alpine

RUN apk add --no-cache openssl

COPY ssl-entrypoint.sh /usr/local/bin/lynx-ssl-entrypoint.sh
RUN chmod 755 /usr/local/bin/lynx-ssl-entrypoint.sh

ENTRYPOINT ["lynx-ssl-entrypoint.sh"]
CMD ["postgres"]
