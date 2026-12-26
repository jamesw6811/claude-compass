# The interactive demo, for a public server.
FROM node:24-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates tini && rm -rf /var/lib/apt/lists/*
# One fixed version, so that a build doesn't change how the agents behave. It has to know the models' prices: 2.1.259 doesn't here,
# counts several times too much and stops sessions early
RUN npm install -g --no-fund --no-audit @anthropic-ai/claude-code@2.1.352 && claude --version

WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --no-fund --no-audit && npm cache clean --force
COPY src ./src
COPY recording ./recording
# The build stops here if the recording wasn't packed, or holds an email address, a key or a folder of the computer it was made on
RUN node --import tsx src/demo/packed.ts recording
# Sessions, access codes and what they have spent are kept on the volume at /data
RUN ln -s /data/runs /app/runs

ENV NODE_ENV=production TZ=America/New_York PORT=8080
EXPOSE 8080
# It starts as root so that each visitor's session can run as a user of its own (src/demo/sessions.ts)
ENTRYPOINT ["tini", "--"]
CMD ["sh", "-c", "mkdir -p /data/runs && chmod 711 /data /data/runs && ln -sfn /app/recording /data/runs/week && exec node --max-old-space-size=1536 --import tsx src/demo/serve.ts --public"]
