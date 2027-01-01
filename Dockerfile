# 星光学习站 · 生产镜像（适用于 Koyeb / Fly.io / Railway 等容器平台）
FROM node:22-bookworm-slim

WORKDIR /app

# better-sqlite3 需要编译工具链（部分平台需要）
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY . .

# 数据目录（可挂载持久卷）
RUN mkdir -p /var/data /app/uploads
ENV NODE_ENV=production
ENV PORT=8000
ENV DATA_DIR=/var/data
ENV UPLOAD_DIR=/app/uploads

EXPOSE 8000

# 首次启动时自动植入知识库/习题库种子（已存在则跳过）
CMD ["node", "-e", "require('./seed-knowledge.js');require('./seed-exercises.js');require('./server/index.js')"]
