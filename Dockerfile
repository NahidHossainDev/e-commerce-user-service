# Backend image: docker build -t ecommerce-api .
# Configuration comes from env vars at runtime (see .env.example); no .env is copied in.
FROM node:20-bookworm-slim AS build
WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile
COPY . .
RUN yarn build

FROM node:20-bookworm-slim AS prod-deps
WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile --production && yarn cache clean

FROM node:20-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=5500
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 5500
CMD ["node", "dist/main.js"]
