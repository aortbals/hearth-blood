/*
 * The only C in Hearth: a stateless bridge to AWS-LC for what HomeKit and the Comfort cloud need
 * and Blood's own bindings do not expose (X25519, ChaCha20-Poly1305, SRP's modular
 * exponentiation, TLS 1.2), plus the socket options multicast DNS needs. No globals and no
 * allocation that outlives a call; the one thing handed back is a socket the caller closes.
 * Every function returns 0 or a positive count on success and a negative code on failure.
 */
#define _DEFAULT_SOURCE
#define _DARWIN_C_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>
#ifdef __APPLE__
#include <mach-o/dyld.h>
#include <mach/mach.h>
#endif

#include <openssl/aead.h>
#include <openssl/bn.h>
#include <openssl/curve25519.h>
#include <openssl/digest.h>
#include <openssl/err.h>
#include <openssl/hkdf.h>
#include <openssl/mem.h>
#include <openssl/ssl.h>
#include <openssl/x509v3.h>

enum { OK = 0, E_ARG = -1, E_CRYPTO = -2, E_AUTH = -3,
       E_DNS = -10, E_CONNECT = -11, E_TLS = -12, E_CERT = -13, E_IO = -14,
       E_TIMEOUT = -15, E_TOO_BIG = -16, E_CA = -17 };

int32_t hearth_hkdf_sha512(const uint8_t *ikm, size_t ikm_len, const uint8_t *salt, size_t salt_len,
                           const uint8_t *info, size_t info_len, uint8_t *out, size_t out_len) {
    ERR_clear_error();
    return HKDF(out, out_len, EVP_sha512(), ikm, ikm_len, salt, salt_len, info, info_len) == 1 ? OK : E_CRYPTO;
}

/* Runs this program again in place, as `hearth run --config PATH`. Returns only on failure. */
int32_t hearth_restart(const uint8_t *arg, size_t arg_len) {
    char exe[4096], argument[4096];
    if (arg_len == 0 || arg_len >= sizeof argument || memchr(arg, 0, arg_len)) return E_ARG;
    memcpy(argument, arg, arg_len);
    argument[arg_len] = 0;
#ifdef __APPLE__
    uint32_t size = sizeof exe;
    if (_NSGetExecutablePath(exe, &size) != 0) return E_ARG;
#else
    /* By its own path, so it keeps its name; by the link if an upgrade has replaced the file. */
    ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1);
    if (n > 0) exe[n] = 0;
    if (n <= 0 || access(exe, X_OK) != 0) memcpy(exe, "/proc/self/exe", sizeof "/proc/self/exe");
#endif
    /* Sockets must not outlive this run, and signals it blocked must reach the next. */
    long most = sysconf(_SC_OPEN_MAX);
    if (most < 0 || most > 65536) most = 65536;
    for (int fd = 3; fd < most; fd++) (void)fcntl(fd, F_SETFD, FD_CLOEXEC);
    sigset_t none;
    sigemptyset(&none);
    (void)pthread_sigmask(SIG_SETMASK, &none, NULL);
    char *argv[] = {exe, "run", "--config", argument, NULL};
    execv(exe, argv);
    return E_IO;
}

/* Bytes of memory in use now, or 0 if the system won't say. */
int64_t hearth_memory(void) {
#ifdef __APPLE__
    task_vm_info_data_t info;
    mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
    if (task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&info, &count) != KERN_SUCCESS) return 0;
    return (int64_t)info.phys_footprint;
#else
    long long all = 0, resident = 0;
    FILE *f = fopen("/proc/self/statm", "r");
    if (!f) return 0;
    if (fscanf(f, "%lld %lld", &all, &resident) != 2) resident = 0;
    fclose(f);
    return resident * sysconf(_SC_PAGESIZE);
#endif
}

/* Microseconds of processor time used so far, by every thread. */
int64_t hearth_cpu(void) {
    struct rusage r;
    if (getrusage(RUSAGE_SELF, &r) != 0) return 0;
    return (int64_t)(r.ru_utime.tv_sec + r.ru_stime.tv_sec) * 1000000 + r.ru_utime.tv_usec + r.ru_stime.tv_usec;
}

