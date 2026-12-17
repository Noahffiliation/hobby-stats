FROM node:24-alpine AS base
RUN mkdir -p /rootfs/usr/local/bin /rootfs/tmp && \
    apk add --no-cache --initdb --no-scripts \
      --root=/rootfs \
      --keys-dir=/etc/apk/keys \
      --repositories-file=/etc/apk/repositories \
      alpine-baselayout-data \
      alpine-release \
      ca-certificates-bundle \
      curl \
      libatomic \
      libgcc \
      libstdc++ \
      musl && \
    cp -a /usr/local/bin/node /rootfs/usr/local/bin/node && \
    printf 'root:x:0:0:root:/root:/sbin/nologin\nappuser:x:1001:1001:appuser:/app:/sbin/nologin\n' > /rootfs/etc/passwd && \
    printf 'root:x:0:\nnodejs:x:1001:appuser\n' > /rootfs/etc/group && \
    chmod 1777 /rootfs/tmp && \
    rm -rf /rootfs/etc/shadow /rootfs/etc/apk

FROM scratch AS runner
COPY --from=base /rootfs/etc /etc
COPY --from=base /rootfs/lib /lib
COPY --from=base /rootfs/usr /usr
COPY --from=base /rootfs/tmp /tmp

WORKDIR /app

ENV PATH="/usr/local/bin:/usr/bin"
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

COPY package.json ./package.json
COPY public ./public
COPY api ./api
COPY src ./src

USER appuser

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["/usr/bin/curl", "-fsS", "-o", "/dev/null", "http://127.0.0.1:3000/"]

CMD ["node", "src/server/index.js"]
