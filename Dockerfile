FROM alpine:3.22 AS icons
RUN apk add --no-cache rsvg-convert
COPY public/icon.svg /icon.svg
COPY public/maskable.svg /maskable.svg
RUN mkdir /out && for s in 192 512; do rsvg-convert -w $s -h $s /icon.svg -o /out/icon-$s.png; done \
 && rsvg-convert -w 180 -h 180 /icon.svg -o /out/apple-touch-icon.png \
 && rsvg-convert -w 512 -h 512 /maskable.svg -o /out/maskable-512.png

FROM golang:1.25-alpine AS winapp
COPY winapp/main.go /src/main.go
COPY package.json /src/package.json
RUN cd /src && GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-H windowsgui -s -w -X main.version=$(sed -n 's/.*"version":"\([^"]*\)".*/\1/p' package.json)" -o /out/CRATE.exe main.go

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.js users.js social.js auth.js CHANGELOG.md ./
COPY --from=winapp /out/CRATE.exe ./dist/
COPY public ./public
COPY --from=icons /out/ ./public/
RUN mkdir -p /data/db /data/shares /data/backups && chown -R node:node /data
USER node
EXPOSE 8080
CMD ["node", "server.js"]
