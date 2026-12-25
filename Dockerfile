FROM node:24-alpine

WORKDIR /app

# Fonts for server-side SVG->PNG (alpine ships none; text would render as boxes)
RUN apk add --no-cache fontconfig ttf-dejavu font-liberation

# Install dependencies first for Docker layer caching
COPY package*.json ./
RUN npm ci --only=production

# Copy application source code
COPY . .

# Set non-root user for security
USER node

EXPOSE 3000

ENV NODE_ENV=production
ENV PORT=3000

CMD ["node", "src/index.js"]
