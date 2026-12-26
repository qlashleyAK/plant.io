FROM node:20.18-slim AS build

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

ARG BUILD_ID
RUN BUILD_STAMP="${BUILD_ID:-$(date +%s)}" && sed -i "s/__BUILD_TS__/${BUILD_STAMP}/g" dist/sw.js

FROM nginx:1.27-alpine

RUN mkdir -p /etc/nginx/snippets
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY nginx-security-headers.conf /etc/nginx/snippets/security-headers.conf

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1/login.html >/dev/null 2>&1 || exit 1

CMD ["nginx", "-g", "daemon off;"]
