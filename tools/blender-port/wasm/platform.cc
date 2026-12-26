/* What Blender's code needs from the platform in a WebAssembly build: allocation without the exception runtime, memory
 * that grows in large steps, and window manager jobs on threads of their own. */
#include "BLI_mmap.h"
#include <cerrno>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <sys/stat.h>
#include <unistd.h>
#include <new>

#include "BLI_threads.h"

void *operator new(std::size_t n)
{
  void *p = std::malloc(n ? n : 1);
  if (!p) {
    std::abort();
  }
  return p;
}
void *operator new[](std::size_t n) { return operator new(n); }
void *operator new(std::size_t n, std::align_val_t a)
{
  const std::size_t align = std::size_t(a);
  void *p = std::aligned_alloc(align, (n + align - 1) / align * align);
  if (!p) {
    std::abort();
  }
  return p;
}
void *operator new[](std::size_t n, std::align_val_t a) { return operator new(n, a); }
void operator delete(void *p) noexcept { std::free(p); }
void operator delete[](void *p) noexcept { std::free(p); }
void operator delete(void *p, std::size_t) noexcept { std::free(p); }
void operator delete[](void *p, std::size_t) noexcept { std::free(p); }
void operator delete(void *p, std::align_val_t) noexcept { std::free(p); }
void operator delete[](void *p, std::align_val_t) noexcept { std::free(p); }
void operator delete(void *p, std::size_t, std::align_val_t) noexcept { std::free(p); }
void operator delete[](void *p, std::size_t, std::align_val_t) noexcept { std::free(p); }

/* Exceptions are compiled with -fignore-exceptions: a throw ends the program. */
extern "C" void *__cxa_allocate_exception(std::size_t) { std::abort(); }
extern "C" void __cxa_throw(void *, void *, void (*)(void *)) { std::abort(); }

#ifdef _REENTRANT
#include <pthread.h>

/* port-override: a thread's thread_local destructors run when it ends, as libc++abi's own fallback runs them (its weak
 * reference to the libc's __cxa_thread_atexit_impl becomes a throwing import in the module's link): an object that
 * registered itself elsewhere (guardedalloc's per-thread memory counters) unregisters before the thread's block is
 * freed, instead of being written to there after. */
namespace {
struct ThreadExit {
  void (*dtor)(void *);
  void *object;
  ThreadExit *next;
};
thread_local ThreadExit *thread_exits = nullptr;
pthread_key_t thread_exit_key;
void run_thread_exits(void * /*value*/)
{
  while (ThreadExit *entry = thread_exits) {
    thread_exits = entry->next;
    entry->dtor(entry->object);
    std::free(entry);
  }
}
}  // namespace
extern "C" int __cxa_thread_atexit(void (*dtor)(void *), void *object, void * /*dso*/)
{
  static const int key_error = pthread_key_create(&thread_exit_key, run_thread_exits);
  ThreadExit *entry = key_error ? nullptr : static_cast<ThreadExit *>(std::malloc(sizeof(ThreadExit)));
  if (!entry) {
    return -1;
  }
  *entry = {dtor, object, thread_exits};
  thread_exits = entry;
  /* Any value but null, so the key's destructor runs. */
  return pthread_setspecific(thread_exit_key, entry);
}
#else
/* thread_local destructors: a unit runs on the page's thread alone, which never ends. */
extern "C" int __cxa_thread_atexit(void (*)(void *), void *, void *) { return 0; }
#endif
/* port-override: WASI has no users: one user, without a passwd entry (Blender then uses $HOME or its defaults). */
extern "C" __attribute__((weak)) unsigned getuid() { return 0; }
extern "C" __attribute__((weak)) struct passwd *getpwuid(unsigned) { return nullptr; }
/* port-override: WASI cannot create a unique directory; Blender then keeps its temporary files in its temp directory. */
extern "C" __attribute__((weak)) char *mkdtemp(char *) { return nullptr; }
/* port-override: wasi-libc's sbrk grows the memory by the pages malloc asks for, and V8 answers every growth with a
 * full garbage collection of the page's heap (its new buffer counts as that much external memory): the memory grows
 * by at least 16 MiB at a time, which malloc's later requests take from. In 64 bits, as the end of 4 GB has no address:
 * what would come to it is refused, and malloc gives null. */
