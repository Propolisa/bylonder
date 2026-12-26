/* What Blender's threads (TBB's workers, on wasi-threads) need from the page: the number of processors it gives them,
 * and waits the page's thread can make. Linked with --wrap (blender_build.py wrapped). */
#include <algorithm>
#include <atomic>
#include <cerrno>
#include <cstdint>
#include <cstring>
#include <ctime>
#include <mutex>
#include <pthread.h>
#include <unistd.h>

#include "BKE_preview_image.hh"
#include "BLI_task.hh"
#include "ED_render.hh"
#include "WM_api.hh"
#include "WM_types.hh"

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

/* The threads the page runs the module on (src/port/wasm-threads.js): one where it is not cross-origin isolated. */
extern "C" __attribute__((import_module("env"), import_name("hardware_threads"))) int hardware_threads();

extern "C" long __real_sysconf(int name);
/* port-override: WASI has no processor count; the page's is what TBB and BLI_system_thread_count size their pools by. */
extern "C" long __wrap_sysconf(int name)
{
  return name == _SC_NPROCESSORS_ONLN || name == _SC_NPROCESSORS_CONF ? hardware_threads() : __real_sysconf(name);
}

static thread_local bool spawned;
extern "C" void __real___wasi_thread_start_C(int tid, void *arg);
extern "C" void __wrap___wasi_thread_start_C(int tid, void *arg)
{
  spawned = true;
  __real___wasi_thread_start_C(tid, arg);
}

/* port-override: wasi-libc's pthread_create takes a thread's stack, thread-locals and thread-specific values in one
 * block from malloc where musl maps fresh zeroed pages, so a thread started where freed memory lies (Cycles' session
 * thread of a second render) finds another's values for its keys (oneTBB's thread data) instead of none. Its
 * thread-locals (with its pthread) and thread-specific values, which follow them, are cleared where __copy_tls is given
 * them, before it fills the thread-locals in. */
extern "C" const size_t __pthread_tsd_size;
extern "C" void *__real___copy_tls(unsigned char *mem);
extern "C" void *__wrap___copy_tls(unsigned char *mem)
{
  memset(mem, 0, __builtin_wasm_tls_size() + __builtin_wasm_tls_align() + __pthread_tsd_size);
  return __real___copy_tls(mem);
}

/* Set by a thread's worker when the thread stopped on a trap, with what stopped it (src/port/wasm-thread.js): the page's
 * thread, which may wait for it, stops waiting and reports it (threads_died, which throws) instead of spinning forever. */
static struct {
  std::atomic<int> word;
  char message[1020];
} thread_died;
EXPORT(threads_died_word) void *threads_died_word()
{
  return &thread_died;
}
extern "C" __attribute__((import_module("env"), import_name("threads_died"))) void threads_died(const char *message);

/* A lock taken twice, for tests (tests/threads-wasm.test.js): a wait nothing ends on one thread. */
EXPORT(threads_deadlock) void threads_deadlock()
{
  static std::mutex mutex;
  mutex.lock();
  mutex.lock();
}
/* A thread that traps, for tests (tests/threads-wasm.test.js): the page waits for it and reports its stop. */
EXPORT(threads_trap) void threads_trap()
{
  pthread_t thread;
  if (pthread_create(&thread, nullptr, [](void *) -> void * { __builtin_trap(); }, nullptr) == 0) {
    pthread_join(thread, nullptr);
  }
}

/* Whether a thread's thread_local destructors ran when it ended (tests/threads-wasm.test.js). */
EXPORT(threads_local_destructed) bool threads_local_destructed()
{
  static std::atomic<bool> destructed;
  struct Local {
    ~Local() { destructed = true; }
  };
  destructed = false;
  pthread_t thread;
  const auto start = [](void *) -> void * {
    static thread_local Local local;
    return &local;
  };
  if (pthread_create(&thread, nullptr, start, nullptr) != 0) {
    return false;
  }
  pthread_join(thread, nullptr);
  return destructed;
}

/* The longest wait of the page's thread, in nanoseconds: how long the page stalled on other threads. */
static int64_t longest_wait;
EXPORT(threads_longest_wait) double threads_longest_wait()
{
  return double(longest_wait);
}

