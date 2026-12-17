# API server. Dev dependencies stay installed so the same image can run
# migrations and the TypeScript seed scripts (see docker-compose.yml).
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci
COPY . .
RUN npm run build
ENV NODE_ENV=production PORT=4000
EXPOSE 4000
USER node
CMD ["node", "dist/index.js"]
