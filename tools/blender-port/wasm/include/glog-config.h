/* What glog's config.h says for wasm32 WASI, which it does not name (extern_glog in manifest.json's targets). */
#pragma once
#include <cstdio>
#define _WASI_EMULATED_SIGNAL
#define GOOGLE_NAMESPACE google
#define _START_GOOGLE_NAMESPACE_ namespace google {
#define _END_GOOGLE_NAMESPACE_ }
#define HAVE_NAMESPACES
#define HAVE_LIB_GFLAGS
#define HAVE_PTHREAD
#define HAVE_RWLOCK
#define HAVE_PREAD
#define HAVE_PWRITE
#define HAVE_FCNTL
#define HAVE_STDINT_H
#define HAVE_SYS_TIME_H
#define HAVE_SYS_TYPES_H
#define HAVE_UNISTD_H
#define HAVE___ATTRIBUTE__
/* WASI starts no processes (glog mails a log through one). */
static inline FILE *popen(const char *, const char *) { return nullptr; }
static inline int pclose(FILE *) { return -1; }