int32_t hearth_is_mac(void) {
#ifdef __APPLE__
    return 1;
#else
    return 0;
#endif
}

int32_t hearth_echo(int32_t on) {
    struct termios t;
    if (tcgetattr(STDIN_FILENO, &t) != 0) return E_IO;
    if (on) t.c_lflag |= (tcflag_t)ECHO; else t.c_lflag &= ~(tcflag_t)ECHO;
    return tcsetattr(STDIN_FILENO, TCSAFLUSH, &t) == 0 ? OK : E_IO;
}

int32_t hearth_x25519_public(const uint8_t *priv, size_t priv_len, uint8_t *out, size_t out_len) {
    if (priv_len != 32 || out_len != 32) return E_ARG;
    X25519_public_from_private(out, priv);
    return OK;
}

int32_t hearth_x25519(const uint8_t *priv, size_t priv_len, const uint8_t *peer, size_t peer_len,
                      uint8_t *out, size_t out_len) {
    if (priv_len != 32 || peer_len != 32 || out_len != 32) return E_ARG;
    return X25519(out, priv, peer) == 1 ? OK : E_CRYPTO; /* 0 means an all-zero shared secret */
}

int32_t hearth_ed25519_public(const uint8_t *seed, size_t seed_len, uint8_t *out, size_t out_len) {
    if (seed_len != 32 || out_len != 32) return E_ARG;
    uint8_t priv[64];
    ED25519_keypair_from_seed(out, priv, seed);
    OPENSSL_cleanse(priv, sizeof priv);
    return OK;
}

int32_t hearth_ed25519_sign(const uint8_t *seed, size_t seed_len, const uint8_t *msg, size_t msg_len,
                            uint8_t *out, size_t out_len) {
    if (seed_len != 32 || out_len != 64) return E_ARG;
    uint8_t pub[32], priv[64];
    ED25519_keypair_from_seed(pub, priv, seed);
    int ok = ED25519_sign(out, msg, msg_len, priv);
    OPENSSL_cleanse(priv, sizeof priv);
    return ok == 1 ? OK : E_CRYPTO;
}

int32_t hearth_ed25519_verify(const uint8_t *pub, size_t pub_len, const uint8_t *msg, size_t msg_len,
                              const uint8_t *sig, size_t sig_len) {
    if (pub_len != 32 || sig_len != 64) return E_ARG;
    return ED25519_verify(msg, msg_len, sig, pub) == 1 ? OK : E_AUTH;
}

/* out must hold in_len + 16. */
int32_t hearth_chacha_seal(const uint8_t *key, size_t key_len, const uint8_t *nonce, size_t nonce_len,
                           const uint8_t *aad, size_t aad_len, const uint8_t *in, size_t in_len,
                           uint8_t *out, size_t out_len) {
    if (key_len != 32 || nonce_len != 12 || out_len != in_len + 16) return E_ARG;
    ERR_clear_error();
    EVP_AEAD_CTX ctx;
    if (!EVP_AEAD_CTX_init(&ctx, EVP_aead_chacha20_poly1305(), key, key_len, 16, NULL)) return E_CRYPTO;
    size_t n = 0;
    int ok = EVP_AEAD_CTX_seal(&ctx, out, &n, out_len, nonce, nonce_len, in, in_len, aad, aad_len);
    EVP_AEAD_CTX_cleanup(&ctx);
    return ok == 1 && n == out_len ? OK : E_CRYPTO;
}

