FROM node:20-alpine

WORKDIR /app

# 安裝相依（先複製 package 讓 build cache 更好用）
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm i --omit=dev

# 複製程式碼
COPY src ./src

ENV NODE_ENV=production
ENV PORT=8080

EXPOSE 8080

CMD ["node", "src/server.js"]