/* How many threads Blender's threading::parallel_for runs `size` items of work on (tests/threads-wasm.test.js). */
EXPORT(threads_parallel_for) int threads_parallel_for(int size)
{
  static std::atomic<int> generation;
  static thread_local int seen;
  const int now = ++generation;
  std::atomic<int> threads = 0;
  blender::threading::parallel_for(blender::IndexRange(size), 1, [&](const blender::IndexRange range) {
    if (seen != now) {
      seen = now;
      threads++;
    }
    volatile double sum = 0;
    for (const int64_t i : range) {
      for (int j = 0; j < 100000; j++) {
        sum = sum + double(i ^ j);
      }
    }
  });
  return threads;
}

/* port-override: WASI has no shared libraries to load. oneTBB looks for its scalable allocator with dlopen (a weak
 * reference it expects null where dlopen is missing, which the module's link makes a throwing import instead) and
 * allocates with malloc when it is not found. */
extern "C" void *dlopen(const char * /*filename*/, int /*flags*/)
{
  return nullptr;
}

static int64_t now()
{
  timespec time;
  clock_gettime(CLOCK_MONOTONIC, &time);
  return time.tv_sec * 1000000000ll + time.tv_nsec;
}

/* Side modules (src/port/side-modules.js) the page loaded: each thread's instance loads them too before it next waits
 * or starts, as a thread that sleeps inside the module receives no messages. */
static std::atomic<int> side_generation;
/* The loaded side modules for the threads (side-modules.js writes them): how many instances loaded one, then per
 * module its bytes, their size, its memory and table bases, and the threads' thread-local blocks. */
static int side_modules[1 + 7 * 8];
EXPORT(side_modules_generation) int *side_modules_generation()
{
  return reinterpret_cast<int *>(&side_generation);
}
EXPORT(side_modules_list) int *side_modules_list()
{
  return side_modules;
}
/* Room for `count` functions in every thread's function table: side modules' and those written at run time
 * (deps/osl/jit.cc). `least`: the table's size where the page asks, the module's own functions at first. */
EXPORT(side_table_reserve) int side_table_reserve(int count, int least)
{
  static std::atomic<int> end;
  int base = end;
  while (!end.compare_exchange_weak(base, std::max(base, least) + count)) {
  }
  return std::max(base, least);
}
static thread_local int side_seen;
extern "C" __attribute__((import_module("env"), import_name("side_modules_sync"))) void side_modules_sync(int generation);
static void side_modules_check()
{
  const int generation = side_generation.load();
  if (generation != side_seen) {
    side_seen = generation;
    side_modules_sync(generation);
  }
}

/* Whether this is the page's thread, and whether that waits for another since longer than `ns`: what a thread asks of the
 * page would not come meanwhile. */
static std::atomic<int64_t> page_waits_since;
bool threads_on_page()
{
  return !spawned;
}
bool threads_page_waits(const int64_t ns)
{
  const int64_t since = page_waits_since;
  return since && now() - since > ns;
}

/* The file calls the module's threads wait on, made by the page's thread (src/port/thread-files.js). */
extern "C" __attribute__((import_module("env"), import_name("serve_files"))) void serve_files();

/* The longest a spawned thread sleeps before it looks for side modules. */
constexpr int64_t SIDE_MODULES_SLICE_NS = 200000000;

extern "C" int __real___wasilibc_futex_wait(volatile void *addr, int op, int val, int64_t max_wait_ns);
/* port-override: a browser's page thread cannot block (memory.atomic.wait traps there), so it spins until the futex
 * word changes or the wait times out, making meanwhile the file calls of the threads it may wait for; threads the
 * module spawned wait as wasi-libc does, in slices between which they load the side modules the page loaded (a futex
 * wait may return early: its callers check their condition again). Where the page has one thread, nothing can end a
 * wait without a time limit: it stops the call at once, as a trap does, instead of freezing the page. */
extern "C" int __wrap___wasilibc_futex_wait(volatile void *addr, int op, int val, int64_t max_wait_ns)
{
  if (spawned) {
    side_modules_check();
    const bool sliced = max_wait_ns < 0 || max_wait_ns > SIDE_MODULES_SLICE_NS;
    const int result = __real___wasilibc_futex_wait(addr, op, val, sliced ? SIDE_MODULES_SLICE_NS : max_wait_ns);
    side_modules_check();
    return sliced && result == -ETIMEDOUT ? 0 : result;
  }
  if (max_wait_ns < 0 && hardware_threads() == 1 && __atomic_load_n(static_cast<volatile int *>(addr), __ATOMIC_SEQ_CST) == val) {
    threads_died("it waits for another thread, and the page runs Blender on one");
  }
  const int64_t start = now();
  page_waits_since = start;
  int result = 0;
  for (unsigned i = 1; __atomic_load_n(static_cast<volatile int *>(addr), __ATOMIC_SEQ_CST) == val; i++) {
    if (i & 1023) {
      continue;
    }
    serve_files();
    if (thread_died.word.load(std::memory_order_acquire)) {
      page_waits_since = 0;
      threads_died(thread_died.message);
    }
    if (max_wait_ns >= 0 && now() - start >= max_wait_ns) {
      result = -ETIMEDOUT;
      break;
    }
  }
  page_waits_since = 0;
  const int64_t waited = now() - start;
  longest_wait = waited > longest_wait ? waited : longest_wait;
  return result;
}

