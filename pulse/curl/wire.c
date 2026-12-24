// Each log entry is 24 bytes and then its data:
//     u32 kind, u32 number, u64 tag, u64 length
// kind 1: a response began; number is its status, the data its header lines.
// kind 2: body bytes.
// kind 3: the response is over.
// kind 4: the request failed before its response began; number is a CURLcode.
// kind 5: the response broke off; number is a CURLcode.
// kind 6: the request ran out of time; number is an `enum phase`.
// The data of kinds 4 to 6 is the method, a space, the URL, a line feed and then why.
#define _GNU_SOURCE
#define CURL_DISABLE_DEPRECATION
#include <arpa/inet.h>
#include <curl/curl.h>
#include <errno.h>
#include <limits.h>
#include <netinet/in.h>
#include <poll.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <time.h>

#if LIBCURL_VERSION_NUM < 0x074800
#error "pulse.curl needs the headers of libcurl 7.72 or newer"
#endif

enum phase { CONNECT, HEADERS, IDLE, TOTAL };

struct bytes { char *at; size_t len, cap; };

// `fds` is indexed by socket, with an fd of -1 where curl watches nothing: curl_multi_poll in the
// libcurl of macOS 27 fails on sockets numbered 1,024 and up.
struct wire {
    CURLM *multi;
    struct bytes log;
    struct request *all;
    struct pollfd *fds;
    size_t fds_len;
    int64_t due;
    char *ca_file;
    int allow_http;
};

struct request {
    struct wire *wire;
    uint64_t tag;
    CURL *easy;
    struct curl_slist *headers;
    struct bytes head;
    int began;
    int64_t sent, last_progress;
    uint64_t headers_ms, idle_ms, total_ms;
    char why[CURL_ERROR_SIZE];
    struct request *next, **back;
};

static int add(struct bytes *b, const void *data, size_t len) {
    if (b->len + len > b->cap) {
        size_t cap = b->cap ? b->cap : 4096;
        while (cap < b->len + len) cap *= 2;
        char *at = realloc(b->at, cap);
        if (!at) return 0;
        b->at = at;
        b->cap = cap;
    }
    if (len) memcpy(b->at + b->len, data, len);
    b->len += len;
    return 1;
}

static int note(struct request *r, uint32_t kind, uint32_t number, const void *data, size_t len) {
    uint64_t length = len;
    char head[24];
    memcpy(head, &kind, 4);
    memcpy(head + 4, &number, 4);
    memcpy(head + 8, &r->tag, 8);
    memcpy(head + 16, &length, 8);
    return add(&r->wire->log, head, 24) && add(&r->wire->log, data, len);
}

static int64_t now_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

static int begin(struct request *r) {
    if (r->began) return 1;
    long status = 0;
    curl_easy_getinfo(r->easy, CURLINFO_RESPONSE_CODE, &status);
    r->began = 1;
    r->last_progress = now_ms();
    return note(r, 1, (uint32_t)status, r->head.at, r->head.len);
}

static int lose(struct request *r, uint32_t kind, uint32_t number, const char *why) {
    const char *method = "", *url = "";
    curl_easy_getinfo(r->easy, CURLINFO_EFFECTIVE_METHOD, &method);
    curl_easy_getinfo(r->easy, CURLINFO_EFFECTIVE_URL, &url);
    struct bytes said = {0};
    int kept = add(&said, method, strlen(method)) && add(&said, " ", 1) && add(&said, url, strlen(url)) && add(&said, "\n", 1) &&
               add(&said, why, strlen(why)) && note(r, kind, number, said.at, said.len);
    free(said.at);
    return kept;
}

static int finish(struct request *r, CURLcode result) {
    if (!result) return begin(r) && note(r, 3, 0, NULL, 0);
    if (result == CURLE_OPERATION_TIMEDOUT) {
        int total = r->total_ms && (uint64_t)(now_ms() - r->sent) >= r->total_ms;
        return lose(r, 6, total ? TOTAL : CONNECT, "");
    }
    return lose(r, r->began ? 5 : 4, (uint32_t)result, r->why[0] ? r->why : curl_easy_strerror(result));
}

