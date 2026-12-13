# Full-quality backend (ffmpeg merge + MP3 320k) for Docker hosts such as
# Render or Hugging Face Spaces. Port 7860 default; hosts that inject PORT
# (Render) are honoured by server.js.
FROM node:20-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY index.html server.js ./
COPY lib ./lib
ENV PORT=7860
EXPOSE 7860
CMD ["node", "server.js"]
