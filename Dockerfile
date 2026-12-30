# Builds the Linux binary and copies it out:
#   docker build --platform linux/amd64 --output dist .
FROM ubuntu:24.04 AS build
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates clang curl lld xz-utils
RUN curl -fsSL https://blood-lang.org/install.sh | BLOOD_VERSION=0.0.28 sh
ENV PATH="/root/.blood/bin:$PATH"
WORKDIR /hearth
COPY package.blood package.lock ./
COPY native native
COPY src src
RUN blood test && blood build -o /out/hearth

FROM scratch
COPY --from=build /out/hearth /hearth