extern "C" void __real___wait(volatile int *addr, volatile int *waiters, int val, int priv);
/* port-override: musl's __wait blocks with memory.atomic.wait itself, not through the futex wait above, and traps on the
 * page's thread: pthread_create waits there for a thread it starts, as oneTBB starts a worker when the page's thread
 * asks for more (opening a saved scene that has a Scene strip). There it waits as the futex wait does, counted among
 * the waiters as musl counts them, so the waker wakes. */
extern "C" void __wrap___wait(volatile int *addr, volatile int *waiters, int val, int priv)
{
  if (spawned) {
    __real___wait(addr, waiters, val, priv);
    return;
  }
  if (waiters) {
    __atomic_fetch_add(waiters, 1, __ATOMIC_SEQ_CST);
  }
  while (__atomic_load_n(addr, __ATOMIC_SEQ_CST) == val) {
    __wrap___wasilibc_futex_wait(addr, 0, val, -1);
  }
  if (waiters) {
    __atomic_fetch_sub(waiters, 1, __ATOMIC_SEQ_CST);
  }
}

namespace blender::seq {
struct RenderData;
/* port-override: the Sequencer renders frames ahead in a thread pool's thread that waits until the page asks for more;
 * the module runs a pool's work where it is inserted (platform.cc), where that wait would never end: each frame is
 * rendered when it is shown. */
void seq_prefetch_start(const RenderData * /*context*/, float /*timeline_frame*/) {}
}  // namespace blender::seq

#define THUMBNAIL_CACHE_GET _ZN7blender3seq19thumbnail_cache_getEPKNS_8bContextEPNS_5SceneEPKNS_5StripEf
#define WRAP_(prefix, name) prefix##name
#define WRAP(prefix, name) WRAP_(prefix, name)
extern "C" void *WRAP(__real_, THUMBNAIL_CACHE_GET)(const void *C, void *scene, const void *strip, float timeline_frame);
/* port-override: a strip's thumbnail is made by a job that takes the lock its request holds: on a thread of its own it
 * waits for it, but on the page's, where a job runs to its end as it starts, it never would. Strips show none there. */
extern "C" void *WRAP(__wrap_, THUMBNAIL_CACHE_GET)(const void *C, void *scene, const void *strip, float timeline_frame)
{
  return hardware_threads() > 1 ? WRAP(__real_, THUMBNAIL_CACHE_GET)(C, scene, strip, timeline_frame) : nullptr;
}

#define PREVIEW_ICON_JOB _ZN7blender19ED_preview_icon_jobEPKNS_8bContextEPNS_12PreviewImageEPNS_2IDENS_10eIconSizesEb
extern "C" void WRAP(__real_, PREVIEW_ICON_JOB)(const blender::bContext *C, blender::PreviewImage *preview, blender::ID *id, blender::eIconSizes size, bool delay);
/* port-override: previews saved in files load in a job that waits for requests as they come. On the page's thread, where a
 * job runs to its end as it starts, it ended with none, and the next redraw started it again, without end: there a redraw
 * loads one preview (the calls of one redraw follow each other closely) and asks for the next while some are left. */
extern "C" void WRAP(__wrap_, PREVIEW_ICON_JOB)(const blender::bContext *C, blender::PreviewImage *preview, blender::ID *id, blender::eIconSizes size, bool delay)
{
  if (hardware_threads() > 1 || !preview->runtime->deferred_loading_data) {
    WRAP(__real_, PREVIEW_ICON_JOB)(C, preview, id, size, delay);
    return;
  }
  constexpr int64_t REDRAW_NS = 5000000;
  static int64_t loaded_at = -REDRAW_NS;
  if (now() - loaded_at >= REDRAW_NS) {
    blender::ED_preview_icon_render(C, nullptr, preview, id, size);
    loaded_at = now();
  }
  else {
    /* Asked for again while it has no pixels. */
    blender::BKE_previewimg_clear_single(preview, size);
  }
  blender::WM_event_add_notifier(C, NC_WINDOW, nullptr);
}