static int64_t deadline(struct request *r) {
    if (!r->last_progress) {
        curl_off_t connected = 0;
        curl_easy_getinfo(r->easy, CURLINFO_PRETRANSFER_TIME_T, &connected);
        if (!connected) return -1;
        r->last_progress = now_ms();
    }
    uint64_t limit = r->began ? r->idle_ms : r->headers_ms;
    return limit ? r->last_progress + (int64_t)limit : -1;
}
static size_t on_header(char *data, size_t size, size_t count, void *user) {
    struct request *r = user;
    size_t len = size * count;
    if (len >= 5 && !memcmp(data, "HTTP/", 5)) r->head.len = 0;
    else if (len > 2 && !add(&r->head, data, len)) return 0;
    if (len == 2) {
        long status = 0;
        curl_easy_getinfo(r->easy, CURLINFO_RESPONSE_CODE, &status);
        if (status >= 200 && !begin(r)) return 0;
    }
    return len;
}

static size_t on_body(char *data, size_t size, size_t count, void *user) {
    struct request *r = user;
    r->last_progress = now_ms();
    return begin(r) && note(r, 2, 0, data, size * count) ? size * count : 0;
}

static void drop(struct request *r) {
    curl_multi_remove_handle(r->wire->multi, r->easy);
    curl_easy_cleanup(r->easy);
    curl_slist_free_all(r->headers);
    free(r->head.at);
    *r->back = r->next;
    if (r->next) r->next->back = r->back;
    free(r);
}

static int is_loopback(const char *url) {
    CURLU *parts = curl_url();
    char *host = NULL;
    unsigned char ip[16];
    int yes = 0;
    if (parts && !curl_url_set(parts, CURLUPART_URL, url, 0) && !curl_url_get(parts, CURLUPART_HOST, &host, 0)) {
        if (host[0] == '[') {
            host[strcspn(host, "]")] = 0;
            yes = inet_pton(AF_INET6, host + 1, ip) == 1 && !memcmp(ip, &in6addr_loopback, 16);
        } else {
            yes = !strcasecmp(host, "localhost") || (inet_pton(AF_INET, host, ip) == 1 && ip[0] == 127);
        }
    }
    curl_free(host);
    curl_url_cleanup(parts);
    return yes;
}

static int on_socket(CURL *easy, curl_socket_t fd, int what, void *user, void *unused) {
    (void)easy, (void)unused;
    struct wire *w = user;
    if ((size_t)fd >= w->fds_len) {
        size_t len = w->fds_len ? w->fds_len : 64;
        while (len <= (size_t)fd) len *= 2;
        struct pollfd *fds = realloc(w->fds, len * sizeof *fds);
        if (!fds) return -1;
        for (size_t i = w->fds_len; i < len; i++) fds[i] = (struct pollfd){ .fd = -1 };
        w->fds = fds;
        w->fds_len = len;
    }
    short events = (what & CURL_POLL_IN ? POLLIN : 0) | (what & CURL_POLL_OUT ? POLLOUT : 0);
    w->fds[fd] = (struct pollfd){ .fd = what == CURL_POLL_REMOVE ? -1 : fd, .events = what == CURL_POLL_REMOVE ? 0 : events };
    return 0;
}

static int on_timer(CURLM *multi, long in_ms, void *user) {
    (void)multi;
    ((struct wire *)user)->due = in_ms < 0 ? -1 : now_ms() + in_ms;
    return 0;
}

// `ca_file` ends in a NUL.
uint64_t pulse_curl_open(int32_t allow_http, const uint8_t *ca_file, size_t ca_file_len) {
    struct wire *w = calloc(1, sizeof *w);
    if (!w) return 0;
    w->multi = curl_multi_init();
    w->allow_http = allow_http;
    w->due = -1;
    if (ca_file_len > 1) w->ca_file = strdup((const char *)ca_file);
    if (!w->multi || (ca_file_len > 1 && !w->ca_file)) { curl_multi_cleanup(w->multi); free(w->ca_file); free(w); return 0; }
    curl_multi_setopt(w->multi, CURLMOPT_SOCKETFUNCTION, on_socket);
    curl_multi_setopt(w->multi, CURLMOPT_SOCKETDATA, w);
    curl_multi_setopt(w->multi, CURLMOPT_TIMERFUNCTION, on_timer);
    curl_multi_setopt(w->multi, CURLMOPT_TIMERDATA, w);
    return (uint64_t)(uintptr_t)w;
}

