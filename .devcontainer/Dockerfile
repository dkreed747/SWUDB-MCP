FROM mcr.microsoft.com/devcontainers/typescript-node:22

# Claude Code CLI (wrangler comes from the project's own devDependencies)
RUN npm install -g @anthropic-ai/claude-code && npm cache clean --force

# Pre-create the dirs that named volumes mount onto, so they are owned by `node`
RUN mkdir -p /home/node/.claude /home/node/.config/.wrangler /home/node/.config/gh \
    && chown -R node:node /home/node/.claude /home/node/.config

# Keep all Claude Code state (including login) inside the mounted volume
ENV CLAUDE_CONFIG_DIR=/home/node/.claude

USER node
