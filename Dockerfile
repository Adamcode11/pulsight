FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --production
COPY . .
RUN mkdir -p /app/data
ENV PULSIGHT_PORT=9090
ENV PULSIGHT_DB=/app/data/pulsight.db
EXPOSE 9090 9091
CMD ["node", "src/server.js"]
