FROM node:24-alpine
WORKDIR /app
# Nothing to install or build: Node runs the TypeScript as it is.
COPY package.json ./
COPY src ./src
RUN mkdir /data && chown node:node /data
ENV PLUGIN_DATA_DIR=/data
VOLUME /data
USER node
# Node itself gets the signals, so that it stops at once.
CMD ["node", "src/main.ts"]
