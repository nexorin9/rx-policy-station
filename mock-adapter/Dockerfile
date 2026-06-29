FROM node:20-alpine

WORKDIR /app

COPY package.json ./
COPY tsconfig.json ./
COPY src ./src

RUN npm install --no-audit --no-fund || true

EXPOSE 4011
CMD ["npm", "run", "start"]
