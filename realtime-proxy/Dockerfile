FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --production
COPY server.js claude-proxy.js cost-meter.js proxy-guards.js ./
EXPOSE 8766
CMD ["node", "server.js"]