/* in is ciphertext followed by the 16-byte tag; out must hold in_len - 16. */
int32_t hearth_chacha_open(const uint8_t *key, size_t key_len, const uint8_t *nonce, size_t nonce_len,
                           const uint8_t *aad, size_t aad_len, const uint8_t *in, size_t in_len,
                           uint8_t *out, size_t out_len) {
    if (key_len != 32 || nonce_len != 12 || in_len < 16 || out_len != in_len - 16) return E_ARG;
    ERR_clear_error();
    EVP_AEAD_CTX ctx;
    if (!EVP_AEAD_CTX_init(&ctx, EVP_aead_chacha20_poly1305(), key, key_len, 16, NULL)) return E_CRYPTO;
    size_t n = 0;
    uint8_t none = 0;
    int ok = EVP_AEAD_CTX_open(&ctx, out_len ? out : &none, &n, out_len, nonce, nonce_len, in, in_len, aad, aad_len);
    EVP_AEAD_CTX_cleanup(&ctx);
    ERR_clear_error();
    return ok == 1 && n == out_len ? OK : E_AUTH;
}

/* out = base^exp mod modulus, big-endian and left-padded. Constant time in exp. */
int32_t hearth_modexp(const uint8_t *base, size_t base_len, const uint8_t *exp, size_t exp_len,
                      const uint8_t *mod, size_t mod_len, uint8_t *out, size_t out_len) {
    int32_t rc = E_CRYPTO;
    ERR_clear_error();
    BN_CTX *ctx = BN_CTX_new();
    BIGNUM *b = BN_bin2bn(base, base_len, NULL), *e = BN_bin2bn(exp, exp_len, NULL);
    BIGNUM *m = BN_bin2bn(mod, mod_len, NULL), *r = BN_new();
    if (ctx && b && e && m && r && BN_is_odd(m) && BN_nnmod(b, b, m, ctx) &&
        BN_mod_exp_mont_consttime(r, b, e, m, ctx, NULL) && BN_bn2bin_padded(out, out_len, r)) rc = OK;
    BN_clear_free(b); BN_clear_free(e); BN_free(m); BN_clear_free(r); BN_CTX_free(ctx);
    ERR_clear_error();
    return rc;
}

/* out = (a * b + c) mod modulus, big-endian and left-padded. */
int32_t hearth_modmuladd(const uint8_t *a, size_t a_len, const uint8_t *b, size_t b_len,
                         const uint8_t *c, size_t c_len, const uint8_t *mod, size_t mod_len,
                         uint8_t *out, size_t out_len) {
    int32_t rc = E_CRYPTO;
    ERR_clear_error();
    BN_CTX *ctx = BN_CTX_new();
    BIGNUM *x = BN_bin2bn(a, a_len, NULL), *y = BN_bin2bn(b, b_len, NULL);
    BIGNUM *z = BN_bin2bn(c, c_len, NULL), *m = BN_bin2bn(mod, mod_len, NULL), *r = BN_new();
    if (ctx && x && y && z && m && r && BN_mul(r, x, y, ctx) && BN_add(r, r, z) &&
        BN_nnmod(r, r, m, ctx) && BN_bn2bin_padded(out, out_len, r)) rc = OK;
    BN_clear_free(x); BN_clear_free(y); BN_clear_free(z); BN_free(m); BN_clear_free(r); BN_CTX_free(ctx);
    ERR_clear_error();
    return rc;
}

/* ---- Multicast DNS --------------------------------------------------------------------------- */

/*
 * The IPv4 address of the interface multicast leaves by, in network order. No packet is sent:
 * connecting a UDP socket only makes the kernel choose a route.
 */
int32_t hearth_multicast_address(uint8_t *out, size_t out_len) {
    if (out_len != 4) return E_ARG;
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd < 0) return E_IO;
    struct sockaddr_in a = { .sin_family = AF_INET, .sin_port = htons(5353) };
    a.sin_addr.s_addr = htonl(0xE00000FB);
    socklen_t n = sizeof a;
    int ok = connect(fd, (struct sockaddr *)&a, sizeof a) == 0 && getsockname(fd, (struct sockaddr *)&a, &n) == 0;
    close(fd);
    if (!ok || a.sin_addr.s_addr == 0) return E_CONNECT;
    memcpy(out, &a.sin_addr.s_addr, 4);
    return OK;
}

/*
 * A non-blocking UDP socket on port 5353 that shares the port with other responders, has joined
 * 224.0.0.251 on the interface holding `addr`, and sends through it. The caller owns the result.
 */
