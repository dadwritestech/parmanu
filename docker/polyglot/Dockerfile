# Toolchains for scoring Aider polyglot exercises.
# Build: docker build -t parmanu-polyglot:1 docker/polyglot
FROM buildpack-deps:jammy

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      cmake python3 python3-pip openjdk-21-jdk-headless unzip libboost-date-time-dev libtbb-dev \
    && rm -rf /var/lib/apt/lists/*
RUN pip3 install --no-cache-dir pytest==8.3.4

# Go
RUN curl -fsSL https://go.dev/dl/go1.22.10.linux-amd64.tar.gz | tar -C /usr/local -xz
ENV PATH=/usr/local/go/bin:$PATH GOTOOLCHAIN=local

# Rust
ENV RUSTUP_HOME=/usr/local/rustup CARGO_HOME=/usr/local/cargo PATH=/usr/local/cargo/bin:$PATH
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable

# Node 20 and the jest toolchain every JavaScript exercise's package.json asks for
RUN curl -fsSL https://deb.nodesource.com/setup_20.x | bash - \
    && apt-get install -y --no-install-recommends nodejs && rm -rf /var/lib/apt/lists/*
COPY npm-install/package.json /npm-install/package.json
RUN cd /npm-install && npm install --no-audit --no-fund

# Gradle 8.7
RUN curl -fsSL -o /tmp/gradle.zip https://services.gradle.org/distributions/gradle-8.7-bin.zip \
    && unzip -q /tmp/gradle.zip -d /opt && mv /opt/gradle-8.7 /opt/gradle && rm /tmp/gradle.zip
ENV PATH=/opt/gradle/bin:$PATH

# Fill the dependency caches so tests can run with --network none
COPY warm /warm
RUN cd /warm/java && gradle test --no-daemon --console=plain && rm -rf build .gradle
RUN cd /warm/rust && cargo fetch && cargo test && rm -rf target
RUN cd /warm/go && go test ./...
ENV CARGO_NET_OFFLINE=true

COPY anu-test.sh /usr/local/bin/anu-test
RUN sed -i 's/\r$//' /usr/local/bin/anu-test && chmod +x /usr/local/bin/anu-test