void pulse_curl_close(uint64_t handle) {
    struct wire *w = (struct wire *)(uintptr_t)handle;
    while (w->all) drop(w->all);
    curl_multi_cleanup(w->multi);
    free(w->fds);
    free(w->ca_file);
    free(w->log.at);
    free(w);
}

// `method`, `url` and each of the `headers` end in a NUL. A timeout of 0 means none.
int32_t pulse_curl_send(uint64_t handle, uint64_t tag, const uint8_t *method, size_t method_len, const uint8_t *url, size_t url_len, const uint8_t *headers,
                     size_t headers_len, const uint8_t *body, size_t body_len, uint64_t connect_ms, uint64_t headers_ms,
                     uint64_t idle_ms, uint64_t total_ms) {
    struct wire *w = (struct wire *)(uintptr_t)handle;
    struct request *r = calloc(1, sizeof *r);
    if (!r || !method_len || method[method_len - 1] || !url_len || url[url_len - 1]) { free(r); return CURLE_OUT_OF_MEMORY; }
    r->wire = w;
    r->tag = tag;
    r->sent = now_ms();
    r->headers_ms = headers_ms;
    r->idle_ms = idle_ms;
    r->total_ms = total_ms;
    r->easy = curl_easy_init();
    if (!r->easy) { free(r); return CURLE_OUT_OF_MEMORY; }
    r->next = w->all;
    r->back = &w->all;
    if (w->all) w->all->back = &r->next;
    w->all = r;
    for (size_t at = 0; at < headers_len; at += strlen((const char *)headers + at) + 1) {
        struct curl_slist *more = curl_slist_append(r->headers, (const char *)headers + at);
        if (!more) { drop(r); return CURLE_OUT_OF_MEMORY; }
        r->headers = more;
    }
    CURL *e = r->easy;
    CURLcode bad = CURLE_OK;
    int local = is_loopback((const char *)url), plain = w->allow_http || local;
#define SET(option, value) do { if (!bad) bad = curl_easy_setopt(e, option, value); } while (0)
    SET(CURLOPT_URL, (const char *)url);
    // Its successor would stop a program built with libcurl 7.85 from running with an older one.
    SET(CURLOPT_PROTOCOLS, (long)(plain ? CURLPROTO_HTTPS | CURLPROTO_HTTP : CURLPROTO_HTTPS));
    if (local) SET(CURLOPT_PROXY, "");
    SET(CURLOPT_SSLVERSION, (long)CURL_SSLVERSION_TLSv1_2);
    SET(CURLOPT_HTTP_VERSION, (long)CURL_HTTP_VERSION_2TLS);
    if (w->ca_file) SET(CURLOPT_CAINFO, w->ca_file);
    // Over plain HTTP, curl would hold every request back until the first one is answered.
    if (!strncasecmp((const char *)url, "https:", 6)) SET(CURLOPT_PIPEWAIT, 1L);
    SET(CURLOPT_NOSIGNAL, 1L);
    int post = !strcmp((const char *)method, "POST");
    if (post || body_len) {
        SET(CURLOPT_POST, 1L);
        SET(CURLOPT_POSTFIELDSIZE_LARGE, (curl_off_t)body_len);
        SET(CURLOPT_COPYPOSTFIELDS, (const char *)body);
    }
    if (!strcmp((const char *)method, "HEAD")) SET(CURLOPT_NOBODY, 1L);
    else if (!post) SET(CURLOPT_CUSTOMREQUEST, (const char *)method);
    SET(CURLOPT_HTTPHEADER, r->headers);
    // curl reads 0 as its own default of five minutes.
    SET(CURLOPT_CONNECTTIMEOUT_MS, connect_ms ? (long)connect_ms : (long)INT_MAX);
    SET(CURLOPT_TIMEOUT_MS, (long)total_ms);
    SET(CURLOPT_HEADERFUNCTION, on_header);
    SET(CURLOPT_HEADERDATA, (void *)r);
    SET(CURLOPT_WRITEFUNCTION, on_body);
    SET(CURLOPT_WRITEDATA, (void *)r);
    SET(CURLOPT_ERRORBUFFER, r->why);
    SET(CURLOPT_PRIVATE, (void *)r);
    if (!bad && curl_multi_add_handle(w->multi, e)) bad = CURLE_FAILED_INIT;
    if (bad) drop(r);
    return (int32_t)bad;
}

