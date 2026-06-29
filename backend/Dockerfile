FROM node:20-alpine

WORKDIR /app

# 单独装 deps 以利用 layer cache
COPY package.json ./
COPY tsconfig.json ./

# workspace deps
COPY ../package.json ../package.json
COPY ../tsconfig.base.json ../tsconfig.base.json
COPY ../shared ./shared
COPY . .

RUN npm install --no-audit --no-fund || true

ENV NODE_ENV=production
EXPOSE 4010

CMD ["npm", "run", "start"]
