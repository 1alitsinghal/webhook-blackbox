FROM node:24.24.0-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY *.ts tsconfig.json ./
COPY migrations migrations
USER node
CMD ["node","run.ts","demo"]