int32_t hearth_multicast_socket(const uint8_t *addr, size_t addr_len) {
    if (addr_len != 4) return E_ARG;
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd < 0) return E_IO;
    int on = 1;
    unsigned char ttl = 255, loop = 1;
    struct ip_mreq group;
    group.imr_multiaddr.s_addr = htonl(0xE00000FB);
    memcpy(&group.imr_interface.s_addr, addr, 4);
    struct sockaddr_in any = { .sin_family = AF_INET, .sin_port = htons(5353) };
    any.sin_addr.s_addr = htonl(INADDR_ANY);
    if (setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &on, sizeof on) == 0 &&
        setsockopt(fd, SOL_SOCKET, SO_REUSEPORT, &on, sizeof on) == 0 &&
        bind(fd, (struct sockaddr *)&any, sizeof any) == 0 &&
        setsockopt(fd, IPPROTO_IP, IP_ADD_MEMBERSHIP, &group, sizeof group) == 0 &&
        setsockopt(fd, IPPROTO_IP, IP_MULTICAST_IF, &group.imr_interface, sizeof group.imr_interface) == 0 &&
        setsockopt(fd, IPPROTO_IP, IP_MULTICAST_TTL, &ttl, sizeof ttl) == 0 &&
        setsockopt(fd, IPPROTO_IP, IP_MULTICAST_LOOP, &loop, sizeof loop) == 0 &&
        fcntl(fd, F_SETFD, FD_CLOEXEC) == 0 && fcntl(fd, F_SETFL, O_NONBLOCK) == 0) return fd;
    close(fd);
    return E_IO;
}

/* ---- One HTTPS exchange -------------------------------------------------------------------- */

static int64_t now_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

static int32_t wait_fd(int fd, short events, int64_t deadline) {
    for (;;) {
        int64_t left = deadline - now_ms();
        if (left <= 0) return E_TIMEOUT;
        struct pollfd p = { .fd = fd, .events = events };
        int n = poll(&p, 1, left > 1000 ? 1000 : (int)left);
        if (n > 0) return OK;
        if (n < 0 && errno != EINTR) return E_IO;
    }
}

static int32_t dial(const char *host, const char *port, int64_t deadline, int *out_fd) {
    struct addrinfo hints = { .ai_family = AF_UNSPEC, .ai_socktype = SOCK_STREAM }, *list = NULL;
    if (getaddrinfo(host, port, &hints, &list) != 0) return E_DNS;
    int32_t rc = E_CONNECT;
    for (struct addrinfo *a = list; a && rc != OK; a = a->ai_next) {
        int fd = socket(a->ai_family, a->ai_socktype, a->ai_protocol);
        if (fd < 0) continue;
        fcntl(fd, F_SETFD, FD_CLOEXEC);
        fcntl(fd, F_SETFL, fcntl(fd, F_GETFL, 0) | O_NONBLOCK);
        int64_t attempt = now_ms() + 5000;
        if (attempt > deadline) attempt = deadline;
        int c = connect(fd, a->ai_addr, a->ai_addrlen);
        if (c == 0 || (errno == EINPROGRESS && wait_fd(fd, POLLOUT, attempt) == OK)) {
            int err = 0;
            socklen_t n = sizeof err;
            if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &err, &n) == 0 && err == 0) { *out_fd = fd; rc = OK; continue; }
        }
        close(fd);
    }
    freeaddrinfo(list);
    return rc;
}

/* OK to retry the SSL call, or the error that ended it. */
static int32_t ssl_wait(SSL *ssl, int ret, int fd, int64_t deadline) {
    switch (SSL_get_error(ssl, ret)) {
        case SSL_ERROR_WANT_READ: return wait_fd(fd, POLLIN, deadline);
        case SSL_ERROR_WANT_WRITE: return wait_fd(fd, POLLOUT, deadline);
        default: return SSL_get_verify_result(ssl) != X509_V_OK ? E_CERT : E_TLS;
    }
}

