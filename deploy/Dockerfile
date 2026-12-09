# One image for every Cuewright backend service; SERVICE picks what runs (see deploy/start.sh).
FROM node:24-bookworm-slim AS node

FROM python:3.12-slim-bookworm
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 HF_HOME=/opt/hf NODE_ENV=production
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s /usr/local/lib/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack \
 && corepack enable && corepack prepare pnpm@11.5.0 --activate

WORKDIR /app
# Python workers and the speech models, downloaded at build time so a restart never fetches them.
COPY workers/requirements.txt workers/requirements.txt
RUN pip install -r workers/requirements.txt \
 && python -c "from faster_whisper import WhisperModel as W; W('base', device='cpu', compute_type='int8'); W('tiny', device='cpu', compute_type='int8')"

# Node services (the web app is deployed separately).
COPY . .
RUN pnpm install --frozen-lockfile --filter "@cuewright/api..." --filter "@cuewright/orchestrator..." --filter "@cuewright/indexer..." --filter "@cuewright/scripts..."

RUN chmod +x deploy/start.sh
CMD ["deploy/start.sh"]