extern "C" void *sbrk(intptr_t increment)
{
  constexpr uint64_t page = 65536, step = 256;
  static uint64_t brk = 0;
  const uint64_t size = __builtin_wasm_memory_size(0) * page;
  if (!brk) {
    brk = size;
  }
  const uint64_t end = brk + int64_t(increment);
  if (end > UINT32_MAX) {
    errno = ENOMEM;
    return reinterpret_cast<void *>(-1);
  }
  if (end > size) {
    const uint64_t pages = (end - size + page - 1) / page;
    if (__builtin_wasm_memory_grow(0, pages < step ? step : pages) == SIZE_MAX &&
        __builtin_wasm_memory_grow(0, pages) == SIZE_MAX)
    {
      errno = ENOMEM;
      return reinterpret_cast<void *>(-1);
    }
  }
  void *old = reinterpret_cast<void *>(uintptr_t(brk));
  brk = end;
  return old;
}

namespace blender {
/* As threads.cc defines it, for the pool's insert (THREADPOOL_INSERT below). */
struct ThreadSlot {
  ThreadSlot *next, *prev;
  void *(*do_thread)(void *);
  void *callerdata;
  pthread_t pthread;
  int avail;
};
}  // namespace blender

namespace blender {
/* port-override: WASI has no memory mapping, nor the signals BLI_mmap.cc handles a mapped file's read errors with: a
 * file's mapping is its bytes read into memory, which the module's file system holds in memory already. */
struct BLI_mmap_file {
  char *memory;
  size_t length;
};
BLI_mmap_file *BLI_mmap_open(int fd)
{
  struct stat st;
  char *memory = fstat(fd, &st) == 0 && st.st_size > 0 ? static_cast<char *>(malloc(size_t(st.st_size))) : nullptr;
  const size_t length = memory ? size_t(st.st_size) : 0;
  for (size_t done = 0; memory && done < length;) {
    const ssize_t got = pread(fd, memory + done, length - done, off_t(done));
    if (got <= 0) {
      free(memory);
      memory = nullptr;
    }
    done += size_t(got);
  }
  return memory ? new BLI_mmap_file{memory, length} : nullptr;
}
bool BLI_mmap_read(BLI_mmap_file *file, void *dest, size_t offset, size_t length)
{
  if (offset > file->length || length > file->length - offset) {
    return false;
  }
  memcpy(dest, file->memory + offset, length);
  return true;
}
void *BLI_mmap_get_pointer(BLI_mmap_file *file) { return file->memory; }
size_t BLI_mmap_get_length(const BLI_mmap_file *file) { return file->length; }
bool BLI_mmap_any_io_error(const BLI_mmap_file * /*file*/) { return false; }
void BLI_mmap_free(BLI_mmap_file *file)
{
  free(file->memory);
  delete file;
}
}  // namespace blender

#define QUEUE_POP _ZN7blender20BLI_thread_queue_popEPNS_11ThreadQueueE
#define THREADPOOL_INSERT _ZN7blender21BLI_threadpool_insertEPNS_9ListBaseTINS_10ThreadSlotEEEPv
#define WRAP_(prefix, name) prefix##name
#define WRAP(prefix, name) WRAP_(prefix, name)
/* Whether a pool's work is a window-manager job (wm-api.cc); absent from the build's tools, which run no jobs. */
extern "C" bool is_wm_job(const void *callerdata) __attribute__((weak));
/* port-override: a window-manager job runs on a thread of its own, as in Blender, while the page goes on and polls it
 * (wm_jobs_timer, wm_jobs_handle_finished); where no thread can be had (the page is not cross-origin isolated, Node on
 * one thread) it runs here to its end instead, as the pool's other work (a background task pool's queue) always does,
 * which frees its slot for the next. Linked with --wrap (wasm_module.PLATFORM_WRAPPED). */
extern "C" void WRAP(__wrap_, THREADPOOL_INSERT)(blender::ListBaseT<blender::ThreadSlot> *threadbase, void *callerdata)
{
  for (blender::ThreadSlot &slot : *threadbase) {
    if (slot.avail) {
      slot.avail = 0;
      slot.callerdata = callerdata;
      if (is_wm_job && is_wm_job(callerdata) &&
          pthread_create(&slot.pthread, nullptr, slot.do_thread, callerdata) == 0)
      {
        return;
      }
      slot.do_thread(callerdata);
      slot.avail = 1;
      return;
    }
  }
}
extern "C" void *WRAP(__real_, QUEUE_POP)(blender::ThreadQueue *queue);
/* port-override: with the pool's work run where it is inserted, nothing else adds work to a queue being waited on, so an
 * empty queue gives no work (a background task pool's worker then ends) instead of waiting forever. */
extern "C" void *WRAP(__wrap_, QUEUE_POP)(blender::ThreadQueue *queue)
{
  return blender::BLI_thread_queue_is_empty(queue) ? nullptr : WRAP(__real_, QUEUE_POP)(queue);
}
