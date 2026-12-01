FROM node:24.16.0-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY astro/package.json astro/package-lock.json ./astro/
COPY cms/package.json cms/package-lock.json ./cms/
RUN npm ci --omit=dev && npm --prefix astro ci && npm --prefix cms ci
# Copy explicit source trees; private planning/runtime/secrets are never inputs.
COPY scripts ./scripts
COPY data ./data
COPY astro/src ./astro/src
COPY astro/public ./astro/public
COPY astro/astro.config.mjs ./astro/astro.config.mjs
COPY cms/src ./cms/src
COPY cms/bin ./cms/bin
COPY cms/astro.config.mjs ./cms/astro.config.mjs
RUN CMS_ORIGIN=https://cms.invalid npm --prefix cms run build
ENV NODE_ENV=production CMS_REPOSITORY_ROOT=/app HOST=0.0.0.0 PORT=4317
ARG SOURCE_REVISION=unknown
LABEL org.opencontainers.image.revision=$SOURCE_REVISION
USER node
EXPOSE 4317
CMD ["node", "cms/dist/server/entry.mjs"]
