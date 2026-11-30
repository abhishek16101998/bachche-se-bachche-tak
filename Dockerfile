FROM node:20-alpine
WORKDIR /app
# No npm dependencies: the app uses only Node's standard library.
COPY package.json server.js ./
COPY lib ./lib
COPY public ./public
ENV PORT=3000 DATA_DIR=/app/data NODE_ENV=production
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://localhost:3000/api/health || exit 1
CMD ["node", "server.js"]
