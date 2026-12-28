FROM node:24-alpine
WORKDIR /app
COPY server.mjs ./
COPY dist ./dist
# the data volume takes this ownership on first use, so the server can run unprivileged
RUN mkdir /data && chown node:node /data
USER node
ENV DATA_DIR=/data
EXPOSE 3000
CMD ["node", "server.mjs"]
