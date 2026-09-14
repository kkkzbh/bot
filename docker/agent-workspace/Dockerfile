FROM docker.io/library/node:22-bookworm

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        bash \
        coreutils \
        curl \
        findutils \
        file \
        git \
        python3 \
        python3-pil \
        python3-reportlab \
        python3-docx \
        python3-openpyxl \
        poppler-utils \
        poppler-data \
        fonts-noto-cjk \
        fonts-wqy-zenhei \
        ripgrep \
        tar \
        unzip \
    && npm install --global pnpm@9.15.4 \
    && rm -rf /var/lib/apt/lists/*

COPY bridge.mjs text.mjs /usr/local/lib/qqbot-workspace/

RUN mkdir -p /workspace \
    && chmod 0755 /usr/local/lib/qqbot-workspace/bridge.mjs

WORKDIR /workspace

LABEL io.qqbot.workspace-runtime="v1"

CMD ["sleep", "infinity"]
