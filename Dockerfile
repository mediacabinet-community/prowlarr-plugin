FROM node:24-alpine
# The release's number. See .github/workflows/release.yml.
ARG VERSION=dev
LABEL org.opencontainers.image.title="Prowlarr plugin for Media Cabinet" \
  org.opencontainers.image.version=$VERSION
WORKDIR /app
# Nothing to install or build: Node runs the TypeScript as it is.
COPY package.json ./
COPY src ./src
RUN mkdir /data && chown node:node /data
ENV PLUGIN_DATA_DIR=/data PLUGIN_VERSION=$VERSION
VOLUME /data
USER node
# Node itself gets the signals, so that it stops at once.
CMD ["node", "src/main.ts"]
