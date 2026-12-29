FROM alpine:3.22 AS icons
RUN apk add --no-cache rsvg-convert
COPY public/icon.svg /icon.svg
RUN mkdir /out && for s in 192 512; do rsvg-convert -w $s -h $s /icon.svg -o /out/icon-$s.png; done \
 && rsvg-convert -w 180 -h 180 /icon.svg -o /out/apple-touch-icon.png

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.js users.js ./
COPY public ./public
COPY --from=icons /out/ ./public/
RUN mkdir -p /data/db /data/shares && chown -R node:node /data
USER node
EXPOSE 8080
CMD ["node", "server.js"]
