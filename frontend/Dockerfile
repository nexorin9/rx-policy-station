FROM node:20-alpine

WORKDIR /app

COPY package.json ./
COPY tsconfig.json ./
COPY vite.config.ts ./
COPY index.html ./
COPY src ./src

RUN npm install --no-audit --no-fund || true

EXPOSE 4012
CMD ["npm", "run", "dev"]
