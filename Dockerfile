# docket-gits in a Linux container, for Windows, which has no OS sandbox of its own (macOS and Linux run it directly).
# One image per AI agent, all from this file; pick one with --target (compose.yaml: DOCKET_GITS_AGENT):
#   base      Claude Code
#   opencode  base + OpenCode
#   hermes    base + Hermes Agent
# No login is put in an image: Claude Code and GitHub get theirs from environment variables when the container starts.

FROM node:22-bookworm-slim AS base

# Pin with --build-arg CLAUDE_CODE_VERSION=<version>
ARG CLAUDE_CODE_VERSION=latest

# bubblewrap: jail.js and Claude Code's sandbox; socat: Claude Code's sandbox network; ripgrep: the agents' file search;
# gh: the server's GitHub calls; procps and lsof: finding a run's leftover processes (procs.js)
RUN apt-get update -qq \
  && apt-get install -y -qq --no-install-recommends bubblewrap socat git ca-certificates curl ripgrep procps lsof >/dev/null \
  && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
  && apt-get update -qq && apt-get install -y -qq --no-install-recommends gh >/dev/null \
  && rm -rf /var/lib/apt/lists/*

RUN npm install -g --no-audit --no-fund "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" && npm cache clean --force
# The image is rebuilt to update, never changed in place
ENV DISABLE_AUTOUPDATER=1

WORKDIR /app
COPY --chown=node:node . .
# The folders compose mounts, and the ones above them, made here so they belong to the user the server runs as:
# a folder Docker makes for a mount belongs to root, and then the agents can't write next to it (OpenCode's
# ~/.local/state and ~/.cache, beside the mounted ~/.local/share/opencode and ~/.config/opencode)
RUN mkdir -p /var/lib/docket-gits /work /home/node/.claude/projects /home/node/.claude/skills /home/node/.claude/plugins \
    /home/node/.config/opencode /home/node/.local/share/opencode /home/node/.local/state /home/node/.cache \
  && chown -R node:node /var/lib/docket-gits /work /home/node/.claude /home/node/.config /home/node/.local /home/node/.cache
USER node

# Settings, state and logs (DOCKET_DATA) and the clones and worktrees (DOCKET_HOME) live in one volume
ENV DOCKET_DATA=/var/lib/docket-gits/data DOCKET_HOME=/var/lib/docket-gits/home
# The server listens on all of the container's interfaces; compose publishes the port on the host's 127.0.0.1 only
ENV DOCKET_HOST=0.0.0.0
EXPOSE 4649
CMD ["node", "server.js"]


FROM base AS opencode

# The latest when built, or the version you name (OPENCODE_VERSION, for example the one you use on the host). Its own
# updater is off; rebuild to update. docket-gits reads what this version's `opencode run` offers (docs/setup.md)
ARG OPENCODE_VERSION=latest
USER root
RUN npm install -g --no-audit --no-fund "opencode-ai@${OPENCODE_VERSION}" && npm cache clean --force
USER node
ENV OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_MODELS_FETCH=1 OPENCODE_DISABLE_LSP_DOWNLOAD=1


FROM base AS hermes

# A release tag of Hermes Agent (--build-arg HERMES_REF=<tag>, or HERMES_REF in compose's .env), installed from its own lockfile with a Python uv picks from its requires-python
ARG HERMES_REF=v2026.9.24
USER root
COPY --from=ghcr.io/astral-sh/uv:0.13.13 /uv /usr/local/bin/uv
ENV UV_PYTHON_INSTALL_DIR=/opt/python
RUN git clone --quiet --depth 1 -c advice.detachedHead=false --branch "${HERMES_REF}" https://github.com/NousResearch/hermes-agent.git /opt/hermes \
  && cd /opt/hermes && UV_PROJECT_ENVIRONMENT=/opt/hermes-venv uv sync --quiet --frozen --no-dev --python-preference only-managed \
  && rm -rf /root/.cache \
  && mkdir -p /home/node/.hermes/skills /home/node/.hermes/runs/docket-gits && chown -R node:node /home/node/.hermes
USER node
ENV PATH="/opt/hermes-venv/bin:${PATH}"
