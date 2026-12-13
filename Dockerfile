FROM node:20-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY index.html server.js ./
COPY lib ./lib
ENV PORT=10000
EXPOSE 10000
CMD ["node", "server.js"]