void pulse_curl_drop(uint64_t handle, uint64_t tag) {
    struct wire *w = (struct wire *)(uintptr_t)handle;
    for (struct request *r = w->all; r; r = r->next)
        if (r->tag == tag) { drop(r); return; }
}

// Returns the size of the log or a negative CURLMcode.
int64_t pulse_curl_hear(uint64_t handle, uint64_t within_ms) {
    struct wire *w = (struct wire *)(uintptr_t)handle;
    int running = 0;
    int64_t wait = w->log.len ? 0 : (int64_t)within_ms;
    int64_t due = w->due;
    for (struct request *r = w->all; r; r = r->next) {
        int64_t at = deadline(r);
        if (at >= 0 && (due < 0 || at < due)) due = at;
    }
    if (due >= 0) {
        int64_t left = due - now_ms();
        if (left < wait) wait = left > 0 ? left : 0;
    }
    // poll() refuses a count above the limit on open files, which the array may be longer than.
    size_t watched = w->fds_len;
    while (watched && w->fds[watched - 1].fd < 0) watched--;
    int ready = poll(w->fds, (nfds_t)watched, (int)wait);
    CURLMcode bad = ready < 0 && errno != EINTR ? CURLM_INTERNAL_ERROR : CURLM_OK;
    for (size_t fd = 0; !bad && ready > 0 && fd < watched; fd++) {
        short got = w->fds[fd].fd < 0 ? 0 : w->fds[fd].revents;
        if (!got) continue;
        ready--;
        int what = (got & (POLLIN | POLLHUP) ? CURL_CSELECT_IN : 0) | (got & POLLOUT ? CURL_CSELECT_OUT : 0) |
                   (got & (POLLERR | POLLNVAL) ? CURL_CSELECT_ERR : 0);
        bad = curl_multi_socket_action(w->multi, (curl_socket_t)fd, what, &running);
    }
    if (!bad && w->due >= 0 && now_ms() >= w->due) {
        w->due = -1;
        bad = curl_multi_socket_action(w->multi, CURL_SOCKET_TIMEOUT, 0, &running);
    }
    if (bad) return -(int64_t)bad;
    int left;
    for (CURLMsg *m; (m = curl_multi_info_read(w->multi, &left));) {
        if (m->msg != CURLMSG_DONE) continue;
        CURLcode result = m->data.result;
        struct request *r;
        curl_easy_getinfo(m->easy_handle, CURLINFO_PRIVATE, &r);
        int kept = finish(r, result);
        drop(r);
        if (!kept) return -(int64_t)CURLM_OUT_OF_MEMORY;
    }
    int64_t now = now_ms();
    for (struct request *r = w->all, *next; r; r = next) {
        next = r->next;
        int64_t at = deadline(r);
        if (at < 0 || now < at) continue;
        int kept = lose(r, 6, r->began ? IDLE : HEADERS, "");
        drop(r);
        if (!kept) return -(int64_t)CURLM_OUT_OF_MEMORY;
    }
    return (int64_t)w->log.len;
}

// `out` must be as long as `pulse_curl_hear` said.
void pulse_curl_take(uint64_t handle, uint8_t *out, size_t len) {
    struct wire *w = (struct wire *)(uintptr_t)handle;
    if (len > w->log.len) len = w->log.len;
    if (len) memcpy(out, w->log.at, len);
    w->log.len = 0;
}
