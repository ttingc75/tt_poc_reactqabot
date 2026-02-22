# build stage
FROM node:20-alpine AS build
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci || npm i

COPY . .
RUN npm run build

# runtime stage
FROM nginx:alpine

# 覆蓋 nginx 設定（含 /api 反向代理到 backend）
COPY nginx.conf /etc/nginx/conf.d/default.conf

# 放入前端 build 結果（Vite 預設輸出 dist）
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]