/*
 * Connects to host:port over TLS 1.2 or 1.3, verifies the certificate chain and host name against
 * the PEM file `ca`, sends `req`, and reads until the peer closes. The caller sends
 * `Connection: close`. Returns the response length. `timeout_ms` bounds everything after DNS.
 */
int64_t hearth_https(const uint8_t *host, size_t host_len, uint16_t port, const uint8_t *ca, size_t ca_len,
                     const uint8_t *req, size_t req_len, uint32_t timeout_ms, uint8_t *out, size_t out_len) {
    char h[256], p[8], c[1024];
    if (host_len == 0 || host_len >= sizeof h || ca_len == 0 || ca_len >= sizeof c || req_len == 0) return E_ARG;
    if (memchr(host, 0, host_len) || memchr(ca, 0, ca_len)) return E_ARG;
    memcpy(h, host, host_len); h[host_len] = 0;
    memcpy(c, ca, ca_len); c[ca_len] = 0;
    snprintf(p, sizeof p, "%u", (unsigned)port);
    signal(SIGPIPE, SIG_IGN);
    ERR_clear_error();

    int64_t rc = E_TLS, deadline = now_ms() + timeout_ms;
    int fd = -1, connected = 0;
    SSL *ssl = NULL;
    SSL_CTX *ctx = SSL_CTX_new(TLS_client_method());
    if (!ctx) goto done;
    if (SSL_CTX_load_verify_locations(ctx, c, NULL) != 1) { rc = E_CA; goto done; }
    SSL_CTX_set_verify(ctx, SSL_VERIFY_PEER, NULL);
    if (SSL_CTX_set_min_proto_version(ctx, TLS1_2_VERSION) != 1) goto done;
    if ((rc = dial(h, p, deadline, &fd)) != OK) goto done;

    rc = E_TLS;
    ssl = SSL_new(ctx);
    if (!ssl) goto done;
    SSL_set_hostflags(ssl, X509_CHECK_FLAG_NO_PARTIAL_WILDCARDS);
    if (SSL_set1_host(ssl, h) != 1 || SSL_set_tlsext_host_name(ssl, h) != 1 || SSL_set_fd(ssl, fd) != 1) goto done;
    for (int n; (n = SSL_connect(ssl)) != 1;)
        if ((rc = ssl_wait(ssl, n, fd, deadline)) != OK) goto done;
    if (SSL_get_verify_result(ssl) != X509_V_OK) { rc = E_CERT; goto done; }
    connected = 1;

    for (size_t at = 0; at < req_len;) {
        size_t left = req_len - at;
        int n = SSL_write(ssl, req + at, left > 16384 ? 16384 : (int)left);
        if (n > 0) at += (size_t)n;
        else if ((rc = ssl_wait(ssl, n, fd, deadline)) != OK) goto done;
    }
    for (size_t at = 0;;) {
        uint8_t extra;
        size_t left = out_len - at;
        int n = left ? SSL_read(ssl, out + at, left > 16384 ? 16384 : (int)left) : SSL_read(ssl, &extra, 1);
        if (n > 0) {
            if (!left) { rc = E_TOO_BIG; goto done; }
            at += (size_t)n;
            continue;
        }
        /* Many servers, Mitsubishi's among them, hang up without a close_notify. The body may then be
         * cut short, so the HTTP layer checks its length. */
        int why = SSL_get_error(ssl, n);
        int cut = why == SSL_ERROR_SYSCALL
            || (why == SSL_ERROR_SSL && ERR_GET_REASON(ERR_peek_error()) == SSL_R_UNEXPECTED_EOF_WHILE_READING);
        if (why == SSL_ERROR_ZERO_RETURN || (cut && at > 0)) { rc = (int64_t)at; goto done; }
        if ((rc = ssl_wait(ssl, n, fd, deadline)) != OK) goto done;
    }
done:
    /* Once connected, a failure is a lost connection, not a failed handshake. */
    if (connected && rc == E_TLS) rc = E_IO;
    if (ssl) SSL_free(ssl);
    if (ctx) SSL_CTX_free(ctx);
    if (fd >= 0) close(fd);
    ERR_clear_error();
    return rc;
}
