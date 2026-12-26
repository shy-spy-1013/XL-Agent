FROM node:24-slim AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.25.0 --activate
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.json ./
COPY apps/ apps/
COPY packages/ packages/
COPY xiaoling-web/ xiaoling-web/
COPY docker/ docker/
RUN pnpm install --frozen-lockfile && pnpm xiaoling:build

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
COPY --from=build /app/ ./
ARG INSTALL_CHROMIUM=0
RUN if [ "$INSTALL_CHROMIUM" = 1 ]; then \
      node packages/core-services/assistant-browser/node_modules/playwright-core/cli.js install --with-deps chromium; \
    fi
RUN groupmod -n xiaoling node && usermod -l xiaoling -d /home/xiaoling -m node \
    && install -d -m 0700 -o xiaoling -g xiaoling /data/xiaoling /data/friends
USER xiaoling
ENV HOME=/home/xiaoling
VOLUME ["/data/xiaoling"]
EXPOSE 18792
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:18792/login',{redirect:'manual'}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["sh", "docker/start.sh"]
CMD ["node", "apps/xiaoling/src/main.ts", "--home", "/data/xiaoling"]
